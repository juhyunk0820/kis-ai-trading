import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('자율 주문은 위임 한도 안에서만 나가고, 넘으면 제안으로 남는다', {skip: !connection}, async () => {
  const namespace = 'test_mandate_' + randomUUID().replaceAll('-', '');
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
      const {tradeSession} = await import('../src/execution.ts');
      const {readMandate, saveMandate, validateMandate: parse} = await import('../src/mandate.ts');
      // Thursday 2026-12-03, 10:00 KST: the Korean regular session is open.
      const now = () => new Date('2026-12-03T01:00:00Z');
      const day = '2026-12-03';
      const sent: string[] = [];
      const gateway = {
        buyableQuantity: async () => 1000,
        quote: async (market: 'KR', symbol: string) => ({market, symbol, currency: 'KRW', kind: 'snapshot', price: 50000, receivedAt: now().toISOString(), sourceTime: null}),
        order: async (o: {symbol: string}) => { sent.push(o.symbol); return {brokerOrderId: String(1000 + sent.length), branch: '01', brokerTime: null}; },
        executions: async () => [],
        balances: async () => ({mode: 'paper', holdings: []}),
      } as unknown as import('../src/execution.ts').ExecutionGateway;
      const add = async (id: string, symbol: string, quantity: number, price: number, origin = 'strategy') =>
        c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin)
          VALUES($1,'KR',$2,$2,'KRX',$3,'buy',$4,$5,'test','[]',$6)`, [id, symbol, day, quantity, price, origin]);
      const proposal = async (id: string) => (await c.query('SELECT code,status FROM order_proposals WHERE candidate_id=$1', [id])).rows[0];
      const ordered = async (id: string) => (await c.query('SELECT owner_approved_at IS NOT NULL AS owner FROM orders WHERE candidate_id=$1', [id])).rows[0];

      await c.query("INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,note) VALUES('2026-12-02T07:00:00Z',10000000,10000000,1400,'[]','어제')");
      await c.query(`INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,note) VALUES('2026-12-03T00:30:00Z',10000000,5200000,1400,
        '[{"market":"KR","symbol":"HEAVY","valueKrw":4800000}]','오늘')`);
      await c.query('UPDATE settings SET running=true');
      const m = await readMandate();
      await saveMandate(m.version, parse({markets: ['KR'], orderMax: {KR: 1000000}, dailyBuyMax: {KR: 2000000}, maxWeightPct: 50, dailyLossPct: 5}));

      await add('A', '000001', 10, 50000);   // 500,000: inside every limit
      await add('B', '000002', 30, 50000);   // 1,500,000: over the per-order limit
      await add('C', '000003', 20, 50000);   // 1,000,000: today's total 1,500,000
      await add('D', '000004', 12, 50000);   // 600,000: 2,100,000 is over the daily 2,000,000
      await add('E', 'HEAVY', 5, 50000);     // 4.8M held + 0.25M = 50.5% of NAV, over 50%
      let holds = await tradeSession(gateway, 'paper', 'KR', day, now);
      assert.deepEqual(sent, ['000001', '000003']);
      assert.equal(holds.mandate, 3);
      assert.deepEqual(await proposal('B'), {code: 'order', status: 'pending'});
      assert.deepEqual(await proposal('D'), {code: 'daily', status: 'pending'});
      assert.deepEqual(await proposal('E'), {code: 'weight', status: 'pending'});

      // A pending proposal stays a proposal; the next pass does not send it on its own.
      await tradeSession(gateway, 'paper', 'KR', day, now);
      assert.equal(sent.length, 2);

      // The owner accepts B (as /api/proposals does): it becomes a directed order outside the mandate.
      await c.query("INSERT INTO live_approvals(candidate_id,expires_at) VALUES('B','2026-12-03T06:30:00Z')");
      await c.query("UPDATE order_proposals SET status='accepted',decided_at=now() WHERE candidate_id='B'");
      await c.query("UPDATE order_proposals SET status='dismissed',decided_at=now() WHERE candidate_id='D'");
      await tradeSession(gateway, 'paper', 'KR', day, now);
      assert.deepEqual(sent, ['000001', '000003', '000002']);
      assert.equal((await ordered('B')).owner, true);
      assert.equal((await ordered('D')), undefined);

      // 자율 주문 일시중지: autonomous orders wait, an adopted signal (directed) still goes out.
      await c.query('UPDATE settings SET running=false');
      await add('F', '000006', 1, 50000);
      await add('G', '000007', 1, 50000, 'signal');
      await tradeSession(gateway, 'paper', 'KR', day, now);
      assert.deepEqual(sent.slice(3), ['000007']);

      // 비상 정지 stops directed orders too.
      await c.query('UPDATE settings SET halted=true');
      await add('H', '000008', 1, 50000, 'signal');
      await tradeSession(gateway, 'paper', 'KR', day, now);
      assert.equal(sent.length, 4);
      await c.query('UPDATE settings SET halted=false,running=true');

      // Live account: without the live mandate an autonomous order needs a per-order approval; with it, none.
      await c.query('UPDATE settings SET live_enabled=true');
      await tradeSession(gateway, 'live', 'KR', day, now);
      assert.equal(sent.includes('000006'), false);
      await c.query('UPDATE settings SET autonomous_live=true');
      await tradeSession(gateway, 'live', 'KR', day, now);
      assert.ok(sent.includes('000006'));
      // An adopted signal is directed: in the live account it still waits for the owner's approval.
      assert.equal(sent.includes('000008'), false);

      // 하루 손실 한도: today's valuation 6% below yesterday stops autonomous buys as a proposal.
      await c.query("INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,note) VALUES('2026-12-03T00:50:00Z',9400000,9400000,1400,'[]','하락')");
      await add('I', '000009', 1, 50000);
      await tradeSession(gateway, 'live', 'KR', day, now);
      assert.deepEqual(await proposal('I'), {code: 'loss', status: 'pending'});
      assert.equal(sent.includes('000009'), false);

      // 비중은 평가에 아직 안 잡힌 매수까지 센다: 평가 뒤에 낸 지시 매수 4.95M + 이번 0.1M = 50.5%.
      await c.query("INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,note) VALUES('2026-12-03T00:58:00Z',10000000,10000000,1400,'[]','회복')");
      await c.query("INSERT INTO orders(id,market,symbol,exchange,side,quantity,price,status,trading_date,created_at,updated_at) VALUES('O-PEND','KR','PEND','KRX','buy',99,50000,'open',$1,'2026-12-03T00:59Z','2026-12-03T00:59Z')", [day]);
      await add('K', 'PEND', 2, 50000);
      await tradeSession(gateway, 'live', 'KR', day, now);
      assert.deepEqual(await proposal('K'), {code: 'weight', status: 'pending'});

      // 브로커 조회 중에 오너가 한도를 줄이면, 전송 직전에 지금 한도로 다시 검사해 제안으로 남긴다.
      let tighten = true;
      const racing = {...gateway, buyableQuantity: async () => {
        if (tighten) {
          tighten = false;
          const cur = await readMandate();
          await saveMandate(cur.version, parse({markets: ['KR'], orderMax: {KR: 10000}, dailyBuyMax: {KR: 2000000}, maxWeightPct: 50, dailyLossPct: 5}));
        }
        return 1000;
      }} as typeof gateway;
      await add('M', '000013', 1, 50000);
      await tradeSession(racing, 'live', 'KR', day, now);
      assert.deepEqual(await proposal('M'), {code: 'order', status: 'pending'});
      assert.equal(sent.includes('000013'), false);

      // 손실 한도가 있는데 최근 평가액이 없으면 확인할 수 없으니 자율 매수를 멈춘다.
      const loose = await readMandate();
      await saveMandate(loose.version, parse({markets: ['KR'], orderMax: {KR: 1000000}, dailyBuyMax: {KR: 2000000}, dailyLossPct: 5}));
      await c.query("INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,note) VALUES('2026-12-03T00:59:00Z',NULL,NULL,1400,'[]','평가 실패')");
      await add('N', '000014', 1, 50000);
      await tradeSession(gateway, 'live', 'KR', day, now);
      const held = (await c.query("SELECT code,reason FROM order_proposals WHERE candidate_id='N'")).rows[0];
      assert.equal(held.code, 'loss');
      assert.match(held.reason, /최근 계좌 평가가 없어/);
      assert.equal(sent.includes('000014'), false);

      // Live autonomous trading cannot keep running on an emptied mandate.
      const current = await readMandate();
      await assert.rejects(saveMandate(current.version, parse({markets: ['KR'], orderMax: {}, dailyBuyMax: {KR: 1}, dailyLossPct: 5})), /비울 수 없습니다/);
      await assert.rejects(saveMandate(current.version - 1, parse({markets: ['KR'], orderMax: {KR: 1}, dailyBuyMax: {KR: 1}, dailyLossPct: 5})), /다른 곳에서/);
    } finally {
      await db.end();
    }
  } finally {
    await c.query('DROP SCHEMA ' + namespace + ' CASCADE');
    c.release();
    await pool.end();
  }
});
