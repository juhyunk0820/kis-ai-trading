import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { gunzipSync } from 'node:zlib';

// The DB pool is created on first import, so the test schema is chosen before any import of the app's modules.
const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
const namespace = 'test_tracing_' + randomUUID().replaceAll('-', '');
if (connection) {
  const url = new URL(connection);
  url.searchParams.set('options', '-c search_path=' + namespace);
  process.env.DATABASE_URL = url.href;
}
process.env.APP_MODE = 'paper';
const { costUsd, redact } = await import('../src/tracing.ts');

// AI 호출 기록: 가리기, 비용, 트레이스 묶음, 도구 단계, 본문 90일 뒤 옮기기·180일 뒤 지우기.
test('본문 가리기: 비밀 칸, JSON 문자열 안, 암호화된 추론', () => {
  const r = redact({ input: JSON.stringify({ password: 'pw', question: 'q', nested: [{ apiKey: 'k', input_tokens: 3 }] }),
    items: [{ type: 'reasoning', encrypted_content: 'zzz' }], Authorization: 'Bearer x', account_no: '1234' }) as Record<string, any>;
  assert.equal(r.input.password, '[가림]');
  assert.equal(r.input.question, 'q');
  assert.equal(r.input.nested[0].apiKey, '[가림]');
  assert.equal(r.input.nested[0].input_tokens, 3, 'token counts are not secrets');
  assert.equal(r.items[0].encrypted_content, '[암호화된 추론 생략]');
  assert.equal(r.Authorization, '[가림]');
  assert.equal(r.account_no, '[가림]');
  assert.equal(redact('plain {text'), 'plain {text');
});

test('비용: 캐시 입력은 캐시 단가, 나머지 입력과 출력은 각 단가', () => {
  assert.equal(costUsd({ input: 2, cached: 0.2, output: 8 }, 1_000_000, 400_000, 100_000), 1.2 + 0.08 + 0.8);
  assert.equal(costUsd({ input: 2, cached: 0.2, output: 8 }, 0, 0, 0), 0);
});

function memoryStore() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, body: Uint8Array) { objects.set(key, body); },
    async get(key: string) { return objects.get(key) ?? null; },
    async delete(key: string) { objects.delete(key); },
    async list(prefix: string) { return [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, size: v.length, modified: '' })); },
  };
}

