import assert from 'node:assert/strict';
import { db, initDb, transaction } from '../../src/db.ts';
import { createStrategy, listStrategies, readStrategy, runBacktest, updateStrategy } from '../../src/strategy-lab.ts';
import { generateSignals, listSignals } from '../../src/signals.ts';
import { adoptStrategy, expireIntents, listAllocations, listIntents, unadoptStrategy } from '../../src/adoption.ts';
import { axTool } from '../../src/ax-registry.ts';

assert.match(process.argv[2], /^test_adopt_[0-9a-f]{32}$/);
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  // Same synthetic market as the signals test: Samsung's last close crosses above its 20-day average,
  // and the SK하이닉스 position bought at 200,000 closes at 170,000 (past a 10% stop).
  const days = [];
  for (let d = new Date(Date.now() - 86400000); days.length < 100; d = new Date(d.valueOf() - 86400000))
    if (d.getUTCDay() % 6) days.unshift(d.toISOString().slice(0, 10));
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES ('KR','005930','KOSPI','삼성전자'),('KR','000660','KOSPI','SK하이닉스')`);
  for (const [i, day] of days.entries()) {
    await db.query('INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES($1,$2,$3,$4,$4,$4,$4,1000)', ['KR', '005930', day, i === 99 ? 52000 : 50000]);
    await db.query('INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES($1,$2,$3,$4,$4,$4,$4,1000)', ['KR', '000660', day, i < 90 ? 200000 : 170000]);
  }
  await db.query(`INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,account_details) VALUES(now(),0,10000000,1,$1,$2)`,
    [JSON.stringify([{ market: 'KR', symbol: '000660', quantity: 7, averagePrice: 200000 }]), JSON.stringify({ cash: { KRW: 10000000 } })]);
  const rules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'close' }, op: 'crossAbove', right: { ind: 'sma', period: 20 } }] },
    exit: {}, stopLossPct: 10, positionPct: 50 };
  const s = await transaction((c) => createStrategy(c, { name: '20일선 돌파', market: 'KR', rules }));
  const other = await transaction((c) => createStrategy(c, { name: '다른 전략', market: 'KR', rules }));
  for (const x of [s, other]) await transaction((c) => runBacktest(c, { strategyId: x.id, symbol: '005930', years: 0 }));
  // The flat synthetic series grades F; pretend B so adoption is allowed, then check the grade rule separately.
  await db.query(`UPDATE backtest_runs SET grade='B'`);
  const adopt = (id, input) => transaction((c) => adoptStrategy(c, id, input));

  await assert.rejects(adopt(s.id, { mode: 'auto', budgetPct: 30, maxPositions: 5 }), (e) => e.status === 409 && /시그널로 켜세요/.test(e.message));
  await transaction((c) => updateStrategy(c, s.id, { status: 'signal', signalSymbols: ['005930', '000660'] }));
  await transaction((c) => updateStrategy(c, other.id, { status: 'signal', signalSymbols: ['005930'] }));
  await assert.rejects(adopt(s.id, { mode: 'later', budgetPct: 30, maxPositions: 5 }), /자동 또는 알림/);
  await assert.rejects(adopt(s.id, { mode: 'auto', budgetPct: 120, maxPositions: 5 }), /100% 이하/);
  await assert.rejects(adopt(s.id, { mode: 'auto', budgetPct: 30, maxPositions: 0 }), /1~30개/);
  const a = await adopt(s.id, { mode: 'auto', budgetPct: 30, maxPositions: 5 });
  assert.deepEqual({ mode: a.mode, budgetPct: a.budgetPct, maxPositions: a.maxPositions }, { mode: 'auto', budgetPct: 30, maxPositions: 5 });
  // Budgets of one market add up to at most 100%.
  await assert.rejects(adopt(other.id, { mode: 'alert', budgetPct: 80, maxPositions: 3 }), (e) => e.status === 409 && /30% 사용 중/.test(e.message));
  await adopt(other.id, { mode: 'alert', budgetPct: 70, maxPositions: 3 });
  assert.deepEqual((await listAllocations(db)).used, { KR: 100, US: 0 });
  // Changing an adoption keeps one row and records a change event.
  await adopt(other.id, { mode: 'alert', budgetPct: 20, maxPositions: 3 });
  const kinds = (await db.query(`SELECT kind FROM app_events WHERE kind LIKE 'strategy.adopt%' ORDER BY id`)).rows.map((r) => r.kind);
  assert.deepEqual(kinds, ['strategy.adopted', 'strategy.adopted', 'strategy.adoption_changed']);

  // After the close: every new signal of an adopted strategy also writes an intent with the condition checklist.
  // A failed intent write undoes its signal too (the worker passes the pool), so the next pass makes both.
  await db.query(`CREATE FUNCTION fail_intent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'intent down'; END $$`);
  await db.query('CREATE TRIGGER fail_intent BEFORE INSERT ON strategy_intents FOR EACH ROW EXECUTE FUNCTION fail_intent()');
  await assert.rejects(generateSignals(db, 'KR'), /intent down/);
  await assert.rejects(transaction((c) => generateSignals(c, 'KR')), /intent down/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM signals s JOIN strategy_allocations a ON a.strategy_id=s.strategy_id')).rows[0].n, 0);
  await db.query('DROP TRIGGER fail_intent ON strategy_intents');
  await db.query(`DELETE FROM signals`);
  assert.equal(await transaction((c) => generateSignals(c, 'KR')), 3);
  const intents = await listIntents(db, { market: 'KR' });
  assert.equal(intents.length, 3);
  const mine = intents.filter((i) => i.strategyId === s.id);
  const buy = mine.find((i) => i.side === 'buy'), sell = mine.find((i) => i.side === 'sell');
  assert.equal(buy.mode, 'auto'); assert.equal(buy.weightPct, 15, 'budget 30% × 50% per entry'); assert.equal(buy.status, 'new');
  assert.deepEqual(buy.checks.map((x) => [x.label, x.pass]), [['종가 위로 돌파 20일 이동평균', true]]);
  assert.equal(buy.checks[0].value, 52000);
  assert.equal(sell.weightPct, null); assert.match(sell.reason, /손절 10%/); assert.equal(sell.checks[0].target, 180000);
  assert.equal(intents.find((i) => i.strategyId === other.id).mode, 'alert');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM signals WHERE checks <> '[]'`)).rows[0].n, 3, 'signals keep the checklist too');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM app_events WHERE kind='intent.created'`)).rows[0].n, 3);
  const shown = (await listSignals(db, { market: 'KR', tab: 'today' })).items.find((x) => x.strategyId === s.id && x.side === 'buy');
  assert.equal(shown.intentMode, 'auto'); assert.equal(shown.intentStatus, 'new'); assert.equal(shown.checks[0].pass, true);
  assert.equal(await transaction((c) => generateSignals(c, 'KR')), 0, 'no second signal or intent for the same bar');
  assert.equal((await listIntents(db)).length, 3);

  // Library and detail show the adoption and say what happens next.
  const card = (await listStrategies(db)).find((x) => x.id === s.id);
  assert.equal(card.allocation.mode, 'auto'); assert.match(card.next.text, /자동매매에 채택됨/);
  assert.equal((await readStrategy(db, s.id)).allocation.budgetPct, 30);
  const tool = await axTool('strategy_intents').run({ market: 'KR' }, { owner: true });
  assert.equal(tool.intents.length, 3); assert.equal(tool.allocations.items.length, 2);

  // A low latest grade blocks (re)adoption; it cannot be confirmed away.
  await db.query(`UPDATE backtest_runs SET grade='E' WHERE strategy_id=$1`, [other.id]);
  await assert.rejects(adopt(other.id, { mode: 'auto', budgetPct: 20, maxPositions: 3 }), /D 이하 전략은 채택할 수 없습니다/);

  // Un-adopting cancels what the router has not picked up; expiry handles the rest.
  const out = await transaction((c) => unadoptStrategy(c, s.id));
  assert.deepEqual(out, { removed: true, cancelled: 2 });
  assert.deepEqual((await listIntents(db, { strategyId: s.id })).map((i) => i.status), ['cancelled', 'cancelled']);
  assert.equal(await expireIntents(db, new Date(Date.now() + 10 * 86400000)), 1);
  assert.deepEqual(await transaction((c) => unadoptStrategy(c, s.id)), { removed: false, cancelled: 0 });
} finally {
  await db.end();
}
