import { listEvents } from './events.ts';
import { roleStatus, setRoleModel, RoleError } from './ai-roles.ts';
import { storageStatus } from './backup.ts';
import { listPrices, listTraces, PriceError, promptVersions, readPromptVersion, readTrace, setPrice, usageByDay } from './tracing.ts';
import { ObjectStore, r2Config } from './object-store.ts';
import { createClient, listClients, mcpHttp, McpClientError, revokeClient } from './mcp.ts';
import { decisionReplay, entities, entityGet, orderLineage, playbooks, SemanticError, strategy360, symbol360 } from './semantic/index.ts';
import { semanticTools, guessMarket } from './semantic/tools.ts';
import { shapedTools } from './semantic/shape.ts';
import { kbKinds, knowledgeStatus, searchKnowledge, type KbKind } from './knowledge.ts';
import { marketOverview } from './market-overview.ts';
import { coverage } from './history.ts';
import { listRecommended, runRecommendations } from './recommend.ts';
import { changeWatchlist, listWatchlist, WatchError } from './watchlist.ts';
import { eventCalendar } from './event-calendar.ts';
import { marketTemperature } from './market-temperature.ts';
import { adoptBlock, adoptStrategy, expireIntents, listAllocations, listIntents, unadoptStrategy } from './adoption.ts';
import { marketSignalDay, signalKinds, signalScorecard, type Period, type SignalKind } from './market-signals.ts';
import { parseStrategy, templates } from './strategy-parse.ts';
import { decideSignal, expireSignals, generateSignals, listSignals } from './signals.ts';
import { createStrategy, LabError, listStrategies, readRun, readStrategy, runBacktest, updateStrategy } from './strategy-lab.ts';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { authorized, activeSession, authorizedReportReader, createSession, revoke, validPassword,
  browserOrigin, openBrowserSession, resumeBrowserSession, endBrowserSession } from './auth.ts';
import { desktopLoginId, desktopSessions, endDesktopSession, openDesktopSession,
  resumeDesktopSession, revokeDesktopSessions, setDesktopLoginId, validGrantId, validLoginId } from './desktop-auth.ts';
import { db, initDb, transaction } from './db.ts';
import {startOntology} from './ontology-worker.ts';
import {ontologyApi,ontologyRoutes} from './ontology-api.ts';
import { credentials, demoEnabled, mode, port, secAgentOf } from './config.ts';
import { audit } from './snapshot.ts';
import { periodPerformance } from './period-performance.ts';
import { dropSharedSnapshot, resetFingerprint, sharedSnapshot, snapshotChanged } from './snapshot-feed.ts';
import { tickQualityJobs } from './quality-jobs.ts';
import { qualityApi } from './quality-api.ts';
import { graphApi } from './graph-api.ts';
import { currentEvaluation, evaluationPage, startEvaluations, requestReviewRefresh } from './evaluation-service.ts';
import { navApi } from './nav-api.ts';
import {cohortApi} from './comparison-cohorts.ts';
import { runAction, startWorker } from './service.ts';
import { requestUsPower } from './worker.ts';
import { publishedLabReports } from './report-store.ts';
import { labDesk } from './lab-desk.ts';
import { startReportWorker } from './report-worker.ts';
import { readReportPolicy, ReportPolicyError, reportFormats, reportPromptLimit, saveReportPolicy } from './report-policy.ts';
import { getStrategy, saveStrategy, StrategyError } from './strategy-settings.ts';
import { previewStrategy, testStrategyDecision } from './strategy.ts';
import { ModelRequestError } from './model.ts';
import { readArchive } from './archive.ts';
import { marketDetail, marketSources, orderBook, searchInstruments } from './market-detail.ts';
import { newsForInstrument } from './company-news.ts';
import { readThreads } from './chat-threads.ts';
import { changeChatAction } from './chat-actions.ts';
import { chartPage, ChartInputError } from './chart.ts';
import { listGurus, readGuru } from './gurus.ts';
import { disclosureBoard } from './disclosure-board.ts';
import { strategyScorecards } from './scorecards.ts';
import { decideProposal, isoWeek, listProposals, reviewStrategy } from './weekly-review.ts';
import { commentRun, explainRun, type RunCard } from './backtest-commentary.ts';
import { financialHealth } from './financials.ts';

