import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('이벤트 기록: 주문·제안·운용 제어·시그널·전략·보고서가 어느 경로로 바뀌어도 남고, AX 카드로 제안을 처리한다', {skip: !connection}, async () => {
  const namespace = 'test_events_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({connectionString: connection});
  const c = await pool.connect();
  try {
    await c.query('CREATE SCHEMA ' + namespace);
    await c.query('SET search_path TO ' + namespace);
    const url = new URL(connection!);
    url.searchParams.set('options', '-c search_path=' + namespace);
    process.env.DATABASE_URL = url.href;
    const {db, initDb} = await import('../src/db.ts');
    try {
      await initDb();
      // Schema load is repeatable (every server start runs it).
      await initDb();
      const {listEvents, recordEvent} = await import('../src/events.ts');
      const kinds = async () => (await listEvents({limit: 200})).map((e) => e.kind).reverse();
      const day = '2026-12-03';

      // A strategy (signals side), an adopted-strategy candidate and a pre-open candidate.
      const {rows: [s]} = await c.query("INSERT INTO strategies(name,market,status) VALUES('20일 돌파','KR','signal') RETURNING id");
      await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin,source,strategy_id)
        VALUES('AD1','KR','005930','삼성전자','KRX',$1,'buy',3,50000,'t','[]','strategy','adopted',$2)`, [day, s.id]);
      await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin)
        VALUES('PO1','KR','000660','SK하이닉스','KRX',$1,'buy',2,100000,'t','[]','strategy')`, [day]);
      // Rows written before this change get source 'preopen' on the next schema load.
      await initDb();
      assert.equal((await c.query("SELECT source FROM candidates WHERE id='PO1'")).rows[0].source, 'preopen');

      // Orders: 'sending' is not an event; open, partial and filled are, once each.
      await c.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,status,trading_date)
        VALUES('O1','AD1','KR','005930','KRX','buy',3,50000,'sending',$1)`, [day]);
      await c.query("UPDATE orders SET status='open',broker_id='1' WHERE id='O1'");
      await c.query("UPDATE orders SET status='open',updated_at=now() WHERE id='O1'");
      await c.query("UPDATE orders SET status='partial',filled=1 WHERE id='O1'");
      await c.query("UPDATE orders SET status='filled',filled=3 WHERE id='O1'");
      const sent = (await listEvents({kinds: ['order.sent']}))[0];
      assert.equal(sent.title, '[자율] 삼성전자 3주 매수 접수');
      assert.match(sent.body, /^20일 돌파 · 지정가 50000/);
      assert.equal(sent.data.source, 'adopted');
      assert.equal(sent.subject, 'order:O1');

      // Proposals: created and decided, not the upsert that only refreshes the reason.
      await c.query("INSERT INTO order_proposals(candidate_id,code,reason) VALUES('PO1','order','1건 한도 초과')");
      await c.query("UPDATE order_proposals SET reason='1건 한도 초과 (갱신)' WHERE candidate_id='PO1'");
      const proposal = (await listEvents({kinds: ['proposal']}))[0];
      assert.equal(proposal.title, '[제안] SK하이닉스 2주 매수 · 위임 한도 초과');
      assert.equal(proposal.severity, 'notice');

      // Controls, mandate, signal, strategy pause, report, weekly review.
      await c.query('UPDATE settings SET halted=true');
      await c.query('UPDATE settings SET halted=false, running=true');
      await c.query('UPDATE trading_mandate SET version=version+1');
      await c.query("INSERT INTO strategy_versions(strategy_id,version,rules) VALUES($1,1,'{}')", [s.id]);
      await c.query(`INSERT INTO signals(strategy_id,version,market,symbol,name,side,bar_day,reference_price,quantity,limit_price,trading_date,reason,expires_at)
        VALUES($1,1,'KR','005930','삼성전자','buy',$2,50000,3,50000,$2,'매수 조건 충족',now()+interval '1 day')`, [s.id, day]);
      await c.query("UPDATE strategies SET status='paused',paused_reason='성적표 하위 5% 미만' WHERE id=$1", [s.id]);
      await c.query("INSERT INTO reports(id,title,body,as_of) VALUES('R1','장전 시장 보고서','본문',now())");
      await recordEvent({kind: 'data.backfill.progress', title: '국내 일봉 40%', market: 'KR', dedupe: 'backfill:KR:40', data: {pct: 40}});
      await recordEvent({kind: 'data.backfill.progress', title: '국내 일봉 40%', market: 'KR', dedupe: 'backfill:KR:40', data: {pct: 40}});
      await assert.rejects(recordEvent({kind: 'Bad Kind', title: 'x'}));

      assert.deepEqual(await kinds(), [
        'order.sent', 'order.partial', 'order.filled', 'proposal.created', 'control.halted', 'control.unhalted', 'control.resumed',
        'mandate.changed', 'signal.created', 'strategy.paused', 'report.published', 'data.backfill.progress',
      ]);
      assert.equal((await listEvents({minSeverity: 'critical'}))[0].kind, 'control.halted');
      const newest = (await listEvents({limit: 1}))[0];
      assert.equal((await listEvents({after: newest.id})).length, 0);
      assert.equal((await listEvents({before: newest.id, limit: 2})).length, 2);

      // A broken event never blocks the change it describes.
      await c.query('ALTER TABLE app_events ADD CONSTRAINT no_more CHECK (false) NOT VALID');
      await c.query("UPDATE orders SET status='cancelled' WHERE id='O1'");
      assert.equal((await c.query("SELECT status FROM orders WHERE id='O1'")).rows[0].status, 'cancelled');
      await c.query('ALTER TABLE app_events DROP CONSTRAINT no_more');

      // AX tools see the same data, with the order source spelled out.
      const {runTool, toolSpecs} = await import('../src/ax-registry.ts');
      await import('../src/ax-tools.ts');
      const ctx = {mode: 'paper' as const, owner: true, now: () => new Date('2026-12-03T01:00:00Z')};
      const orders = await runTool('orders_recent', {limit: 5}, ctx) as {source: string; orderClass: string}[];
      assert.deepEqual([orders[0].source, orders[0].orderClass], ['20일 돌파', '자율']);
      assert.deepEqual(await runTool('orders_recent', {limit: 500}, ctx), {error: 'limit 값이 범위를 벗어났습니다.'});
      assert.deepEqual(await runTool('orders_recent', {}, {...ctx, owner: false}), {error: '사용할 수 없는 도구입니다: orders_recent'});
      assert.equal((await runTool('proposals_pending', {}, ctx) as unknown[]).length, 1);
      assert.ok(toolSpecs({owner: true}).some((t) => t.name === 'controls_get' && t.parameters.type === 'object'));

      // A registered card: drafted on a chat message, then run by the card's button (paper: no password).
      const {draftActionCard, changeChatAction} = await import('../src/chat-actions.ts');
      const {rows: [thread]} = await c.query("INSERT INTO chat_threads(id,title) VALUES('t1','t') RETURNING id");
      const message = async () => (await c.query(
        "INSERT INTO chat_messages(thread_id,question,answer,sources,status) VALUES($1,'제안 확인','','[]','answered') RETURNING id::text", [thread.id])).rows[0].id as string;
      const first = await message();
      assert.equal(await draftActionCard({threadId: thread.id, messageId: first}, 'proposal_accept', {candidate_id: 'NONE'}),
        '확인할 제안이 없습니다. 이미 처리됐거나 주문 후보 id가 다릅니다.');
      assert.equal(await draftActionCard({threadId: thread.id, messageId: first}, 'proposal_accept', {candidate_id: 'PO1', extra: 1}), '알 수 없는 입력: extra');
      const card = await draftActionCard({threadId: thread.id, messageId: first}, 'proposal_accept', {candidate_id: 'PO1'});
      assert.ok(typeof card !== 'string');
      assert.equal(card.title, 'SK하이닉스 제안 확인');
      assert.equal(card.passwordRequired, undefined);
      const {mode} = await import('../src/config.ts');
      const runtime = {account: mode, gateway: null, now: ctx.now};
      const done = await changeChatAction(first, true, runtime);
      assert.equal(done.status, 200);
      assert.equal((done.body as {action: {status: string; result: string}}).action.result, '제안을 확인했습니다. 이번 정규장 주문 처리 때 지시 주문으로 전송합니다.');
      assert.equal((await c.query("SELECT status FROM order_proposals WHERE candidate_id='PO1'")).rows[0].status, 'accepted');
      assert.ok((await c.query("SELECT 1 FROM live_approvals WHERE candidate_id='PO1'")).rowCount);
      assert.equal((await listEvents({kinds: ['proposal.accepted']})).length, 1);
      // Pressing again does nothing; a second card for the same proposal is refused at draft.
      assert.equal((await changeChatAction(first, true, runtime)).status, 200);
      assert.equal(await draftActionCard({threadId: thread.id, messageId: await message()}, 'proposal_dismiss', {candidate_id: 'PO1'}),
        '거절할 제안이 없습니다. 이미 처리됐거나 주문 후보 id가 다릅니다.');
    } finally {
      await db.end();
    }
  } finally {
    await c.query('DROP SCHEMA ' + namespace + ' CASCADE');
    c.release();
    await pool.end();
  }
});
