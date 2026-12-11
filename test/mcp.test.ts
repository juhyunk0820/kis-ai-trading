import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

// 앱 전용 MCP 서버: 토큰 발급·끊기, initialize → tools/list → tools/call, 카드 없음, 호출 기록, 인증·속도 제한.
const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
const namespace = 'test_mcp_' + randomUUID().replaceAll('-', '');
if (connection) {
  const url = new URL(connection);
  url.searchParams.set('options', '-c search_path=' + namespace);
  process.env.DATABASE_URL = url.href;
}
process.env.APP_MODE = 'paper';

test('MCP: 연결 토큰으로 조회 도구만 쓰고, 호출은 AI 기록에 남는다', { skip: !connection }, async () => {
  const pool = new pg.Pool({ connectionString: connection });
  const dir = await mkdtemp(join(tmpdir(), 'mcp-'));
  await writeFile(join(dir, 'owner'), 'pw');
  process.env.OWNER_PASSWORD_FILE = join(dir, 'owner');
  process.env.DATA_DIR = dir;
  await pool.query('CREATE SCHEMA ' + namespace);
  const { db, initDb } = await import('../src/db.ts');
  let server: http.Server | null = null;
  try {
    await initDb();
    await import('../src/ax-tools.ts');
    await import('../src/ai-roles.ts');
    const m = await import('../src/mcp.ts');
    const { listTraces, readTrace } = await import('../src/tracing.ts');
    const { axActions } = await import('../src/ax-registry.ts');
    server = http.createServer((req, res) => void m.mcpHttp(req, res));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/mcp';
    const created = await m.createClient('Claude Code');
    assert.match(created.token, /^kismcp_[A-Za-z0-9_-]{43}$/);
    await assert.rejects(m.createClient(''), m.McpClientError);
    const stored = (await db.query('SELECT token_hash FROM mcp_clients')).rows[0].token_hash as Buffer;
    assert.ok(!stored.toString('utf8').includes(created.token), 'only the hash is stored');

    let id = 0;
    const rpc = async (method: string, params?: unknown, token = created.token, notification = false) => {
      const res = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ jsonrpc: '2.0', method, ...(notification ? {} : { id: ++id }), ...(params ? { params } : {}) }) });
      return { status: res.status, body: res.status === 202 ? null : await res.json() };
    };
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.status, 200);
    assert.equal(init.body.result.protocolVersion, '2025-06-18');
    assert.equal(init.body.result.serverInfo.name, 'kis-ai-trading');
    assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).body.result.protocolVersion, m.mcpVersions[0]);
    assert.equal((await rpc('notifications/initialized', undefined, created.token, true)).status, 202);

    const list = (await rpc('tools/list')).body.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
    assert.ok(list.some((t) => t.name === 'events_recent'));
    assert.ok(list.every((t) => t.annotations.readOnlyHint));
    for (const a of axActions()) assert.ok(!list.some((t) => t.name === a.name || t.name === 'card_' + a.name), 'no cards over MCP: ' + a.name);

    const call = await rpc('tools/call', { name: 'controls_get', arguments: {} });
    assert.equal(call.body.result.isError, false);
    assert.ok(JSON.parse(call.body.result.content[0].text));
    const bad = await rpc('tools/call', { name: 'events_recent', arguments: { nope: 1 } });
    assert.equal(bad.body.result.isError, true);
    assert.equal((await rpc('tools/call', { name: 'order_place', arguments: {} })).body.error.code, -32602);
    assert.equal((await rpc('resources/subscribe')).body.error.code, -32601);

    const [trace] = await listTraces({ name: 'mcp' });
    assert.equal(trace.subject, 'mcp:Claude Code');
    assert.equal((await readTrace(trace.id))!.spans[0].kind, 'mcp');
    assert.equal((await m.listClients())[0].calls, 2);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM app_events WHERE kind='mcp.connected'`)).rows[0].n, 1);

    // Auth: missing, wrong, revoked; GET has no stream.
    assert.equal((await rpc('ping', undefined, 'kismcp_' + 'x'.repeat(43))).status, 401);
    assert.equal((await fetch(base, { method: 'GET', headers: { Authorization: 'Bearer ' + created.token } })).status, 405);
    const batch = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + created.token }, body: '[]' });
    assert.equal((await batch.json()).error.code, -32600);
    await m.revokeClient(created.id);
    assert.equal((await rpc('ping')).status, 401);
    assert.equal((await m.listClients()).length, 0);
  } finally {
    server?.close();
    await db.end();
    await pool.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await pool.end();
  }
});