const peers = new Map<WebSocket, string>();
let notification: NodeJS.Timeout | undefined;
function notify() {
  for (const [ws, token] of peers) {
    if (!authorized(token)) ws.close(1008);
    else if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"changed"}');
  }
}
/** Something the owner did changed the data: every open screen reloads. */
function changed() {
  dropSharedSnapshot();
  if (notification) return;
  notification = setTimeout(() => {
    notification = undefined;
    notify();
  }, 200);
}
// The worker and report loops call this after every turn. Screens reload only when what they show changed (src/snapshot-feed.ts).
let workerCheck: NodeJS.Timeout | undefined;
let checking = false;
let checkAgain = false;
function workerChanged() {
  if (checking) { checkAgain = true; return; }
  if (workerCheck) return;
  workerCheck = setTimeout(() => {
    workerCheck = undefined;
    if (!peers.size) { resetFingerprint(); return; }
    checking = true;
    snapshotChanged()
      .then((yes) => { if (yes) notify(); })
      .catch(() => notify())
      .finally(() => {
        checking = false;
        // An order can be acknowledged or filled while the prior snapshot is still being read.
        if (checkAgain) { checkAgain = false; workerChanged(); }
      });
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
function passwordAttempt(addr:string) {
  const now=Date.now();
  for (const [k,v] of attempts) if (v.until<=now) attempts.delete(k);
  const state=attempts.get(addr)??{count:0,until:now+60_000};
  if (state.count>=8) return false;
  state.count++;
  attempts.set(addr,state);
  return true;
}
const activeModelTests = new Set<string>();
const webAssets = new Set(['/', '/app.js', '/lab.js', '/signals.js', '/recommend.js', '/gurus.js', '/disclosures.js', '/style.css', '/strategy.js', '/market.js', '/market.css',
  '/automation.js', '/automation.css', '/archive.js', '/archive.css', '/chart.js', '/price-chart.js', '/price-chart.css', '/vendor/lightweight-charts.js', '/chart-frame.html', '/chart-frame.js', '/chat.js', '/chat.css', '/dock.js', '/dock.css', '/aiops.js', '/aiops.css', '/quality.js', '/quality.css', '/lineage.js', '/lineage.css', '/allocation.js', '/tape.js', '/overview.js', '/watchlist.js', '/calendar.js', '/evaluation.js', '/evaluation.css']);
webAssets.add('/desk-core.js');
webAssets.add('/desk-model.js');
webAssets.add('/device-manager.js');
webAssets.add('/nav-batch.js');
webAssets.add('/desk.js');
webAssets.add('/desk.css');
for (const file of ['integrated.css','performance.css','performance.js','performance-model.js','performance-frame.html','performance-frame.js']) {
  webAssets.add('/'+file);
}
webAssets.add('/ontology.js');
webAssets.add('/ontology.css');
webAssets.add('/graph.js');
webAssets.add('/graph.css');
webAssets.add('/shadow.js');
webAssets.add('/oversight.js');
// Web files are read once: their bytes, gzip copy and ETag stay in memory until the server restarts with a new image.
const assetCache = new Map<string, Promise<{ data: Buffer; gzip: Buffer; etag: string }>>();
function webAsset(name: string) {
  let hit = assetCache.get(name);
  if (!hit) {
    hit = readFile(new URL('../web/' + name, import.meta.url)).then((data) => ({
      data,
      gzip: gzipSync(data, { level: 9 }),
      etag: '"' + createHash('sha256').update(data).digest('base64url').slice(0, 27) + '"',
    }));
    hit.catch(() => assetCache.delete(name));
    assetCache.set(name, hit);
  }
  return hit;
}
const server = http.createServer(async (req, res) => {
  const path = req.url?.split('?')[0];
  const method = req.method;
  try {
    if (path === '/health' && method === 'GET') {
      await db.query('SELECT 1');
      return reply(res, 200, { ok: true, mode });
    }
    if (method === 'GET' && path && webAssets.has(path)) {
      const name = path === '/' ? 'index.html' : path.slice(1);
      const asset = await webAsset(name);
      const headers: http.OutgoingHttpHeaders = {
        'Content-Type': name.endsWith('.html')
          ? 'text/html; charset=utf-8'
          : name.endsWith('.js')
            ? 'text/javascript; charset=utf-8'
            : 'text/css; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
        // Files only change with a new image: the browser keeps them and asks with the ETag (a 304 has no body).
        'Cache-Control': 'no-cache',
        ETag: asset.etag,
        Vary: 'Accept-Encoding',
        'X-Content-Type-Options': 'nosniff',
      };
      if (req.headers['if-none-match'] === asset.etag) {
        res.writeHead(304, headers);
        return res.end();
      }
      const gzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
      if (gzip) headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      return res.end(gzip ? asset.gzip : asset.data);
    }
    if (!sameOrigin(req)) return reply(res, 403, { error: '허용되지 않은 출처입니다.' });
    if (path === '/mcp') {
      // 앱 전용 MCP 서버: 오너가 발급한 연결 토큰으로 조회 도구만 (src/mcp.ts). 오너 로그인 세션과는 따로다.
      try { return await mcpHttp(req, res); } catch { return reply(res, 500, {jsonrpc:'2.0', id:null, error:{code:-32603, message:'서버 오류'}}); }
    }
    if (path === '/api/lab/reports') {
      if (!(await authorizedReportReader(req.headers.authorization))) return reply(res, 401, {error:'보고서 조회 인증이 필요합니다.'});
      if (method !== 'GET') return reply(res, 405, {error:'보고서 조회 전용입니다.'});
      return reply(res, 200, await publishedLabReports());
    }
    if (path === '/api/lab/desk') {
      // Same read-only Lab credential as reports; the payload is the public percent-only summary (src/lab-desk.ts).
      if (!(await authorizedReportReader(req.headers.authorization))) return reply(res, 401, {error:'Lab 조회 인증이 필요합니다.'});
      if (method !== 'GET') return reply(res, 405, {error:'조회 전용입니다.'});
      return reply(res, 200, await labDesk());
    }
    if (path === '/api/session-info' && method === 'GET')
      return reply(res, 200, {demo:demoEnabled,mode,desktopAuth:true,loginIdConfigured:!!await desktopLoginId(db)});
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    if (path === '/api/desktop-session' && method === 'POST') {
      const restored = await resumeDesktopSession(db,mode,await body(req));
      if (!restored) return reply(res,401,{error:'앱에 다시 로그인하세요.'});
      changed();
      return reply(res,200,restored);
    }
    if (path === '/api/desktop-logout' && method === 'POST') {
      await endDesktopSession(db,mode,token,await body(req));
      changed();
      return reply(res,200,{ok:true});
    }
    if (path === '/api/browser-session' && method === 'POST') {
      const restored = await resumeBrowserSession(db,req,(await body(req)).device);
      return restored ? reply(res,200,restored) : reply(res,401,{error:'오너 로그인이 필요합니다.'});
    }
    if ((path === '/api/session' || path === '/api/demo-session') && method === 'POST') {
      const input = await body(req);
      const addr = req.socket.remoteAddress ?? 'unknown';
      if (path === '/api/demo-session') {
        if (!demoEnabled) return reply(res, 403, { error: '샘플 환경에서만 열 수 있습니다.' });
      } else {
        if (!passwordAttempt(addr)) return reply(res,429,{error:'잠시 후 다시 시도하세요.'});
        if (input.desktop===true || 'loginId' in input || 'deviceId' in input) {
          const session=await openDesktopSession(db,mode,input);
          if (!session) return reply(res,401,{error:'앱 아이디와 오너 비밀번호를 확인하세요.'});
          attempts.delete(addr);
          changed();
          return reply(res,200,session);
        }
        if (!(await validPassword(input.password))) return reply(res,401,{error:'오너 인증을 확인하세요.'});
        attempts.delete(addr);
        const origin=browserOrigin(req);
        if (input.browser===true && origin && typeof input.password==='string')
          return reply(res,200,await openBrowserSession(db,origin,res,input.password,input.remember===true));
      }
      return reply(res, 200, { token: createSession(path === '/api/session' ? 'owner' : 'demo') });
    }
    if (path === '/api/logout' && method==='POST' && token.length===43) {
      // Logout must still work immediately after a server restart.
      await endDesktopSession(db,mode,token);
      if (browserOrigin(req)) await endBrowserSession(db,req,res,token);
      revoke(token);
      changed();
      return reply(res, 200, { ok: true });
    }
    if (!(await activeSession(db,token))) return reply(res, 401, { error: '오너 로그인이 필요합니다.' });
    if (path==='/api/desktop-login-id' || path==='/api/desktop-sessions') {
      if (!authorized(token,'owner')) return reply(res,403,{error:'오너 인증이 필요합니다.'});
      const profile=path==='/api/desktop-login-id';
      if (method==='GET') return reply(res,200,profile
        ?{loginId:await desktopLoginId(db)}:{sessions:await desktopSessions(db,token)});
      if (method!=='POST') return reply(res,405,{error:'요청 방식을 확인하세요.'});
      const input=await body(req);
      const addr=req.socket.remoteAddress??'unknown';
      if (!passwordAttempt(addr)) return reply(res,429,{error:'잠시 후 다시 시도하세요.'});
      if (!await validPassword(input.password)) return reply(res,403,{error:'오너 비밀번호를 다시 확인하세요.'});
      attempts.delete(addr);
      if (profile) {
        if (!validLoginId(input.loginId)) return reply(res,400,{error:'아이디는 한글, 영문, 숫자, 마침표, 하이픈, 밑줄 3~32자입니다.'});
        await setDesktopLoginId(db,input.loginId);
        changed();
        return reply(res,200,{ok:true,loginId:input.loginId,reauthenticate:!authorized(token)});
      }
      if (input.revokeAll===true ? input.id!==undefined : !validGrantId(input.id))
        return reply(res,400,{error:'해제할 기기를 확인하세요.'});
      const result=await revokeDesktopSessions(db,token,input.revokeAll===true?null:input.id);
      changed();
      return reply(res,200,result);
    }
    if (path?.startsWith('/api/ai/quality/')){
      if(!authorized(token,'owner'))return reply(res,403,{error:'오너 인증이 필요합니다.'});
      const data=['PUT','POST'].includes(method??'')?await body(req,131072):{};
      if(!data||typeof data!=='object'||Array.isArray(data))return reply(res,422,{error:'입력을 확인하세요.'});
      const part=path.slice('/api/ai/quality/'.length);
      const marker=new URL(req.url!,'http://localhost').searchParams.get('marker');
      if(part==='shadow'&&method==='GET'&&marker!==null)Object.assign(data,{marker});
      const result=part==='graph'||part==='preview'
        ? await graphApi(part,method??'',data,{token,owner:()=>authorized(token,'owner')})
        : await qualityApi(part,method??'',data);
      return reply(res,result.status,result.body);
    }
    if(path==='/api/evaluation/cohorts'){
      if(!authorized(token,'owner')||mode==='live')return reply(res,403,{error:'모의 환경 오너 전용입니다.'});
      const query=new URL(req.url!,'http://localhost').searchParams;
      const id=query.get('id');
      const input=method==='POST'?await body(req):null;
      const result=await transaction(async c=>{
        if(method==='GET')await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        return cohortApi(c,method??'',id,input,new Date(),query.get('revision'));
      });
      return reply(res,result.status,result.body);
    }
    if (path === '/api/evaluation/nav') {
      const owner=authorized(token,'owner');
      if (!owner||mode!=='paper') return reply(res,403,{error:'모의계좌 오너만 명세를 확인할 수 있습니다.'});
      const query=new URL(req.url!,'http://localhost').searchParams;
      const batch=query.get('batch')==='1';
      const data=method==='POST'?await body(req,batch?32768:8192):null;
      const result=await navApi(db,owner,method??'',query.get('day'),data,batch);
      if(method==='POST'&&result.status===200)requestReviewRefresh();
      return reply(res,result.status,result.body);
    }
    if (path === '/api/evaluations' || path === '/api/evaluation-summary' || path?.startsWith('/api/evaluations/')) {
      if (!authorized(token, 'owner')) return reply(res,403,{error:'오너 로그인이 필요합니다.'});
      if (method !== 'GET') return reply(res,405,{error:'평가 조회 전용입니다.'});
      try {
        const result=evaluationPage(await currentEvaluation(),path,new URL(req.url!,'http://localhost').searchParams);
        return reply(res,result.status,result.body);
      } catch { return reply(res,503,{error:'검증된 평가본을 준비하고 있습니다. 잠시 후 다시 조회해 주세요.'}); }
    }
    if (path === '/api/performance' && method === 'GET') {
      if (mode !== 'fixture' && !authorized(token, 'owner')) return reply(res, 403, {error:'오너 로그인이 필요합니다.'});
      const report = await transaction(async c => {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await c.query("SET LOCAL statement_timeout = '10s'");
        return periodPerformance(c, new Date());
      });
      return reply(res, 200, report);
    }
    if (path === '/api/snapshot' && method === 'GET')
      return reply(res, 200, { ...(await sharedSnapshot()), canManageStrategy: authorized(token, 'owner') });
    if (path === '/api/threads' || path?.startsWith('/api/threads/')) {
      if (method !== 'GET') return reply(res, 405, {error:'대화 조회 전용입니다.'});
      const result = await readThreads(path, new URL(req.url!, 'http://localhost').searchParams, authorized(token, 'owner'));
      return reply(res, result.status, result.body);
    }
    const command = /^\/api\/chat-actions\/([1-9]\d{0,18})\/(confirm|cancel)$/.exec(path ?? '');
    if (command) {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'오너 로그인이 필요합니다.'});
      if (method !== 'POST') return reply(res, 405, {error:'POST 요청이 필요합니다.'});
      const input=await body(req);
      const result = await changeChatAction(command[1], command[2] === 'confirm',undefined,input.selected,input.password);
      changed();
      return reply(res, result.status, result.body);
    }
    if (path?.startsWith('/api/archive/')) {
      if (method !== 'GET') return reply(res, 405, {error:'보관함 조회 전용입니다.'});
      const entry = await readArchive(path, new URL(req.url!, 'http://localhost').searchParams, authorized(token, 'owner'));
      return reply(res, entry.status, entry.body);
    }
    if (method === 'GET' && path && /^\/api\/news\/SBH-[a-f0-9]{12,64}$/.test(path)) {
      const article = await db.query('SELECT id,title,summary,source_url AS url,as_of AS "asOf" FROM research WHERE id=$1', [path.slice('/api/news/'.length)]);
      return reply(res, article.rowCount ? 200 : 404, article.rows[0] ?? {error:'보관된 기사를 찾을 수 없습니다.'});
    }
    if (path === '/api/disclosures') {
      if (method !== 'GET') return reply(res, 405, {error:'공시 조회 전용입니다.'});
      const q = new URL(req.url!, 'http://localhost').searchParams;
      return reply(res, 200, await disclosureBoard(db, {day: q.get('day'), scope: q.get('scope'), kind: q.get('kind'), q: q.get('q')}));
    }
    if (path === '/api/gurus' || path?.startsWith('/api/gurus/')) {
      if (method !== 'GET') return reply(res, 405, {error:'구루 포트폴리오 조회 전용입니다.'});
      if (path === '/api/gurus') return reply(res, 200, await listGurus(db));
      const id = /^\/api\/gurus\/(\d{1,18})$/.exec(path)?.[1];
      const guru = id ? await readGuru(db, id) : null;
      return reply(res, guru ? 200 : 404, guru ?? {error:'투자자를 찾을 수 없습니다.'});
    }
    if (path === '/api/events' && method === 'GET') {
      // 이벤트 기록: AX 알림 피드. after=마지막으로 받은 id(새 것만), before=더 이전 페이지.
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'알림은 오너 로그인이 필요합니다.'});
      const q = new URL(req.url!, 'http://localhost').searchParams;
      const min = q.get('min');
      return reply(res, 200, {events: await listEvents({after: q.get('after'), before: q.get('before'),
        kinds: q.getAll('kind'), limit: Number(q.get('limit') ?? 50) || 50,
        minSeverity: min === 'notice' || min === 'warning' || min === 'critical' ? min : 'info'})});
    }
    if (path === '/api/recommended' || path === '/api/recommended/run') {
      // 추천 전략: list, or run this week's test now (owner). Recommendations never place orders by themselves.
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'추천 전략은 오너 로그인이 필요합니다.'});
      if (path === '/api/recommended' && method === 'GET') {
        const m = new URL(req.url!, 'http://localhost').searchParams.get('market');
        return reply(res, 200, await listRecommended(m === 'US' ? 'US' : 'KR'));
      }
      if (path === '/api/recommended/run' && method === 'POST') {
        const input = await body(req, 1024) as {market?: unknown};
        const market = input?.market === 'US' ? 'US' : 'KR';
        await runRecommendations(market);
        return reply(res, 200, await listRecommended(market));
      }
      return reply(res, 405, {error:'지원하지 않는 요청입니다.'});
    }
    if (path === '/api/ai/prompts' || path?.startsWith('/api/ai/prompts/')) {
      // 프롬프트 버전 등록부: 작업별 버전과 성적, 한 버전의 지시문 전문.
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'AI 기록은 오너 로그인이 필요합니다.'});
      if (method !== 'GET') return reply(res, 405, {error:'조회 전용입니다.'});
      if (path === '/api/ai/prompts') {
        const task = new URL(req.url!, 'http://localhost').searchParams.get('task') ?? '';
        return reply(res, 200, await promptVersions(/^[a-z_]{1,40}$/.test(task) ? task : null, 50));
      }
      const version = await readPromptVersion(decodeURIComponent(path!.slice('/api/ai/prompts/'.length)));
      return version ? reply(res, 200, version) : reply(res, 404, {error:'없는 버전입니다.'});
    }
    if (path === '/api/ai/traces' || path?.startsWith('/api/ai/traces/') || path === '/api/ai/usage' || path === '/api/ai/prices') {
      // AI 호출 기록: 트레이스 목록·한 건(본문 포함), 날짜별 사용량, 모델 단가. 본문이 있으니 오너만.
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'AI 기록은 오너 로그인이 필요합니다.'});
      const q = new URL(req.url!, 'http://localhost').searchParams;
      if (path === '/api/ai/prices') {
        if (method === 'POST') {
          const input = await body(req, 4096);
          try { await setPrice(input?.model, input?.inputPerM ?? null, input?.cachedPerM ?? input?.inputPerM ?? null, input?.outputPerM ?? null); } catch (e) {
            if (e instanceof PriceError) return reply(res, 400, {error:e.message});
            throw e;
          }
        } else if (method !== 'GET') return reply(res, 405, {error:'조회 또는 변경만 됩니다.'});
        return reply(res, 200, await listPrices());
      }
      if (method !== 'GET') return reply(res, 405, {error:'조회 전용입니다.'});
      if (path === '/api/ai/usage') return reply(res, 200, { days: await usageByDay(Number(q.get('days') ?? 14) || 14), prices: await listPrices() });
      if (path === '/api/ai/traces') {
        const name = q.get('name') ?? '', role = q.get('role') ?? '';
        return reply(res, 200, await listTraces({ limit: Number(q.get('limit') ?? 30) || 30, before: q.get('before'),
          name: /^[a-z._]{1,40}$/.test(name) ? name : null, failed: q.get('failed') === '1', role: /^[a-z_]{1,30}$/.test(role) ? role : null }));
      }
      const r2 = r2Config((await credentials()).r2);
      const trace = await readTrace(decodeURIComponent(path!.slice('/api/ai/traces/'.length)), r2 ? new ObjectStore(r2) : null);
      return trace ? reply(res, 200, trace) : reply(res, 404, {error:'기록이 없습니다.'});
    }
    if (path === '/api/mcp/clients') {
      // 외부 AI 연결 관리: 목록, 새 연결(토큰은 이 응답에서 한 번만), 끊기.
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'외부 AI 연결은 오너 로그인이 필요합니다.'});
      if (method === 'POST') {
        const input = await body(req, 2048);
        try {
          if (input?.revoke !== undefined) { await revokeClient(input.revoke); return reply(res, 200, { clients: await listClients() }); }
          const created = await createClient(input?.name);
          // The token is shown only now: answer with it even if the refreshed list cannot be read.
          return reply(res, 200, { created, clients: await listClients().catch(() => null) });
        } catch (e) {
          if (e instanceof McpClientError) return reply(res, 400, {error:e.message});
          throw e;
        }
      }
      if (method !== 'GET') return reply(res, 405, {error:'조회 또는 변경만 됩니다.'});
      return reply(res, 200, { clients: await listClients() });
    }
    if (path === '/api/storage') {
      // 저장소 관리: 디스크 여유, DB 크기, R2 등록 여부, 최근 백업. 자격 값은 돌려주지 않는다.
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'저장소 상태는 오너 로그인이 필요합니다.'});
      if (method !== 'GET') return reply(res, 405, {error:'조회 전용입니다.'});
      return reply(res, 200, await storageStatus(r2Config((await credentials()).r2) !== null));
    }
    if (path?.startsWith('/api/semantic/')) {
      // 앱 데이터 이해 계층(src/semantic): 화면이 AI와 같은 합성 조회를 쓴다. 경위 서랍, 판단 재현, 종목 요약, 데이터 지도.
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'오너 로그인이 필요합니다.'});
      if (method !== 'GET') return reply(res, 405, {error:'조회 전용입니다.'});
      const part = path.slice('/api/semantic/'.length), q = new URL(req.url!, 'http://localhost').searchParams;
      if(ontologyRoutes.has(part)){
        const result=await ontologyApi(part,q,true,method);
        if(!authorized(token,'owner'))return reply(res,403,{error:'오너 로그인이 필요합니다.'});
        return reply(res,result.status,result.body);
      }
      try {
        if (part === 'catalog') return reply(res, 200, { entities, playbooks: playbooks.map((p) => ({ name: p.name, title: p.title, description: p.description, chip: p.chip })),
          tools: semanticTools.map((t) => ({ name: t.name, description: t.description })), shapedTools });
        if (part === 'playbooks') return reply(res, 200, { playbooks: playbooks.map((p) => ({ name: p.name, title: p.title, chip: p.chip })) });
        if (part === 'lineage') return reply(res, 200, await orderLineage(q.get('ref')));
        if (part === 'entity') return reply(res, 200, await entityGet(q.get('ref')));
        if (part === 'replay') return reply(res, 200, await decisionReplay(q.get('ref')));
        if (part === 'strategy') return reply(res, 200, await strategy360(q.get('id') ?? ''));
        if (part === 'symbol') {
          const symbol = (q.get('symbol') ?? '').toUpperCase(), market = q.get('market') || guessMarket(symbol);
          return reply(res, 200, await symbol360(market, symbol));
        }
      } catch (e) {
        if (e instanceof SemanticError) return reply(res, 400, {error:e.message});
        throw e;
      }
      return reply(res, 404, {error:'없는 조회입니다.'});
    }
    if (path === '/api/knowledge') {
      // 지식 저장소: GET 종류별 색인 상태, POST {query, asOf?, kinds?, symbol?} 검색 시험(AI의 knowledge_search와 같은 검색, 같은 기본 6개).
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'지식 저장소는 오너 로그인이 필요합니다.'});
      if (method === 'GET') return reply(res, 200, await knowledgeStatus());
      if (method !== 'POST') return reply(res, 405, {error:'조회 또는 검색만 됩니다.'});
      const input = await body(req, 4096);
      const query = typeof input?.query === 'string' ? input.query.trim().slice(0, 300) : '';
      if (!query) return reply(res, 400, {error:'찾을 내용을 입력하세요.'});
      const asOf = typeof input?.asOf === 'string' && input.asOf ? new Date(input.asOf) : null;
      if (asOf && Number.isNaN(asOf.getTime())) return reply(res, 400, {error:'기준 시각을 읽을 수 없습니다.'});
      const kinds = Array.isArray(input?.kinds) ? input.kinds.filter((k: unknown): k is KbKind => typeof k === 'string' && Object.hasOwn(kbKinds, k)) : [];
      const symbol = typeof input?.symbol === 'string' && /^[A-Z0-9][A-Z0-9.-]{0,11}$/.test(input.symbol) ? input.symbol : null;
      if(input?.symbol && !symbol)return reply(res,400,{error:'종목 코드를 확인하세요.'});
      const key = mode === 'fixture' ? null : (await credentials()).openai ?? null;
      const hits=await searchKnowledge({query,asOf,kinds,symbol,limit:6,ownerLinks:true},key);
      if(!authorized(token,'owner'))return reply(res,403,{error:'오너 로그인이 필요합니다.'});
      return reply(res,200,{hits});
    }
    if (path === '/api/ai-roles') {
      // 담당 AI: 역할별 모델·상태·오늘 호출. POST {role, model|null}로 역할의 모델을 바꾼다(null이면 기본 모델).
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'담당 AI는 오너 로그인이 필요합니다.'});
      if (method === 'POST') {
        const input = await body(req, 4096);
        try { await setRoleModel(input?.role, input?.model ?? null, input?.revision); } catch (e) {
          if (e instanceof RoleError) return reply(res, e.status, {error:e.message});
          throw e;
        }
      } else if (method !== 'GET') return reply(res, 405, {error:'조회 또는 변경만 됩니다.'});
      return reply(res, 200, await roleStatus());
    }
    if (path === '/api/market-signals' || path === '/api/market-signals/scorecard') {
      // 시장 신호·신호 성적표: market-wide signals (no orders). Owner only because holdings are flagged.
      if (method !== 'GET') return reply(res, 405, {error:'시장 신호 조회 전용입니다.'});
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'시장 신호는 오너 로그인이 필요합니다.'});
      const q = new URL(req.url!, 'http://localhost').searchParams;
      const market = q.get('market') === 'US' ? 'US' : 'KR';
      if (path.endsWith('/scorecard')) {
        const p = q.get('period');
        return reply(res, 200, await signalScorecard(market, p === '3m' || p === '3y' || p === '5y' ? p as Period : '1y'));
      }
      const kind = q.get('kind'), day = q.get('day');
      if (kind && !Object.hasOwn(signalKinds, kind)) return reply(res, 400, {error:'알 수 없는 신호 종류입니다.'});
      if (day && !/^\d{4}-\d\d-\d\d$/.test(day)) return reply(res, 400, {error:'날짜 형식은 YYYY-MM-DD입니다.'});
      return reply(res, 200, await marketSignalDay(market, {kind: kind as SignalKind | null, day}));
    }
    if (path === '/api/signals' && method === 'GET') {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'시그널은 오너 로그인이 필요합니다.'});
      const q = new URL(req.url!, 'http://localhost').searchParams;
      await expireSignals(db);
      return reply(res, 200, await listSignals(db, {market: q.get('market'), tab: q.get('tab')}));
    }
    const signalRoute = /^\/api\/signals\/(\d{1,18})$/.exec(path ?? '');
    if (signalRoute) {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'시그널은 오너 로그인이 필요합니다.'});
      if (method !== 'POST') return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
      const input = await body(req, 4096);
      const result = await transaction((c) => decideSignal(c, signalRoute[1], input));
      await audit('signal.' + result.status, signalRoute[1]);
      changed();
      return reply(res, 200, result);
    }
    // 전략 만들기·백테스트·보관함 (owner only: rules and results describe the owner's trading).
    if (path === '/api/strategies/templates' && method === 'GET') {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'전략 보관함은 오너 로그인이 필요합니다.'});
      return reply(res, 200, {items: templates.map((t) => ({label: t.label, prompt: t.prompt}))});
    }
    if (path === '/api/strategies/parse') {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'전략 보관함은 오너 로그인이 필요합니다.'});
      if (method !== 'POST') return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
      try {
        // A word left in a plain schedule must be a listed stock name, or the prompt goes the long way (model or rejection).
        const isName = async (w: string) => !!(await db.query('SELECT 1 FROM instruments WHERE name=$1 LIMIT 1', [w])).rowCount;
        return reply(res, 200, await parseStrategy(await body(req, 16 * 1024), (await credentials()).openai ?? null, mode === 'fixture', fetch, isName));
      } catch (e) {
        if (e instanceof ModelRequestError) return reply(res, e.upstreamStatus === 429 ? 429 : 502, {error: e.message});
        throw e;
      }
    }
    // 주간 리뷰: proposals are only stored; approving one makes a new version.
    const reviewRoute = /^\/api\/strategies\/(?:proposals(?:\/(\d{1,18}))?|(\d{1,18})\/review)$/.exec(path ?? '');
    if (reviewRoute) {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'전략 보관함은 오너 로그인이 필요합니다.'});
      const [, proposalId, strategyId] = reviewRoute;
      if (!proposalId && !strategyId) {
        if (method !== 'GET') return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
        return reply(res, 200, {items: await listProposals(db)});
      }
      if (method !== 'POST') return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
      if (proposalId) {
        const input = await body(req, 4 * 1024) as {decision?: unknown};
        const result = await transaction((c) => decideProposal(c, proposalId, input.decision));
        changed();
        return reply(res, 200, result);
      }
      try {
        const day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
        const id = await reviewStrategy(db, strategyId!, isoWeek(day), {key: (await credentials()).openai ?? null, simulated: mode === 'fixture', trigger: 'owner'});
        changed();
        return reply(res, 200, {proposalId: id, message: id ? '수정 제안을 만들었습니다.' : '지금 성적으로는 바꿀 점이 없다는 결과입니다.'});
      } catch (e) {
        if (e instanceof ModelRequestError) return reply(res, e.upstreamStatus === 429 ? 429 : 502, {error: e.message});
        throw e;
      }
    }
    // 백테스트 AI 해설: the model reads the stored card on the owner's request.
    const commentaryRoute = /^\/api\/backtests\/(\d{1,18})\/commentary$/.exec(path ?? '');
    if (commentaryRoute) {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'전략 보관함은 오너 로그인이 필요합니다.'});
      if (method !== 'POST') return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
      try {
        const out = await commentRun(db, commentaryRoute[1], {key: (await credentials()).openai ?? null, simulated: mode === 'fixture'});
        await audit('backtest.commentary', commentaryRoute[1]);
        return reply(res, 200, out);
      } catch (e) {
        if (e instanceof ModelRequestError) return reply(res, e.upstreamStatus === 429 ? 429 : 502, {error: e.message});
        throw e;
      }
    }
    // 채택 → 자동매매: adoption (mode, budget, max positions) and the intents adopted strategies wrote. No orders here.
    const adoptRoute = /^\/api\/strategies\/(\d{1,18})\/adoption$/.exec(path ?? '');
    if (adoptRoute) {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'채택은 오너 로그인이 필요합니다.'});
      const id = adoptRoute[1];
      if (method === 'GET') return reply(res, 200, {block: await adoptBlock(db, id), allocations: await listAllocations(db)});
      if (method === 'POST') {
        const input = await body(req, 4096) ?? {};
        if (input.remove === true) {
          const out = await transaction((c) => unadoptStrategy(c, id));
          await audit('strategy.unadopt', id); changed();
          return reply(res, 200, out);
        }
        const allocation = await transaction((c) => adoptStrategy(c, id, input));
        await audit('strategy.adopt', id); changed();
        return reply(res, 200, {allocation});
      }
      if (method === 'DELETE') {
        const out = await transaction((c) => unadoptStrategy(c, id));
        await audit('strategy.unadopt', id); changed();
        return reply(res, 200, out);
      }
      return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
    }
    if (path === '/api/watchlist') {
      // 관심종목·알림: the owner's list with closes, signals and close-based alerts. Alerts go to the AX feed; no orders.
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'관심종목은 오너 로그인이 필요합니다.'});
      if (method === 'GET') {
        const m = new URL(req.url!, 'http://localhost').searchParams.get('market');
        return reply(res, 200, await listWatchlist(m === 'KR' || m === 'US' ? m : null));
      }
      if (method !== 'POST') return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
      const input = await body(req, 4096) ?? {};
      try {
        const out = await changeWatchlist(input);
        await audit('watchlist.' + String(input.action), String(input.symbol ?? input.id ?? ''));
        return reply(res, 200, out);
      } catch (e) {
        if (e instanceof WatchError) return reply(res, e.status, {error:e.message});
        throw e;
      }
    }
    if (path === '/api/strategy-intents') {
      if (method !== 'GET') return reply(res, 405, {error:'매매 의도 조회 전용입니다.'});
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'매매 의도는 오너 로그인이 필요합니다.'});
      const q = new URL(req.url!, 'http://localhost').searchParams, m = q.get('market'), st = q.get('status');
      await expireIntents(db);
      return reply(res, 200, {items: await listIntents(db, {market: m === 'KR' || m === 'US' ? m : null,
        status: st && /^[a-z]{1,12}$/.test(st) ? st : null, strategyId: /^\d{1,18}$/.test(q.get('strategy') ?? '') ? q.get('strategy') : null}),
        allocations: await listAllocations(db)});
    }
    const explained = <T extends object>(run: T) => ({...run, explanation: explainRun(run as unknown as RunCard)});
    const labRoute = /^\/api\/(strategies|backtests)(?:\/(\d{1,18}))?$/.exec(path ?? '');
    if (labRoute) {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'전략 보관함은 오너 로그인이 필요합니다.'});
      const [, kind, id] = labRoute;
      if (kind === 'strategies' && !id && method === 'GET') return reply(res, 200, {items: await listStrategies(db)});
      if (kind === 'strategies' && id && method === 'GET') return reply(res, 200, {...await readStrategy(db, id), scorecards: await strategyScorecards(db, id), proposals: await listProposals(db, id)});
      if (kind === 'backtests' && id && method === 'GET') return reply(res, 200, explained(await readRun(db, id)));
      const allowed = kind === 'strategies' ? (id ? ['PUT', 'POST'] : ['POST']) : (id ? [] : ['POST']);
      if (!allowed.includes(method ?? '')) return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
      const input = await body(req, 64 * 1024);
      const result = kind === 'backtests' ? explained(await transaction((c) => runBacktest(c, input)))
        : await transaction((c) => (id ? updateStrategy(c, id, input) : createStrategy(c, input)));
      // Switching a strategy on (or changing its symbols) proposes signals from the newest closed bar right away.
      if (kind === 'strategies' && id && 'status' in result && result.status === 'signal')
        await transaction((c) => generateSignals(c, result.market, new Date(), id));
      changed();
      return reply(res, id || kind === 'backtests' ? 200 : 201, result);
    }
    if (path === '/api/data/coverage') {
      // 데이터 수집 범위: stored daily history depth per market and the major indices' daily bars.
      if (method !== 'GET') return reply(res, 405, {error:'데이터 수집 범위 조회 전용입니다.'});
      const m = new URL(req.url!, 'http://localhost').searchParams.get('market');
      return reply(res, 200, await coverage(m === 'KR' || m === 'US' ? m : null));
    }
    if (path === '/api/calendar') {
      // 이벤트 캘린더: market closures and expiries for everyone; report/review/recommend runs and filings of held or watched symbols for the owner.
      if (method !== 'GET') return reply(res, 405, {error:'이벤트 캘린더 조회 전용입니다.'});
      const q = new URL(req.url!, 'http://localhost').searchParams;
      return reply(res, 200, await eventCalendar({from: q.get('from'), to: q.get('to'), owner: authorized(token, 'owner')}));
    }
    if (path === '/api/market-temperature') {
      // 시장 온도계: breadth and index volatility as a 0~100 score against the past year. No holdings, so no owner check.
      if (method !== 'GET') return reply(res, 405, {error:'시장 온도계 조회 전용입니다.'});
      const market = new URL(req.url!, 'http://localhost').searchParams.get('market') === 'US' ? 'US' : 'KR';
      return reply(res, 200, await marketTemperature(market));
    }
    const overviewRoute = /^\/api\/market-overview\/(KR|US)$/.exec(path ?? '');
    if (overviewRoute) {
      if (method !== 'GET') return reply(res, 405, {error:'시장 개관 조회 전용입니다.'});
      return reply(res, 200, await marketOverview(db, overviewRoute[1] as 'KR' | 'US'));
    }
    const marketRoute = /^\/api\/market\/(KR|US)(?:\/([A-Za-z0-9.\-]{1,24})(?:\/(book|sources|chart|health))?)?$/.exec(path ?? '');
    if (marketRoute) {
      if (method !== 'GET') return reply(res, 405, {error:'종목 조회 전용입니다.'});
      const market = marketRoute[1] as 'KR' | 'US';
      const symbol = marketRoute[2]?.toUpperCase();
      if (!symbol) {
        const query = new URL(req.url!, 'http://localhost').searchParams.get('q') ?? '';
        if (query.length > 100) return reply(res, 400, {error:'검색어는 100자 이내로 입력하세요.'});
        return reply(res, 200, await searchInstruments(market, query));
      }
      if (marketRoute[3] === 'health') {
        const secrets = await credentials();
        return reply(res, 200, await financialHealth(db, market, symbol, {dartKey: secrets.dart?.apiKey ?? null, secAgent: secAgentOf(secrets), fixture: mode === 'fixture'}));
      }
      if (marketRoute[3] === 'sources') {
        const [sources, news] = await Promise.all([marketSources(market, symbol), newsForInstrument(db, market, symbol)]);
        return reply(res, sources ? 200 : 404, sources ? {...sources, news} : {error:'종목을 찾을 수 없습니다.'});
      }
      if (marketRoute[3] === 'chart') {
        try {
          const data = await chartPage(market, symbol, new URL(req.url!, 'http://localhost').searchParams);
          return reply(res, data ? 200 : 404, data ?? {error:'종목을 찾을 수 없습니다.'});
        } catch (e) {
          if (e instanceof ChartInputError) return reply(res, 400, {error:e.message});
          throw e;
        }
      }
      const detail = marketRoute[3] === 'book' ? await orderBook(market,symbol) :
        await marketDetail(market,symbol,new URL(req.url!, 'http://localhost').searchParams.get('history') !== '0');
      return reply(res, detail ? 200 : 404, detail ?? {error:'해당 시장에서 종목을 찾을 수 없습니다.'});
    }
    if (path === '/api/report-settings') {
      if (!authorized(token, 'owner')) return reply(res, 403, {error:'보고서 설정은 오너 로그인이 필요합니다.'});
      if (method === 'GET') return reply(res, 200, {...await readReportPolicy(), formats:reportFormats, maxLength:reportPromptLimit});
      if (method !== 'POST') return reply(res, 405, {error:'지원하지 않는 요청 방식입니다.'});
      const saved = await saveReportPolicy(await body(req, 128 * 1024));
      changed();
      return reply(res, 200, {...saved, formats:reportFormats, maxLength:reportPromptLimit});
    }
    if(path==='/api/strategy/US/power'){
      if(!authorized(token,'owner')||mode!=='paper')return reply(res,403,{error:'모의계좌 오너만 사용할 수 있습니다.'});
      if(method!=='POST')return reply(res,405,{error:'지원하지 않는 요청 방식입니다.'});
      await body(req,1024);
      return reply(res,200,{started:requestUsPower(changed)});
    }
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
      const input = path === '/api/ax' ? await body(req, 16 * 1024) : await body(req);
      const output = await runAction(path, input, changed, authorized(token, 'owner'));
      return reply(res, output.status, output.body);
    }
    return reply(res, 404, { error: '경로를 찾을 수 없습니다.' });
  } catch (e) {
    return reply(res, e instanceof InputError || e instanceof StrategyError || e instanceof ReportPolicyError || e instanceof LabError ? e.status : 503, {
      error:
        e instanceof InputError || e instanceof StrategyError || e instanceof ReportPolicyError || e instanceof LabError ? e.message : '처리할 수 없습니다. 서비스와 데이터 연결 상태를 확인하세요.',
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
  ws.once('message', async (buf) => {
    clearTimeout(timer);
    try {
      const { token } = JSON.parse(buf.toString());
      if (typeof token !== 'string' || !await activeSession(db,token) || ws.readyState!==WebSocket.OPEN) {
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
  for (const [ws, token] of peers) void activeSession(db,token)
    .then(ok=>{ if (!ok) ws.close(1008); }).catch(()=>ws.close(1008));
}, 30_000);
janitor.unref();
await initDb();
const stop = await startWorker(workerChanged);
const stopOntology=startOntology();
const stopReports = startReportWorker(workerChanged);
const stopEvaluations = startEvaluations(mode==='paper'?tickQualityJobs:undefined);
server.listen(port, process.env.HOST ?? '0.0.0.0', () =>
  console.log('거래 서버 준비 · ' + mode + ' · ' + port),
);
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearTimeout(workerCheck);
  clearTimeout(notification);
  clearInterval(janitor);
  stopEvaluations();
  for (const ws of peers.keys()) ws.terminate();
  server.close();
  await Promise.all([stop(), stopReports(),stopOntology()]);
  await db.end();
}
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
