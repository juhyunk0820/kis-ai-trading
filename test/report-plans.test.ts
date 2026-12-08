import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { weekdayText, scheduleText } from '../src/report-schedule.ts';

test('보고서 일정 요일 표기', () => {
  assert.equal(weekdayText([]), '평일');
  assert.equal(weekdayText([1, 2, 3, 4, 5]), '평일');
  assert.equal(weekdayText([5]), '금요일');
  assert.equal(weekdayText([1, 3]), '월·수요일');
  assert.equal(weekdayText([1, 2, 3, 4, 5, 6, 7]), '매일');
  assert.equal(scheduleText({ time: '18:00', weekdays: [5], title: '미국 시장 보고서' }), '금요일 18:00 KST · 미국 시장 보고서');
});

// 대화로 만든 보고서 일정: 카드로 추가·삭제하고, 요일과 시각이 맞는 날에만 발행 칸이 생긴다. 보고서 AI는 조회 도구만 쓴다.
const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('보고서 일정 카드와 발행 칸', { skip: !connection }, async () => {
  const namespace = 'test_report_plans_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({ connectionString: connection });
  const c = await pool.connect();
  const dir = await mkdtemp(join(tmpdir(), 'report-plans-'));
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
      const { listSchedules, planSlots } = await import('../src/report-plans.ts');
      const { draftActionCard, changeChatAction } = await import('../src/chat-actions.ts');
      const { runTool } = await import('../src/ax-registry.ts');
      const runtime = { account: 'paper' as const, gateway: null, now: () => new Date() };
      await c.query("INSERT INTO chat_threads(id,title) VALUES('t','x') ON CONFLICT DO NOTHING");
      const message = async () => (await c.query(
        "INSERT INTO chat_messages(thread_id,question,answer,sources,status) VALUES('t','q','','[]','pending') RETURNING id::text")).rows[0].id as string;
      const turn = async () => ({ threadId: 't', messageId: await message() });

      const card = await draftActionCard(await turn(), 'report_schedule_add', { time: '18:00', weekdays: ['5'], focus: 'US' });
      assert.ok(typeof card !== 'string');
      assert.match(card.description, /금요일 18:00 KST · 미국 시장 보고서/);
      assert.equal((await listSchedules()).length, 0);
      assert.equal(((await changeChatAction(card.id, true, runtime)).body as any).action.status, 'done');
      const [plan] = await listSchedules();
      assert.deepEqual({ ...plan, id: undefined }, { id: undefined, time: '18:00', weekdays: [5], focus: 'US', title: '미국 시장 보고서' });
      assert.match(await draftActionCard(await turn(), 'report_schedule_add', { time: '18:00', weekdays: ['5'], focus: 'US' }) as string, /같은 일정이 이미 있습니다/);
      assert.match(await draftActionCard(await turn(), 'report_schedule_add', { time: '25:00' }) as string, /형식|HH:mm/);

      // 금요일 18:30 KST에는 발행 칸이 있고, 목요일·금요일 17:59에는 없다.
      const plans = await listSchedules();
      assert.deepEqual(planSlots(plans, new Date('2026-12-11T09:30:00Z')).map((s) => [s.id, s.focus]), [['R-SCH-' + plan.id + '-2026-12-11', 'US']]);
      assert.deepEqual(planSlots(plans, new Date('2026-12-10T09:30:00Z')), []);
      assert.deepEqual(planSlots(plans, new Date('2026-12-11T08:59:00Z')), []);

      const schedule = await runTool('reports_schedule', {}, { mode: 'paper', owner: true, now: () => new Date() }) as any;
      assert.equal(schedule.owned[0].when, '금요일 18:00 KST · 미국 시장 보고서');
      assert.equal(schedule.fixed.length, 4);

      const remove = await draftActionCard(await turn(), 'report_schedule_remove', { id: plan.id });
      assert.ok(typeof remove !== 'string');
      assert.equal(((await changeChatAction(remove.id, true, runtime)).body as any).action.status, 'done');
      assert.equal((await listSchedules()).length, 0);
      assert.ok(typeof await draftActionCard(await turn(), 'report_publish', { focus: 'KR' }) !== 'string');

      // 보고서(대화 차례 없음): 조회 도구만, 카드 규칙 없음.
      assert.ok(!supervisorTools({ owner: true }, false).some((t) => t.name.startsWith('card_')));
      const bodies: any[] = [];
      const fetcher: typeof fetch = async (_u, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"a","evidence":[]}' }] }] });
      };
      const schema = { type: 'object', properties: { answer: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } }, required: ['answer', 'evidence'], additionalProperties: false };
      const run = await supervise({ apiKey: 'k', model: 'm' }, 'portfolio_report', schema, '보고서.', {}, null, fetcher);
      assert.equal(run.card, undefined);
      assert.ok(bodies[0].tools.some((t: any) => t.name === 'reports_schedule'));
      assert.ok(!bodies[0].tools.some((t: any) => t.name.startsWith('card_')));
      assert.doesNotMatch(bodies[0].instructions, /card_/);
    } finally {
      await db.end();
    }
  } finally {
    await c.query('DROP SCHEMA ' + namespace + ' CASCADE').catch(() => {});
    c.release();
    await pool.end();
  }
});
