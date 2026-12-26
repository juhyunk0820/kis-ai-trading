import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

// 총괄 AI 도구 호출: 조회 도구는 바로 실행해 근거(T-n)로 쓰고, card_ 도구는 카드 초안만 만든다(차례당 하나).
// 카드는 오너가 버튼을 눌러야 실행된다.
const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('총괄 AI는 도구로 조회하고 카드는 하나만 만든다', { skip: !connection }, async () => {
  const namespace = 'test_ax_sup_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({ connectionString: connection });
  const c = await pool.connect();
  const dir = await mkdtemp(join(tmpdir(), 'ax-sup-'));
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
      const { supervise, supervisorTools } = await import('../src/ax-supervisor.ts');
      const { changeChatAction, draftActionCard } = await import('../src/chat-actions.ts');
      const { readMandate } = await import('../src/mandate.ts');
      const runtime = { account: 'paper' as const, gateway: null, now: () => new Date() };
      await c.query("INSERT INTO chat_threads(id,title) VALUES('t','총괄') ON CONFLICT DO NOTHING");
      const message = async (q: string) => (await c.query(
        "INSERT INTO chat_messages(thread_id,question,answer,sources,status) VALUES('t',$1,'','[]','pending') RETURNING id::text", [q])).rows[0].id as string;
      await c.query('UPDATE settings SET running=true');

      const names = supervisorTools({ owner: true }, true).map((t) => t.name);
      for (const n of ['events_recent', 'controls_get', 'reports_recent', 'candidates_recent', 'card_order_place', 'card_controls_change', 'card_mandate_set', 'card_proposal_accept'])
        assert.ok(names.includes(n), n);
      assert.ok(!supervisorTools({ owner: true }, false).some((t) => t.name.startsWith('card_')));
      assert.deepEqual(supervisorTools({ owner: false }, true).filter((t) => t.name.startsWith('card_')), []);

      // 모델: 1) 운용 상태 조회 + 일시중지 카드, 2) 두 번째 카드 시도, 3) 답변.
      const replies = [
        [{ type: 'reasoning', id: 'rs_1', encrypted_content: 'x' },
          { type: 'function_call', call_id: 'c1', name: 'controls_get', arguments: '{}' },
          { type: 'function_call', call_id: 'c2', name: 'card_controls_change', arguments: '{"change":"pause"}' }],
        [{ type: 'function_call', call_id: 'c3', name: 'card_mandate_set', arguments: '{"kr_order_max":1000000}' }],
        [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"카드를 확인하세요.","evidence":["T-1"]}' }] }],
      ];
      const bodies: any[] = [];
      const fetcher: typeof fetch = async (_u, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ status: 'completed', output: replies[bodies.length - 1] });
      };
      const id = await message('오늘은 자동매매 좀 멈춰줘');
      const schema = { type: 'object', properties: { answer: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } }, required: ['answer', 'evidence'], additionalProperties: false };
      const run = await supervise({ apiKey: 'k', model: 'm' }, 'portfolio_analysis', schema, '분석가다.', { question: 'q' }, { threadId: 't', messageId: id }, fetcher);
      assert.deepEqual(run.out, { answer: '카드를 확인하세요.', evidence: ['T-1'] });
      assert.deepEqual(run.sources, [{ id: 'T-1', label: '도구 · controls_get' }]);
      assert.equal(run.card?.title, '자율 주문 일시중지');
      assert.equal(run.card?.status, 'pending');
      const outputs = (n: number) => bodies[n].input.filter((i: any) => i.type === 'function_call_output').map((i: any) => JSON.parse(i.output));
      assert.equal(outputs(1)[0].sourceId, 'T-1');
      assert.equal(outputs(1)[0].result.autonomousAllowed, true);
      assert.equal(outputs(1)[1].card, 'created');
      assert.match(outputs(2)[2].error, /이미 카드가 있습니다/);
      assert.ok(bodies[1].input.some((i: any) => i.type === 'reasoning' && i.encrypted_content === 'x'));
      assert.match(bodies[0].instructions, /card_로 시작하는 도구/);
      // Read-only route never offers a card and rejects hallucinated card calls.
      const restricted = await supervise({ apiKey: 'k', model: 'm' },'ax_read',schema,'조회 전용',{}, {threadId:'t',messageId:id},async (_url,init)=>{
        const body=JSON.parse(String(init?.body));
        assert.ok(body.tools.every((tool:any)=>!tool.name.startsWith('card_')));
        const output=Array.isArray(body.input)&&body.input.find((v:any)=>v.type==='function_call_output');
        if(output)assert.match(JSON.parse(output.output).error,/만들 수 없습니다/);
        return Response.json({status:'completed',output:output?replies[2]:[replies[0]![2]]});
      });
      assert.equal(restricted.card,undefined);
      // Nothing changed until the button.
      assert.equal((await c.query('SELECT running FROM settings')).rows[0].running, true);
      const approved = await changeChatAction(id, true, runtime);
      assert.equal(approved.status, 200);
      assert.equal((approved.body as any).action.status, 'done', JSON.stringify(approved.body));
      assert.equal((await c.query('SELECT running FROM settings')).rows[0].running, false);

      // 위임 한도 카드: 바뀌는 항목만 보여 주고, 버튼을 누르면 저장한다.
      const m1 = await message('국내 1건 한도 200만원으로');
      const card = await draftActionCard({ threadId: 't', messageId: m1 }, 'mandate_set', { kr_order_max: 2000000, max_weight_pct: 30 });
      assert.ok(typeof card !== 'string');
      assert.match(card.description, /국내 1건 최대 금액\(원\) · 제한 없음 → 2,000,000/);
      assert.match(card.description, /종목당 최대 비중\(%\) · 제한 없음 → 30/);
      assert.equal(card.passwordRequired, undefined); // paper
      assert.equal((await readMandate()).orderMax.KR, null);
      assert.equal(((await changeChatAction(m1, true, runtime)).body as any).action.status, 'done');
      const saved = await readMandate();
      assert.equal(saved.orderMax.KR, 2000000);
      assert.equal(saved.maxWeightPct, 30);
      assert.equal(await draftActionCard({ threadId: 't', messageId: await message('x') }, 'mandate_set', { kr_order_max: 2000000 }), '바뀌는 위임 한도가 없습니다.');

      // 카드를 만든 뒤 한도가 바뀌었으면 저장하지 않는다.
      const m2 = await message('한도 없애줘');
      const stale = await draftActionCard({ threadId: 't', messageId: m2 }, 'mandate_set', { clear: ['kr_order_max'] });
      assert.ok(typeof stale !== 'string');
      await c.query('UPDATE trading_mandate SET version=version+1');
      const refused = (await changeChatAction(m2, true, runtime)).body as any;
      assert.equal(refused.action.status, 'failed');
      assert.match(refused.action.result, /위임 한도가 바뀌었습니다/);
      assert.equal((await readMandate()).orderMax.KR, 2000000);
    } finally {
      await db.end();
    }
  } finally {
    await c.query('DROP SCHEMA ' + namespace + ' CASCADE').catch(() => {});
    c.release();
    await pool.end();
  }
});
