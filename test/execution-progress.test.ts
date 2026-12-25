import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { ExecutionGateway, PreflightItem } from '../src/execution.ts';

const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('장전 자율 주문의 KIS 수량·보류·접수·체결만 거래일별로 관측한다', {skip: !connection}, async () => {
  const name = 'test_preflight_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({connectionString:connection});
  try {
    await pool.query('CREATE SCHEMA ' + name);
    const url = new URL(connection!);
    url.searchParams.set('options', '-c search_path=' + name);
    process.env.DATABASE_URL = url.href;
    const { db, initDb } = await import('../src/db.ts');
    try {
      await initDb();
      const { tradeSession, reconcile } = await import('../src/execution.ts');
      const { readAutomationStatus } = await import('../src/automation-status.ts');
      const day = '2026-12-28';
      let krTime = Date.parse(day + 'T00:30:00Z');
      const kr = () => new Date(krTime);
      const us = () => new Date(day + 'T15:00:00Z');
      async function desk() {
        const c = await db.connect();
        try {
          const state = (await c.query('SELECT key,value,updated_at AS "updatedAt" FROM worker_state')).rows;
          const status = await readAutomationStatus(c,{mode:'paper',running:true,liveEnabled:false},state,kr());
          return status.markets.find(m=>m.market==='KR')!;
        } finally { c.release(); }
      }
      let changes = 0, buyable = 0;
      const sent:string[] = [];
      const changed = () => { changes++; };
      const gateway:ExecutionGateway = {
        buyableQuantity: async ({symbol}) => {
          if (symbol === 'FAIL') throw Error('private broker message');
          if (symbol === 'ZERO') return buyable;
          return symbol === 'NONE' ? null : 10;
        },
        balances: async () => ({
          mode:'paper',receivedAt:kr().toISOString(),cash:{KRW:null,USD:null},exchangeRateUsdKrw:null,totalNavKrw:null,
          holdings:[{market:'KR',symbol:'SELL',exchange:'KRX',name:'SELL',currency:'KRW',quantity:1,availableQuantity:0,
            averagePrice:100,price:100,marketValue:100}],
        }),
        quote: async (market, symbol) => ({market, symbol, currency:market === 'KR' ? 'KRW' : 'USD',
          kind:'snapshot', price:100, receivedAt:(market === 'KR' ? kr() : us()).toISOString(), sourceTime:null}),
        order: async ({symbol}) => {
          sent.push(symbol);
          krTime += 2000;
          return {brokerOrderId:'123456789',branch:null,brokerTime:null};
        },
        executions: async () => [{market:'KR',tradingDate:day,symbol:'ZERO',brokerOrderId:'123456789',branch:null,
          side:'buy',orderedQuantity:2,filledQuantity:1,filledAmount:100,averageFillPrice:100,remainingQuantity:1,status:'partial'}],
      };
      const read = async (market = 'KR') => (await db.query(
        'SELECT value FROM worker_state WHERE key=$1',['preflight-' + market])).rows[0].value as
        {day:string;items:Record<string,PreflightItem>};
      await db.query('UPDATE settings SET running=true');
      await db.query(`INSERT INTO worker_state(key,value) VALUES('preflight-KR','{"day":"2026-12-24","items":{"old":{}}}')`);
      const add = (symbol:string, side = 'buy', origin = 'strategy', market = 'KR') => db.query(
        `INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,origin,source,ai_gate)
          VALUES($1,$2,$1,$1,$3,$4,$5,2,100,'test',$6,'preopen',CASE WHEN $1='GATE' THEN 'stopped' END)`,
        [symbol,market,market === 'US' ? 'NASD' : 'KRX',day,side,origin]);
      for (const symbol of ['ZERO','NONE','GATE','MANUAL']) await add(symbol);
      await add('SELL','sell');
      await add('CHAT','buy','owner_chat');
      await db.query("INSERT INTO live_approvals(candidate_id,expires_at) VALUES ('MANUAL','2026-12-28T06:00:00Z')");
      // An owner-approved candidate uses its own path through the worker. Keep it from submitting.
      await db.query("UPDATE candidates SET ai_gate='stopped' WHERE id='MANUAL'");
      const run = () => tradeSession(gateway,'paper','KR',day,kr,changed);
      await run();
      const first = await read();
      assert.equal(first.day,day);
      assert.deepEqual(Object.keys(first.items).sort(),['GATE','NONE','SELL','ZERO']);
      assert.equal(first.items.GATE.status,'aigate');
      assert.equal(first.items.GATE.power,undefined);
      assert.equal(first.items.NONE.power,'unknown');
      assert.equal(first.items.ZERO.power,'insufficient');
      assert.equal(first.items.ZERO.at,kr().toISOString());
      assert.equal(first.items.SELL.side,'sell');
      assert.equal(first.items.SELL.power,'insufficient');
      const holds = (await desk()).progress;
      assert.match(holds.notes.join(' '), /NONE 매수 · 매수 가능 수량 미확인/);
      assert.match(holds.notes.join(' '), /SELL 매도 · 매도 가능 수량 부족/);
      assert.match(holds.notes.join(' '), /ZERO 매수 · 매수 가능 수량 부족/);
      assert.doesNotMatch(JSON.stringify(holds), /MANUAL|CHAT/);
      assert.deepEqual(sent,[]);
      const before = changes;
      assert.ok(before > 0);
      await run();
      assert.equal(changes,before);
      assert.deepEqual(await read(),first);
      buyable = 2;
      await db.query(`INSERT INTO orders(id,market,symbol,exchange,side,quantity,price,status,trading_date)
        VALUES('earlier','US','OLD','NASD','buy',1,100,'uncertain','2026-12-24')`);
      await run();
      const blocked = (await read()).items.ZERO;
      assert.equal(blocked.status,'blocked');
      assert.equal(blocked.detail,'앞선 주문의 전송 결과 확인 대기');
      assert.equal(blocked.power,'sufficient');
      assert.match((await desk()).progress.notes.join(' '), /앞선 주문의 전송 결과 확인 대기/);
      assert.deepEqual(sent,[]);
      await db.query("UPDATE orders SET status='rejected' WHERE id='earlier'");
      const checkedAt = kr().toISOString();
      // A broken dashboard notification must neither prevent nor repeat the order.
      const beforeSend = changes;
      await tradeSession(gateway,'paper','KR',day,kr,() => {
        changed();
        if (changes === beforeSend + 1) throw Error('display unavailable');
      });
      assert.deepEqual(sent,['ZERO']);
      const accepted = await read();
      assert.equal(accepted.items.ZERO.power,'sufficient');
      assert.equal(accepted.items.ZERO.checkedAt,checkedAt);
      assert.equal(accepted.items.ZERO.at,kr().toISOString());
      assert.equal(accepted.items.ZERO.status,'submitted');
      assert.equal(accepted.items.ZERO.detail,undefined);
      assert.doesNotMatch(JSON.stringify(accepted),/123456789/);
      assert.ok(changes > before);
      const beforeFill = await desk();
      assert.equal(beforeFill.accepted,1);
      assert.equal(beforeFill.buyShares,0);
      assert.equal(beforeFill.progress.steps.at(-1)?.status,'체결 대기');
      const receipts = changes;
      await reconcile(gateway,'KR',day,changed);
      await reconcile(gateway,'KR',day,changed);
      assert.equal(changes,receipts+1);
      await db.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,status,filled,broker_id,trading_date,owner_approved_at)
        VALUES ('chat','CHAT','KR','CHAT','KRX','buy',2,100,'filled',2,'222222222',$1,now()),
          ('manual','MANUAL','KR','MANUAL','KRX','buy',2,100,'filled',2,'333333333',$1,now())`,[day]);
      const after = await desk();
      assert.equal(after.accepted,1);
      assert.equal(after.buyShares,1);
      assert.equal(after.progress.steps.at(-1)?.status,'부분 체결');
      assert.match(after.progress.steps.at(-1)!.detail,/미체결 1주/);
      assert.doesNotMatch(JSON.stringify(after.progress),/MANUAL|CHAT|123456789|222222222|333333333/);
      await add('FAIL','buy','strategy','US');
      await assert.rejects(tradeSession(gateway,'paper','US',day,us,changed),/private broker message/);
      const failure = await read('US');
      assert.equal(failure.items.FAIL.status,'error');
      assert.equal(failure.items.FAIL.power,'unknown');
      assert.equal(failure.items.FAIL.checkedAt,undefined);
      assert.doesNotMatch(JSON.stringify(failure),/private/);
      assert.deepEqual(await read(),accepted);
    } finally {
      await db.end();
    }
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + name + ' CASCADE');
    await pool.end();
  }
});
