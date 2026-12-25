import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { db, initDb } from '../../src/db.ts';
import { defaultScoring, getStrategy, saveStrategy } from '../../src/strategy-settings.ts';
import { planSession,previewStrategy,refreshUsPower } from '../../src/strategy.ts';
import { reconcile, tradeSession } from '../../src/execution.ts';
import { snapshot } from '../../src/snapshot.ts';

assert.equal(process.env.APP_MODE, 'paper');
assert.ok(process.env.TEST_EXTERNAL_DATABASE_URL);
assert.match(process.argv[2], /^test_us_power_[0-9a-f]{32}$/);
globalThis.fetch = async () => { throw Error('No external requests in this test'); };

const day = '2026-12-03';
const beforeOpen = new Date(day + 'T14:00:00Z');
const symbols = ['MISS', 'ZERO', 'OVER', 'FIRST', 'BATCH', 'PRICE', 'EXIT'];
const key = { model: 'synthetic', apiKey: 'synthetic' };
const state = async name => (await db.query('SELECT value FROM worker_state WHERE key=$1', [name])).rows[0]?.value;
const holding = { market: 'US', symbol: 'EXIT', quantity: 1, availableQuantity: 1, averagePrice: 90 };
const checked = [];
const broker = {
  async usBuyingPower(req) {
    checked.push([req.symbol, req.price]);
    if (req.symbol === 'MISS' || req.symbol === 'EXIT') throw Error('Synthetic inquiry unavailable');
    return {
      quantity: req.symbol === 'ZERO' ? 0 : 2,
      afterExchangeQuantity: 99, overseasQuantity: 99, amountUsd: 300,
      exchangeRate: 1400, checkedAt: new Date().toISOString(),
    };
  },
};

async function model(_url, init) {
  const progress = await state('planning-US');
  assert.equal(progress.day, day);
  assert.equal(progress.stage, 'model');
  assert.equal(progress.shortlist, 7);
  assert.deepEqual(progress.power, {total:7, checked:7, verified:5, buyable:4, checkedAt:beforeOpen.toISOString()});
  assert.equal(await state('plan-US-' + day), undefined, 'the model has not responded yet');
  const input = JSON.parse(JSON.parse(init.body).input);
  const rows = Object.fromEntries(input.inputs.map(x => [x.symbol, x]));
  assert.equal(input.buyingPower.cashUsd, 0);
  assert.equal(input.buyingPower.cashKrw, 420000);
  assert.equal(input.buyingPower.budgetUsd, 300);
  assert.equal(input.buyingPower.brokerQuantity, 'partial');
  assert.ok(input.inputs.every(x => x.estimatedCashShares === 0 && Number.isFinite(x.selection.score)));
  assert.equal(rows.FIRST.brokerBuyableShares, 2);
  assert.equal(rows.FIRST.afterExchangeShares, 99);
  assert.equal(rows.FIRST.buyingPowerCheckedAt, beforeOpen.toISOString());
  assert.equal(rows.ZERO.brokerBuyableShares, 0);
  assert.equal(rows.MISS.brokerBuyableShares, null);
  const buy = (symbol, quantity, limitPct = 0) => ({
    ref: rows[symbol].ref, side: 'buy', quantity, limitPct, reason: '합성 매수',
  });
  const picks = [
    buy('MISS', 1), buy('ZERO', 1), buy('OVER', 3),
    buy('FIRST', 2, -1),  // $198, leaving $102 for the entire account.
    buy('BATCH', 2),      // A second $200 cannot use the same money.
    buy('PRICE', 1, 3),   // $103 at the proposed limit, despite the $100 close.
    { ref: rows.EXIT.ref, side: 'sell', quantity: 1, limitPct: 0, reason: '합성 매도' },
  ];
  const text = JSON.stringify({ picks, feedbackUsed: '', holdReasons: { buy: '', sell: '' } });
  return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] });
}

