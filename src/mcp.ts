// 앱 전용 MCP 서버(/mcp). 외부 AI 클라이언트(Claude Code, Claude Desktop, Codex 등)가 우리 앱의 조회 도구를 쓰게 한다.
// 도구는 AX 등록부(src/ax-registry.ts)의 조회 도구를 그대로 내보낸다: 화면·AX와 같은 서비스 함수, 아무것도 바꾸지 않는다.
// 카드(주문·설정 변경)는 내보내지 않는다. 바꾸는 일은 앱에서 오너가 버튼을 눌러야 한다.
// 자료(resources): 앱 데이터 지도 kis://schema/entities(종류별 …/<kind>)와 한 건 조회 템플릿 kis://entity/{ref}.
// 프롬프트(prompts): 플레이북 6개(주문 경위 추적, 종목 점검 …). 모두 앱 데이터 이해 계층(src/semantic)에서 나온다.
// 전송: Streamable HTTP의 POST 한 번 = JSON-RPC 한 건, 응답은 application/json(SSE 없음). 세션 없음.
// 인증: 오너가 앱에서 클라이언트마다 발급한 토큰(Bearer). DB에는 sha256만 둔다. 클라이언트마다 분당 120회.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, transaction } from './db.ts';
import { mode } from './config.ts';
import { axTools, runTool, type AxContext } from './ax-registry.ts';
import { traceSpan, withTrace } from './tracing.ts';
import { recordEvent } from './events.ts';
import { entities, entityGet, playbook, playbookPrompt, playbooks, schemaDescribe, SemanticError, serverInstructions } from './semantic/index.ts';

export const mcpVersions = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'] as const;
const serverInfo = { name: 'kis-ai-trading', title: 'KIS AI Trading', version: '0.1.0' };
// 서버 안내문은 개체 목록(src/semantic/entities.ts)에서 만든다. 코드와 따로 놀지 않게 한 곳에서만 쓴다.
const instructions = serverInstructions();
const maxBody = 64 * 1024, maxResult = 200_000, perMinute = 120;

export type McpClient = { id: string; name: string; scope: 'read' };
const hash = (token: string) => createHash('sha256').update(token).digest();

/** Issues a client token. The token is shown once; only its hash is stored. */
export async function createClient(name: unknown) {
  if (typeof name !== 'string' || !/^[\p{L}\p{N} ._-]{1,40}$/u.test(name.trim())) throw new McpClientError('이름은 1~40자(글자·숫자·공백·._-)입니다.');
  const token = 'kismcp_' + randomBytes(32).toString('base64url');
  // One transaction under a lock: the limit check, the client and its audit line commit together or not at all.
  const row = await transaction(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(4172590)');
    if ((await c.query('SELECT count(*)::int AS n FROM mcp_clients WHERE revoked_at IS NULL')).rows[0].n >= 10) throw new McpClientError('연결은 10개까지입니다. 쓰지 않는 연결을 먼저 끊으세요.');
    const { rows: [r] } = await c.query(`INSERT INTO mcp_clients(name,token_hash,scope) VALUES($1,$2,'read') RETURNING id::text,name,scope,created_at AS "createdAt"`,
      [name.trim(), hash(token)]);
    await c.query('INSERT INTO activity(action,detail) VALUES($1,$2)', ['mcp.client.create', r.name]);
    return r;
  });
  return { ...row, token };
}
export async function revokeClient(id: unknown) {
  if (typeof id !== 'string' || !/^\d{1,18}$/.test(id)) throw new McpClientError('연결 id가 올바르지 않습니다.');
  const { rows } = await db.query('UPDATE mcp_clients SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL RETURNING name', [id]);
  if (!rows.length) throw new McpClientError('이미 끊었거나 없는 연결입니다.');
  await db.query('INSERT INTO activity(action,detail) VALUES($1,$2)', ['mcp.client.revoke', rows[0].name]);
}
export async function listClients() {
  return (await db.query(`SELECT id::text,name,scope,created_at AS "createdAt",last_used_at AS "lastUsedAt",calls::int
    FROM mcp_clients WHERE revoked_at IS NULL ORDER BY created_at`)).rows;
}
export class McpClientError extends Error {}