test('트레이스: 대화 한 차례에 모델 호출·도구 단계가 묶이고, 본문은 가려 저장되고 오래되면 옮겨진다', { skip: !connection }, async () => {
  const pool = new pg.Pool({ connectionString: connection });
  const dir = await mkdtemp(join(tmpdir(), 'tracing-'));
  await writeFile(join(dir, 'owner'), 'pw');
  process.env.APP_MODE = 'paper';
  process.env.OWNER_PASSWORD_FILE = join(dir, 'owner');
  process.env.DATA_DIR = dir;
  try {
    await pool.query('CREATE SCHEMA ' + namespace);
    const { db, initDb } = await import('../src/db.ts');
    try {
      await initDb();
      await import('../src/ai-roles.ts');
      const t = await import('../src/tracing.ts');
      const { askModel, askModelWithTools, objectSchema, textField } = await import('../src/model.ts');
      const { axTool, axAction } = await import('../src/ax-registry.ts');
      assert.ok(axTool('ai_traces_recent') && axTool('ai_usage_daily') && axAction('ai_price_set'));
      await t.setPrice('gpt-test', 2, 0.2, 8);
      await assert.rejects(t.setPrice('gpt test', 1, 1, 1), t.PriceError);

      let round = 0;
      const fetcher: typeof fetch = async (_u, init) => {
        const sent = JSON.parse(String(init?.body));
        assert.equal(sent.store, false);
        round++;
        const usage = { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 400 }, output_tokens_details: { reasoning_tokens: 60 } };
        if (round === 1) return Response.json({ status: 'completed', usage, output: [
          { type: 'reasoning', encrypted_content: 'secret-reasoning' },
          { type: 'function_call', name: 'lookup', arguments: '{"symbol":"005930"}', call_id: 'c1' }] });
        return Response.json({ status: 'completed', usage, output: [{ type: 'message', content: [{ type: 'output_text', text: '{"a":"ok"}' }] }] });
      };
      const key = { apiKey: 'sk-should-never-appear', model: 'gpt-test-2026-12-01' };
      const out = await t.withTrace('ax.chat', () => askModelWithTools(key, 'ax_answer', objectSchema({ a: textField }), 'inst',
        { question: '삼성전자?', password: 'hunter2' }, [{ name: 'lookup', description: 'd', parameters: { type: 'object' } }],
        (c) => t.traceSpan('tool', c.name, JSON.parse(c.arguments), async () => '{"price":1}'), { fetcher }), { subject: 'chat:1' });
      assert.deepEqual(out, { a: 'ok' });

      const [trace] = await t.listTraces();
      assert.equal(trace.name, 'ax.chat');
      assert.equal(trace.subject, 'chat:1');
      assert.equal(trace.ok, true);
      assert.equal(trace.calls, 2);
      assert.equal(trace.steps, 1);
      assert.deepEqual(trace.roles, ['supervisor']);
      assert.equal(trace.inputTokens, 2000);
      // 600 uncached × $2 + 400 cached × $0.2 + 100 × $8, per million, twice; the dated model uses the prefix price.
      assert.equal(trace.costUsd, 2 * (600 * 2 + 400 * 0.2 + 100 * 8) / 1e6);

      const full = (await t.readTrace(trace.id))!;
      assert.equal(full.calls.length, 2);
      assert.equal(full.calls[0].cachedTokens, 400);
      assert.equal(full.calls[0].reasoningTokens, 60);
      assert.equal(full.spans[0].name, 'lookup');
      assert.deepEqual(full.spans[0].input, { symbol: '005930' });
      const saved = JSON.stringify(full.calls);
      assert.ok(!saved.includes('sk-should-never-appear') && !saved.includes('hunter2') && !saved.includes('secret-reasoning'));
      assert.equal(full.calls[0].request.input[0].content.question, '삼성전자?');

      // A call outside any trace gets its own trace named after the task; a trace without calls is not kept.
      await askModel(key, 'weekly_review', objectSchema({ a: textField }), 'i', {}, fetcher);
      await t.withTrace('report', async () => 'nothing');
      const names = (await t.listTraces()).map((x) => x.name);
      assert.deepEqual(names.sort(), ['ax.chat', 'weekly_review']);
      const failing: typeof fetch = async () => Response.json({ error: { code: 'x' } }, { status: 500 });
      await assert.rejects(t.withTrace('preopen.plan', () => askModel(key, 'session_candidates', objectSchema({ a: textField }), 'i', {}, failing)));
      const [failed] = await t.listTraces({ failed: true });
      assert.equal(failed.name, 'preopen.plan');
      assert.equal(failed.ok, false);
      assert.equal(failed.errors, 1);

      // Prompt versions: both ax_answer rounds share one version (same instructions, schema, tools).
      const versions = await t.promptVersions('ax_answer');
      assert.equal(versions.length, 1);
      assert.equal(versions[0].calls, 2);
      assert.equal((await t.readPromptVersion(versions[0].id))!.instructions.startsWith('inst'), true);
      assert.equal((await t.promptVersions('session_candidates'))[0].errors, 1);
      const usage = await t.usageByDay(7);
      assert.equal(usage.find((u) => u.role === 'supervisor')!.calls, 2);

      // 90 days later bodies move to the store; without a store they are dropped after 180 days.
      await db.query(`UPDATE ai_payloads SET at = now() - interval '100 days' WHERE call_id IN (SELECT id FROM ai_calls WHERE trace_id=$1)`, [trace.id]);
      const store = memoryStore();
      assert.deepEqual(await t.moveOldPayloads(store), { archived: 2, purged: 0 });
      const archived = (await t.readTrace(trace.id, store))!;
      assert.equal(archived.calls[0].request.input[0].content.question, '삼성전자?', 'read back from the store');
      const keyName = [...store.objects.keys()][0];
      assert.match(keyName, /^paper\/ai-payloads\/\d{4}-\d{2}\/\d+\.json\.gz$/);
      assert.ok(JSON.parse(gunzipSync(store.objects.get(keyName)!).toString()).response);
      await db.query(`UPDATE ai_payloads SET at = now() - interval '200 days' WHERE request IS NOT NULL`);
      assert.deepEqual(await t.moveOldPayloads(null), { archived: 0, purged: 2 });
      assert.equal((await db.query('SELECT count(*)::int AS n FROM ai_calls')).rows[0].n, 4, 'metadata stays');
    } finally {
      await db.end();
    }
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await pool.end();
  }
});

test('프롬프트 버전: 지시문·형식·도구가 같으면 같은 버전, 바뀌면 새 버전', async () => {
  const { promptFingerprint } = await import('../src/model.ts');
  const base = { instructions: 'a', text: { format: { schema: { type: 'object' } } }, tools: [{ name: 'y' }, { name: 'x' }], input: '1' };
  const same = promptFingerprint({ ...base, input: '2', tools: [{ name: 'x' }, { name: 'y' }] });
  assert.equal(promptFingerprint(base).hash, same.hash, 'input and tool order do not matter');
  assert.notEqual(promptFingerprint({ ...base, instructions: 'b' }).hash, same.hash);
  assert.notEqual(promptFingerprint({ ...base, tools: [{ name: 'x' }] }).hash, same.hash);
  assert.match(same.hash, /^[0-9a-f]{12}$/);
});