try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  mock.timers.enable({ apis: ['Date'], now: beforeOpen });
  await db.query('UPDATE settings SET running=true,halted=false,live_enabled=false');
  await db.query(`INSERT INTO valuations(as_of,holdings,cash_krw,fx,account_details)
    VALUES ('2026-12-03T13:59Z',$1,420000,1400,'{"cash":{"USD":0,"KRW":420000},"exchangeRateUsdKrw":1400}')`,
    [JSON.stringify([holding])]);
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name)
    SELECT 'US',s,'NASD',s FROM unnest($1::text[]) s`, [symbols]);
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close,volume)
    SELECT 'US',symbol,date '2026-12-02'-i,100,1000 FROM instruments CROSS JOIN generate_series(0,20) i`);
  const current = await getStrategy('US');
  await saveStrategy('US', current.version, { ...current.settings, ranking: 'weighted', scoring: defaultScoring });

  const scan=await refreshUsPower(broker);
  assert.equal(scan.status,'partial');
  assert.equal(scan.buyable,4);
  const preview=await previewStrategy('US',(await getStrategy('US')).settings);
  assert.equal(preview.input.buyingPower.budgetUsd,300);
  assert.equal(preview.input.inputs.find(x=>x.symbol==='FIRST').brokerBuyableShares,2);
  assert.equal((await snapshot()).automation.usBuyingPower.reviewed,false);
  assert.equal(await state('planning-US'), undefined, 'desk scans and previews are not automatic progress');
  for(const table of ['orders','candidates','strategy_sessions','ai_calls'])
    assert.equal((await db.query('SELECT 1 FROM '+table)).rowCount,0);
  checked.length=0;
  const batches = [];
  const plan = await planSession(key, 'US', day, model, {
    async usBuyingPower(req) {
      const step = await state('planning-US');
      batches.push([step.stage, step.power.checked]);
      return broker.usBuyingPower(req);
    }
  });
  assert.equal(plan.picks, 2);
  assert.deepEqual(batches, symbols.map((_, i) => ['power', i < 5 ? 0 : 5]));
  const committed = await state('plan-US-' + day);
  assert.deepEqual([committed.proposedBuys, committed.proposedSells, committed.picks], [6, 1, 2]);
  assert.deepEqual(committed.power, (await state('planning-US')).power);
  assert.equal(committed.holdReasons, undefined);
  assert.equal(committed.powerReview.blocked, 5);
  for (const t of [committed.startedAt, committed.selectedAt, committed.modelStartedAt])
    assert.equal(t, beforeOpen.toISOString());
  assert.deepEqual(checked.sort(), symbols.map(s => [s, 100]).sort());
  const candidates = await db.query(`SELECT symbol,side,quantity,price::float8 FROM candidates
    WHERE origin='strategy' AND source='preopen' ORDER BY symbol`);
  assert.deepEqual(candidates.rows, [
    { symbol: 'EXIT', side: 'sell', quantity: 1, price: 100 },
    { symbol: 'FIRST', side: 'buy', quantity: 2, price: 99 },
  ]);
  assert.equal((await db.query('SELECT 1 FROM orders')).rowCount, 0);
  const desk = (await snapshot()).automation.usBuyingPower;
  const progress = async () => (await snapshot()).automation.markets.find(x=>x.market==='US').progress;
  const staged = await progress();
  assert.equal(staged.headline, '개장 대기');
  assert.deepEqual(staged.steps.map(x=>x.key), ['selection','power','model','order','fill']);
  assert.match(staged.steps[2].detail, /매수 6건 · 매도 1건/);
  assert.match(staged.notes.join(' '), /서버 매수 제외 5건/);
  assert.equal(desk.blocked, 5);
  assert.equal(desk.selectedBuys, 1);
  assert.equal(desk.selectedSells, 1);
  const manual = await refreshUsPower({async usBuyingPower() {throw Error('Manual scan unavailable');}});
  assert.equal(manual.verified, 0);
  assert.deepEqual(await progress(),staged);
  assert.deepEqual((await state('plan-US-' + day)).power, committed.power);
  assert.deepEqual((await state('planning-US')).power, committed.power);

  mock.timers.setTime(Date.parse(day + 'T14:31:00Z'));
  const rechecks = [], sent = [];
  let available = 1;
  const gateway = {
    async buyableQuantity(req) { rechecks.push([req.symbol, req.price]); return available; },
    async balances() { return { mode: 'paper', holdings: [holding] }; },
    async quote(market, symbol) {
      return { market, symbol, currency: 'USD', kind: 'snapshot', price: 100, receivedAt: new Date().toISOString(), sourceTime: null };
    },
    async order(req) {
      sent.push(req.symbol);
      return { brokerOrderId: String(sent.length), branch: '01', brokerTime: null };
    },
    async executions() {
      return [{ market: 'US', tradingDate: day, symbol: 'FIRST', side: 'buy', brokerOrderId: '2', branch: '01',
        orderedQuantity: 2, limitPrice: 99, filledQuantity: 2, filledAmount: 198, averageFillPrice: 99, remainingQuantity: 0, status: 'filled' }];
    },
  };
  const run = () => tradeSession(gateway, 'paper', 'US', day);
  const purchase = async () => (await db.query("SELECT status,filled FROM orders WHERE side='buy'")).rows;
  assert.equal((await run()).power, 1);
  assert.deepEqual(sent, ['EXIT']);
  assert.match((await progress()).notes.join(' '), /FIRST 매수 · 매수 가능 수량 부족/);
  assert.deepEqual(await purchase(), []);
  available = 2;
  await run();
  await run();
  assert.deepEqual(rechecks, [['FIRST', 99], ['FIRST', 99]]);
  assert.deepEqual(sent, ['EXIT', 'FIRST']);
  assert.deepEqual(await purchase(), [{ status: 'open', filled: 0 }]);
  await reconcile(gateway, 'US', day);
  await reconcile(gateway, 'US', day);
  assert.deepEqual(await purchase(), [{ status: 'filled', filled: 2 }]);
  assert.match((await progress()).steps.at(-1).detail,/매수 2주 · 매도 0주/);
  assert.match((await progress()).notes.join(' '),/FIRST 매수 · 2\/2주 체결/);
} finally {
  mock.timers.reset();
  await db.end();
}
