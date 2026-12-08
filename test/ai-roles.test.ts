import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

// 담당 AI 등록부: 작업(task)마다 역할이 정해지고, 역할별 모델을 바꾸면 그 역할의 호출만 바뀐다. 호출은 모두 기록된다.
const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('담당 AI: 역할별 모델과 호출 기록', { skip: !connection }, async () => {
  const namespace = 'test_ai_roles_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({ connectionString: connection });
  const c = await pool.connect();
  const dir = await mkdtemp(join(tmpdir(), 'ai-roles-'));
  await writeFile(join(dir, 'owner'), 'pw');
  process.env.APP_MODE = 'paper';
  process.env.OWNER_PASSWORD_FILE = join(dir, 'owner');
  process.env.DATA_DIR = dir;
  try {
    await c.query('CREATE SCHEMA ' + namespace);
    await c.query('SET search_path TO ' + namespace);
    const url = new URL(connection!);
    url.searchParams.set('options', '-c search_path=' + namespace);
    process.env.DATABASE_URL = url.href;
    const { db, initDb } = await import('../src/db.ts');
    try {
      await initDb();
      const { roleStatus, setRoleModel, roleOf, RoleError } = await import('../src/ai-roles.ts');
      const { askModel, objectSchema, textField } = await import('../src/model.ts');
      const { draftActionCard, changeChatAction } = await import('../src/chat-actions.ts');
      const { axTool } = await import('../src/ax-registry.ts');
      assert.equal(roleOf('session_candidates'), 'preopen');
      assert.equal(roleOf('ax_answer'), 'supervisor');
      assert.equal(roleOf('something_new'), 'other');
      assert.ok(axTool('ai_roles_status'));

      const models: string[] = [];
      let fail = false;
      const fetcher: typeof fetch = async (_u, init) => {
        models.push(JSON.parse(String(init?.body)).model);
        if (fail) return Response.json({ error: { code: 'model_not_found' } }, { status: 404 });
        return Response.json({ status: 'completed', usage: { input_tokens: 120, output_tokens: 30 },
          output: [{ type: 'message', content: [{ type: 'output_text', text: '{"a":"x"}' }] }] });
      };
      const key = { apiKey: 'k', model: 'base-model' };
      const ask = (task: string) => askModel(key, task, objectSchema({ a: textField }), 'i', {}, fetcher);

      await setRoleModel('preopen', 'gpt-test-1');
      await ask('session_candidates');
      await ask('ax_answer');
      assert.deepEqual(models, ['gpt-test-1', 'base-model']);
      fail = true;
      await assert.rejects(ask('session_candidates'));
      fail = false;
      await assert.rejects(setRoleModel('preopen', 'bad model!'), RoleError);
      await assert.rejects(setRoleModel('nobody', null), RoleError);

      const { rows } = await c.query('SELECT role,task,model,ok,input_tokens,output_tokens,error FROM ai_calls ORDER BY id');
      assert.deepEqual(rows.map((r) => [r.role, r.task, r.model, r.ok]), [
        ['preopen', 'session_candidates', 'gpt-test-1', true], ['supervisor', 'ax_answer', 'base-model', true], ['preopen', 'session_candidates', 'gpt-test-1', false]]);
      assert.equal(rows[0].input_tokens, 120);
      assert.match(rows[2].error, /모델 접근/);

      const status = await roleStatus();
      const preopen = status.roles.find((r) => r.id === 'preopen')!;
      assert.equal(preopen.modelOverride, 'gpt-test-1');
      assert.equal(preopen.model, 'gpt-test-1');
      assert.equal(preopen.today.calls, 2);
      assert.equal(preopen.today.errors, 1);
      assert.equal(preopen.last?.ok, false);
      assert.equal(preopen.state, '자율 주문 일시중지');
      assert.equal(status.roles.find((r) => r.id === 'supervisor')!.modelOverride, null);
      assert.ok(!status.roles.some((r) => r.id === 'other'));

      // 카드로 기본 모델로 되돌리기.
      await c.query("INSERT INTO chat_threads(id,title) VALUES('t','x') ON CONFLICT DO NOTHING");
      const { rows: [m] } = await c.query("INSERT INTO chat_messages(thread_id,question,answer,sources,status) VALUES('t','q','','[]','pending') RETURNING id::text");
      const card = await draftActionCard({ threadId: 't', messageId: m.id }, 'ai_role_model_set', { role: 'preopen', use_default: true });
      assert.ok(typeof card !== 'string');
      assert.match(card.description, /gpt-test-1 → 기본 모델/);
      const done = (await changeChatAction(m.id, true, { account: 'paper', gateway: null, now: () => new Date() })).body as any;
      assert.equal(done.action.status, 'done');
      assert.equal((await roleStatus()).roles.find((r) => r.id === 'preopen')!.modelOverride, null);
      models.length = 0;
      await ask('session_candidates');
      assert.deepEqual(models, ['base-model']);
    } finally {
      await db.end();
    }
  } finally {
    await c.query('DROP SCHEMA ' + namespace + ' CASCADE').catch(() => {});
    c.release();
    await pool.end();
  }
});
