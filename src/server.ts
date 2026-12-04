import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { WebSocketServer, WebSocket } from 'ws';
import { authorized, authorizedReportReader, createSession, revoke, validPassword } from './auth.ts';
import { db, initDb } from './db.ts';
import { credentials, demoEnabled, mode, port } from './config.ts';
import { snapshot } from './snapshot.ts';
import { runAction, startWorker } from './service.ts';
import { publishedLabReports } from './report-store.ts';
import { startReportWorker } from './report-worker.ts';
import { getStrategy, saveStrategy, StrategyError } from './strategy-settings.ts';
import { previewStrategy, testStrategyDecision } from './strategy.ts';
import { ModelRequestError } from './model.ts';

const peers = new Map<WebSocket, string>();
let notification: NodeJS.Timeout | undefined;
function changed() {
  if (notification) return;
  notification = setTimeout(() => {
    notification = undefined;
    for (const [ws, token] of peers) {
      if (!authorized(token)) ws.close(1008);
      else if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"changed"}');
    }
  }, 200);
}
function reply(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}
function sameOrigin(req: IncomingMessage) {
  if (!req.headers.origin) return true;
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
}
async function body(req: IncomingMessage, maxBytes = 8192) {
  if (!req.headers['content-type']?.startsWith('application/json'))
    throw new InputError('JSON 요청이 필요합니다.', 415);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new InputError('요청이 너무 큽니다.', 413);
    chunks.push(Buffer.from(chunk));
  }
  try {
    const obj = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error();
    return obj;
  } catch {
    throw new InputError('올바른 JSON 객체가 필요합니다.', 400);
  }
}
export class InputError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
const attempts = new Map<string, { count: number; until: number }>();
const activeModelTests = new Set<string>();
const server = http.createServer(async (req, res) => {
  const path = req.url?.split('?')[0];
  const method = req.method;
  try {
    if (path === '/health' && method === 'GET') {
      await db.query('SELECT 1');
      return reply(res, 200, { ok: true, mode });
    }
    if (method === 'GET' && (path === '/' || path === '/app.js' || path === '/strategy.js' || path === '/style.css')) {
      const name = path === '/' ? 'index.html' : path.slice(1);
      const data = await readFile(new URL('../web/' + name, import.meta.url));
      res.writeHead(200, {
        'Content-Type': name.endsWith('.html')
          ? 'text/html; charset=utf-8'
          : name.endsWith('.js')
            ? 'text/javascript; charset=utf-8'
            : 'text/css; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(data);
    }
    if (!sameOrigin(req)) return reply(res, 403, { error: '허용되지 않은 출처입니다.' });
    if (path === '/api/lab/reports') {
      if (!(await authorizedReportReader(req.headers.authorization))) return reply(res, 401, {error:'보고서 조회 인증이 필요합니다.'});
      if (method !== 'GET') return reply(res, 405, {error:'보고서 조회 전용입니다.'});
      return reply(res, 200, await publishedLabReports());
    }
    if (path === '/api/session-info' && method === 'GET') return reply(res, 200, { demo: demoEnabled });
    if ((path === '/api/session' || path === '/api/demo-session') && method === 'POST') {
      const input = await body(req);
      const addr = req.socket.remoteAddress ?? 'unknown';
      const now = Date.now();
      for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
      if (path === '/api/demo-session') {
        if (!demoEnabled) return reply(res, 403, { error: '샘플 환경에서만 열 수 있습니다.' });
      } else {
        const failed = attempts.get(addr) ?? { count: 0, until: now + 60_000 };
        if (failed.count >= 8) return reply(res, 429, { error: '잠시 후 다시 시도하세요.' });
        if (!(await validPassword(input.password))) {
          failed.count++;
          attempts.set(addr, failed);
          return reply(res, 401, { error: '오너 인증을 확인하세요.' });
        }
        attempts.delete(addr);
      }
      return reply(res, 200, { token: createSession(path === '/api/session' ? 'owner' : 'demo') });
    }
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    if (!authorized(token)) return reply(res, 401, { error: '오너 로그인이 필요합니다.' });
    if (path === '/api/logout' && method === 'POST') {
      revoke(token);
      changed();
      return reply(res, 200, { ok: true });
    }
    if (path === '/api/snapshot' && method === 'GET')
      return reply(res, 200, { ...(await snapshot()), canManageStrategy: authorized(token, 'owner') });
    const strategyRoute = /^\/api\/strategy\/(KR|US)(?:\/(preview|test))?$/.exec(path ?? '');
    if (strategyRoute) {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'전략 설정은 오너 로그인이 필요합니다.'});
      const market = strategyRoute[1] as 'KR' | 'US';
      const action = strategyRoute[2];
      if (method === 'GET' && !action) return reply(res, 200, await getStrategy(market));
      if (method !== 'POST') return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
      const input = await body(req, 48 * 1024);
      const settings = input.settings;
      if (action === 'preview') return reply(res, 200, await previewStrategy(market, settings));
      if (action === 'test') {
        if (input.confirmed !== true) throw new InputError('GPT 판단 테스트 실행을 확인하세요.', 400);
        if (activeModelTests.has(market)) throw new InputError('이 시장의 판단 테스트가 진행 중입니다.', 409);
        activeModelTests.add(market);
        try {
          const result = await testStrategyDecision(market, settings, (await credentials()).openai ?? null);
          return reply(res, 200, result);
        } catch (e) {
          if (e instanceof ModelRequestError)
            return reply(res, e.upstreamStatus === 429 ? 429 : 502, {error: e.message});
          throw e;
        } finally {
          activeModelTests.delete(market);
        }
      }
      const saved = await saveStrategy(market, input.expectedVersion, settings);
      changed();
      return reply(res, 200, saved);
    }
    if (method === 'POST' && path?.startsWith('/api/')) {
      const output = await runAction(path, await body(req), changed);
      return reply(res, output.status, output.body);
    }
    return reply(res, 404, { error: '경로를 찾을 수 없습니다.' });
  } catch (e) {
    return reply(res, e instanceof InputError || e instanceof StrategyError ? e.status : 503, {
      error:
        e instanceof InputError || e instanceof StrategyError ? e.message : '처리할 수 없습니다. 서비스와 데이터 연결 상태를 확인하세요.',
    });
  }
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/api/stream' || !sameOrigin(req)) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});
wss.on('connection', (ws: WebSocket) => {
  const timer = setTimeout(() => ws.close(1008), 5000);
  ws.once('message', (buf) => {
    clearTimeout(timer);
    try {
      const { token } = JSON.parse(buf.toString());
      if (typeof token !== 'string' || !authorized(token)) {
        ws.close(1008);
        return;
      }
      peers.set(ws, token);
      ws.send('{"type":"changed"}');
    } catch {
      ws.close(1008);
    }
  });
  ws.on('error', () => {});
  ws.on('close', () => {
    clearTimeout(timer);
    peers.delete(ws);
  });
});
const janitor = setInterval(() => {
  for (const [ws, token] of peers) if (!authorized(token)) ws.close(1008);
}, 30_000);
janitor.unref();
await initDb();
const stop = await startWorker(changed);
const stopReports = startReportWorker(changed);
server.listen(port, process.env.HOST ?? '0.0.0.0', () =>
  console.log('거래 서버 준비 · ' + mode + ' · ' + port),
);
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(janitor);
  for (const ws of peers.keys()) ws.terminate();
  server.close();
  await Promise.all([stop(), stopReports()]);
  await db.end();
}
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