async function authenticate(header: string | undefined): Promise<McpClient | null> {
  const token = /^Bearer (kismcp_[A-Za-z0-9_-]{43})$/.exec(header ?? '')?.[1];
  if (!token) return null;
  const h = hash(token);
  const { rows } = await db.query('SELECT id::text,name,scope,token_hash FROM mcp_clients WHERE token_hash=$1 AND revoked_at IS NULL', [h]);
  const row = rows[0];
  if (!row || !timingSafeEqual(Buffer.from(row.token_hash), h)) return null;
  return { id: row.id, name: row.name, scope: row.scope };
}

const windows = new Map<string, { start: number; count: number }>();
function limited(id: string) {
  const now = Date.now(), w = windows.get(id);
  if (!w || now - w.start > 60_000) { windows.set(id, { start: now, count: 1 }); return false; }
  return ++w.count > perMinute;
}

type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> };
const ok = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id, result });
const fail = (id: Rpc['id'] | null, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const ctx = (): AxContext => ({ mode, owner: true, now: () => new Date() });

/** The tools an MCP client sees: every registered read tool, marked read-only. */
export function mcpTools() {
  return axTools({ owner: true }).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.input,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }));
}

/** Read-only resources: the data map as a whole and one per entity kind. */
export function mcpResources() {
  return [
    { uri: 'kis://schema/entities', name: 'entities', title: '앱 데이터 지도', mimeType: 'application/json',
      description: '개체 종류, 표, 시각의 뜻, 단위, 개체 사이 연결, 읽는 도구. 처음 연결했을 때 먼저 읽으세요.' },
    ...entities.map((e) => ({ uri: 'kis://schema/entities/' + e.kind, name: 'entity-' + e.kind, title: '개체: ' + e.label,
      mimeType: 'application/json', description: e.about.slice(0, 200) })),
  ];
}
async function readResource(uri: string): Promise<unknown | null> {
  if (uri === 'kis://schema/entities') return schemaDescribe();
  const kind = /^kis:\/\/schema\/entities\/([a-z]+)$/.exec(uri)?.[1];
  if (kind) return entities.some((e) => e.kind === kind) ? schemaDescribe(kind) : null;
  const ref = /^kis:\/\/entity\/(.{3,120})$/.exec(uri)?.[1];
  if (ref) {
    let text: string;
    try { text = decodeURIComponent(ref); } catch { throw new SemanticError('ref의 % 인코딩이 올바르지 않습니다.'); }
    const got = await entityGet(text);
    return 'found' in got && got.found === false ? null : got;
  }
  return null;
}

