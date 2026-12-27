import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';

// 실전 지시 주문: the owner's password goes in the AX card once, and the order is sent right away
// (no second approval on the 시장·후보 page). 자율 주문 일시중지 does not stop it; 비상 정지 does.
const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('실전 AX 주문은 카드 안 비밀번호 한 번으로 바로 제출된다', {skip: !connection}, async () => {
  const namespace = 'test_live_ax_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({connectionString: connection});
  const c = await pool.connect();
  const dir = await mkdtemp(join(tmpdir(), 'live-ax-'));
  await writeFile(join(dir, 'owner'), 'correct horse');
  process.env.APP_MODE = 'live';
  process.env.OWNER_PASSWORD_FILE = join(dir, 'owner');
  process.env.DATA_DIR = dir;
  try {
    await c.query('CREATE SCHEMA ' + namespace);
    await c.query('SET search_path TO ' + namespace);
    const url = new URL(connection!);
    url.searchParams.set('options', '-c search_path=' + namespace);
    process.env.DATABASE_URL = url.href;
    const {db, initDb} = await import('../src/db.ts');
    try {
      await initDb();
      const {changeChatAction, getChatActions} = await import('../src/chat-actions.ts');
      const now = () => new Date('2026-12-03T01:00:00Z');
      const sent: string[] = [];
      const gateway = {
        buyableQuantity: async () => 1000,
        quote: async (market: 'KR', symbol: string) => ({market, symbol, currency: 'KRW', kind: 'snapshot', price: 50000, receivedAt: now().toISOString(), sourceTime: null}),
        order: async (o: {symbol: string}) => { sent.push(o.symbol); return {brokerOrderId: String(2000 + sent.length), branch: '01', brokerTime: null}; },
        executions: async () => [],
      } as unknown as import('../src/execution.ts').ExecutionGateway;
      const runtime = {account: 'live' as const, gateway, now};
      await c.query("INSERT INTO chat_threads(id,title) VALUES('t','실전') ON CONFLICT DO NOTHING");
      const card = async (symbol: string) => {
        const {rows: [m]} = await c.query("INSERT INTO chat_messages(thread_id,question,answer,sources,status) VALUES('t',$1,'','[]','answered') RETURNING id::text", [symbol + ' 1주 매수']);
        await c.query(`INSERT INTO chat_actions(message_id,account_mode,title,description,confirm_label,payload,expires_at)
          VALUES($1,'live','매수','실전','승인 · 매수',$2,now()+interval '1 hour')`,
          [m.id, JSON.stringify({kind: 'order', market: 'KR', name: symbol, symbol, exchange: 'KRX', side: 'buy', quantity: 1, price: 50000, day: '2026-12-03'})]);
        return m.id as string;
      };
      // Live trading is on; 자율 주문 is paused, which must not stop the owner's own order.
      await c.query('UPDATE settings SET live_enabled=true,running=false');

      const first = await card('005930');
      assert.equal((await getChatActions([first])).get(first)?.passwordRequired, true);
      assert.equal((await changeChatAction(first, true, runtime)).status, 403);
      assert.equal((await changeChatAction(first, true, runtime, undefined, 'wrong')).status, 403);
      const ok = await changeChatAction(first, true, runtime, undefined, 'correct horse');
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.deepEqual(sent, ['005930']);
      const {rows: [order]} = await c.query("SELECT status,owner_approved_at IS NOT NULL AS owner FROM orders WHERE candidate_id=$1", ['AXO-' + first]);
      assert.deepEqual(order, {status: 'open', owner: true});

      // 비상 정지 stops it.
      await c.query('UPDATE settings SET halted=true');
      const second = await card('000660');
      const halted = await changeChatAction(second, true, runtime, undefined, 'correct horse');
      assert.equal((halted.body as {action: {status: string}}).action.status, 'failed');
      assert.deepEqual(sent, ['005930']);

      // Rejecting a card needs no password.
      await c.query('UPDATE settings SET halted=false');
      const third = await card('035420');
      assert.equal((await changeChatAction(third, false, runtime)).status, 200);

      // A registered money-moving card (제안 확인) asks for the password inside the card too.
      const {draftActionCard} = await import('../src/chat-actions.ts');
      await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin,source)
        VALUES('P1','KR','005380','현대차','KRX','2026-12-03','buy',40,50000,'t','[]','strategy','preopen')`);
      await c.query("INSERT INTO order_proposals(candidate_id,code,reason) VALUES('P1','order','1건 한도 초과')");
      const {rows: [m]} = await c.query("INSERT INTO chat_messages(thread_id,question,answer,sources,status) VALUES('t','제안 확인','','[]','answered') RETURNING id::text");
      const proposalCard = await draftActionCard({threadId: 't', messageId: m.id}, 'proposal_accept', {candidate_id: 'P1'});
      assert.ok(typeof proposalCard !== 'string' && proposalCard.passwordRequired);
      assert.equal((await changeChatAction(m.id, true, runtime)).status, 403);
      assert.equal((await c.query("SELECT status FROM order_proposals WHERE candidate_id='P1'")).rows[0].status, 'pending');
      assert.equal((await changeChatAction(m.id, true, runtime, undefined, 'correct horse')).status, 200);
      assert.equal((await c.query("SELECT status FROM order_proposals WHERE candidate_id='P1'")).rows[0].status, 'accepted');

      // A live batch approved before the in-card password existed (no password record) is never sent, even after a restart.
      const {workChatOrders} = await import('../src/chat-actions.ts');
      const {rows: [legacy]} = await c.query("INSERT INTO chat_messages(thread_id,question,answer,sources,status) VALUES('t','묶음','','[]','answered') RETURNING id::text");
      await c.query(`INSERT INTO chat_actions(message_id,account_mode,title,description,confirm_label,payload,expires_at,status)
        VALUES($1,'live','묶음','실전','승인',$2,now()+interval '1 hour','processing')`, [legacy.id, JSON.stringify({kind: 'batch'})]);
      await c.query(`INSERT INTO chat_action_items(message_id,seq,title,description,payload,state) VALUES($1,1,'매수','실전',$2,'approved')`,
        [legacy.id, JSON.stringify({kind: 'order', market: 'KR', name: 'NAVER', symbol: '035420', exchange: 'KRX', side: 'buy', quantity: 1, price: 50000, day: '2026-12-03'})]);
      const before = sent.length;
      await workChatOrders(runtime);
      assert.equal(sent.length, before);
      const item = (await c.query('SELECT state,result FROM chat_action_items WHERE message_id=$1', [legacy.id])).rows[0];
      assert.equal(item.state, 'failed');
      assert.match(item.result, /비밀번호를 확인한 경우에만/);

      // An owner card issued before the halt must not become executable again on release.
      const previous=await card('005380');
      const {runAction}=await import('../src/service.ts');
      const act=(body:Record<string,unknown>)=>runAction('/api/control',body,()=>{});
      assert.equal((await act({action:'halt'})).status,200);
      const expectedVersion=(await c.query('SELECT settings_version::text FROM settings')).rows[0].settings_version;
      assert.equal((await act({action:'unhalt',expectedVersion})).status,403);
      assert.equal((await act({action:'unhalt',expectedVersion,password:'correct horse'})).status,200);
      const stale=await changeChatAction(previous,true,runtime,undefined,'correct horse');
      assert.equal((stale.body as {action:{status:string}}).action.status,'failed');
      assert.equal(sent.length,before);
      const fresh=await card('035420');
      assert.equal((await changeChatAction(fresh,true,runtime,undefined,'correct horse')).status,200);
      assert.deepEqual(sent,['005930','035420']);
    } finally {
      await db.end();
    }
  } finally {
    await c.query('DROP SCHEMA ' + namespace + ' CASCADE');
    c.release();
    await pool.end();
  }
});