/** Handles one JSON-RPC message. Returns null for notifications (HTTP 202, no body). */
export async function handleMcp(msg: unknown, client: McpClient): Promise<unknown | null> {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return fail(null, -32600, '요청은 JSON-RPC 객체 하나여야 합니다.');
  const m = msg as Rpc;
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return fail(m.id ?? null, -32600, 'JSON-RPC 2.0 요청이 아닙니다.');
  const isNotification = m.id === undefined;
  if (isNotification) return null;
  switch (m.method) {
    case 'initialize': {
      const asked = String(m.params?.protocolVersion ?? '');
      return ok(m.id, {
        protocolVersion: (mcpVersions as readonly string[]).includes(asked) ? asked : mcpVersions[0],
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo,
        instructions,
      });
    }
    case 'ping':
      return ok(m.id, {});
    case 'tools/list':
      return ok(m.id, { tools: mcpTools() });
    case 'resources/list':
      return ok(m.id, { resources: mcpResources() });
    case 'resources/templates/list':
      return ok(m.id, { resourceTemplates: [{ uriTemplate: 'kis://entity/{ref}', name: 'entity', title: '앱 기록 한 건',
        description: 'ref(종류:id, 예: order:O-017, stock:KR:005930) 한 건의 기록과 이어진 기록의 ref', mimeType: 'application/json' }] });
    case 'resources/read': {
      const uri = String(m.params?.uri ?? '');
      try {
        const data = await withTrace('mcp', () => traceSpan('mcp', 'resources/read', { uri }, () => readResource(uri)),
          { subject: 'mcp:' + client.name, meta: { client: client.id } });
        if (data === null) return fail(m.id, -32002, '없는 자료입니다: ' + uri.slice(0, 120));
        await db.query('UPDATE mcp_clients SET last_used_at=now(),calls=calls+1 WHERE id=$1', [client.id]).catch(() => {});
        let text = JSON.stringify(data);
        if (text.length > maxResult) text = text.slice(0, maxResult) + ' …(잘림)';
        return ok(m.id, { contents: [{ uri, mimeType: 'application/json', text }] });
      } catch (e) {
        if (e instanceof SemanticError) return fail(m.id, -32602, e.message);
        return fail(m.id, -32603, '자료를 읽지 못했습니다.');
      }
    }
    case 'prompts/list':
      return ok(m.id, { prompts: playbooks.map((p) => ({ name: p.name, title: p.title, description: p.description,
        arguments: p.args.map((a) => ({ name: a.name, description: a.description, required: a.required })) })) });
    case 'prompts/get': {
      const p = playbook(String(m.params?.name ?? ''));
      if (!p) return fail(m.id, -32602, '없는 프롬프트입니다: ' + String(m.params?.name ?? '').slice(0, 60));
      const raw = m.params?.arguments;
      const args: Record<string, string> = {};
      if (raw && typeof raw === 'object') for (const a of p.args) { const v = (raw as Record<string, unknown>)[a.name]; if (typeof v === 'string') args[a.name] = v.slice(0, 200); }
      const missing = p.args.find((a) => a.required && !args[a.name]?.trim());
      if (missing) return fail(m.id, -32602, '필요한 입력: ' + missing.name);
      return ok(m.id, { description: p.description, messages: [{ role: 'user', content: { type: 'text', text: playbookPrompt(p, args) } }] });
    }
    case 'tools/call': {
      const name = String(m.params?.name ?? '');
      const args = m.params?.arguments ?? {};
      if (!mcpTools().some((t) => t.name === name)) return fail(m.id, -32602, '없는 도구입니다: ' + name);
      try {
        const result = await withTrace('mcp', () => traceSpan('mcp', name, args, () => runTool(name, args, ctx())),
          { subject: 'mcp:' + client.name, meta: { client: client.id } });
        await db.query('UPDATE mcp_clients SET last_used_at=now(),calls=calls+1 WHERE id=$1', [client.id]).catch(() => {});
        const isError = !!result && typeof result === 'object' && 'error' in (result as object) && Object.keys(result as object).length === 1;
        let text = JSON.stringify(result ?? null);
        if (text.length > maxResult) text = text.slice(0, maxResult) + ' …(잘림: 범위를 좁혀 다시 조회하세요)';
        return ok(m.id, { content: [{ type: 'text', text }], isError });
      } catch {
        return ok(m.id, { content: [{ type: 'text', text: '도구를 실행하지 못했습니다: ' + name }], isError: true });
      }
    }
    default:
      return fail(m.id, -32601, '지원하지 않는 메서드입니다: ' + m.method);
  }
}

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}
/** HTTP glue for POST /mcp. Origin is checked by the caller (same-origin or none). */
export async function mcpHttp(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST') return send(res, 405, fail(null, -32000, 'POST만 지원합니다(서버 알림 스트림 없음).'), { Allow: 'POST' });
  const client = await authenticate(req.headers.authorization);
  if (!client) {
    return send(res, 401, fail(null, -32001, '앱에서 발급한 MCP 연결 토큰이 필요합니다.'), { 'WWW-Authenticate': 'Bearer realm="kis-ai-trading-mcp"' });
  }
  if (limited(client.id)) return send(res, 429, fail(null, -32002, '요청이 너무 많습니다. 1분 뒤 다시 시도하세요.'), { 'Retry-After': '60' });
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, fail(null, -32700, 'JSON 요청이 필요합니다.'));
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBody) return send(res, 413, fail(null, -32600, '요청이 너무 큽니다.'));
    chunks.push(Buffer.from(chunk));
  }
  let msg: unknown;
  try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, fail(null, -32700, 'JSON을 읽을 수 없습니다.')); }
  const out = await handleMcp(msg, client);
  if (out === null) { res.writeHead(202, { 'Cache-Control': 'no-store' }); return res.end(); }
  if ((msg as Rpc)?.method === 'initialize' && (out as { result?: unknown }).result) {
    await recordEvent({ kind: 'mcp.connected', title: `외부 AI 연결: ${client.name}`, severity: 'info', subject: 'mcp:' + client.id,
      body: '이 연결은 조회 도구만 쓸 수 있습니다.', dedupe: `mcp-init:${client.id}:${new Date().toISOString().slice(0, 10)}` }).catch(() => {});
  }
  send(res, 200, out);
}
