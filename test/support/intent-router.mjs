import assert from 'node:assert/strict';
import { db, initDb, transaction } from '../../src/db.ts';
import { createStrategy, runBacktest, updateStrategy } from '../../src/strategy-lab.ts';
import { generateSignals } from '../../src/signals.ts';
import { adoptStrategy, listIntents } from '../../src/adoption.ts';
import { routeDay, routeIntents, strategyBook } from '../../src/intent-router.ts';

assert.match(process.argv[2], /^test_route_[0-9a-f]{32}$/);
try {
  await initDb();
  // The adoption test's synthetic market: 005930 crosses above its 20-day average (buy), 000660 sits past a 10% stop (sell).
  const days = [];
  for (let d = new Date(Date.now() - 86400000); days.length < 100; d = new Date(d.valueOf() - 86400000))
    if (d.getUTCDay() % 6) days.unshift(d.toISOString().slice(0, 10));
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES ('KR','005930','KOSPI','삼성전자'),('KR','000660','KOSPI','SK하이닉스'),('KR','035420','KOSPI','NAVER')`);
  for (const [i, day] of days.entries()) {
    await db.query('INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES($1,$2,$3,$4,$4,$4,$4,1000)', ['KR', '005930', day, i === 99 ? 52000 : 50000]);
    await db.query('INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES($1,$2,$3,$4,$4,$4,$4,1000)', ['KR', '000660', day, i < 90 ? 200000 : 170000]);
  }
  // NAV 10,000,000원. The account holds 7 SK하이닉스 the owner bought; no strategy bought them.
  const valuation = (holdings) => db.query(`INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,account_details) VALUES(now(),10000000,10000000,1,$1,$2)`,
    [JSON.stringify(holdings), JSON.stringify({ cash: { KRW: 10000000 } })]);
  await valuation([{ market: 'KR', symbol: '000660', quantity: 7, averagePrice: 200000, valueKrw: 1190000 }]);
  const rules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'close' }, op: 'crossAbove', right: { ind: 'sma', period: 20 } }] },
    exit: {}, stopLossPct: 10, positionPct: 50 };
  const auto = await transaction((c) => createStrategy(c, { name: '자동 돌파', market: 'KR', rules }));
  const alert = await transaction((c) => createStrategy(c, { name: '알림 돌파', market: 'KR', rules }));
  for (const x of [auto, alert]) await transaction((c) => runBacktest(c, { strategyId: x.id, symbol: '005930', years: 0 }));
  await db.query(`UPDATE backtest_runs SET grade='B'`);
  await transaction((c) => updateStrategy(c, auto.id, { status: 'signal', signalSymbols: ['005930', '000660'] }));
  await transaction((c) => updateStrategy(c, alert.id, { status: 'signal', signalSymbols: ['005930'] }));
  await transaction((c) => adoptStrategy(c, auto.id, { mode: 'auto', budgetPct: 30, maxPositions: 2 }));
  await transaction((c) => adoptStrategy(c, alert.id, { mode: 'alert', budgetPct: 20, maxPositions: 3 }));
  assert.equal(await transaction((c) => generateSignals(c, 'KR')), 3);
  const [first] = await listIntents(db);
  const day = first.tradingDate;

  // Outside its trading day nothing is routed.
  assert.equal(await routeIntents('KR', new Date('2026-12-05T03:00:00Z')), null, 'Saturday');
  const out = await routeDay('KR', day);
  assert.deepEqual(out, { routed: 1, proposed: 1, held: 1 });
  const by = async (strategyId, side) => (await listIntents(db, { strategyId })).find((i) => i.side === side);
  const cand = async (id) => (await db.query(`SELECT c.*,c.price::float8 AS price,p.code,p.status AS pstatus FROM candidates c
    LEFT JOIN order_proposals p ON p.candidate_id=c.id WHERE c.id=$1`, [id])).rows[0];

  // 자동: an autonomous candidate (origin strategy, source adopted) sized by weight 15% of NAV, no proposal.
  const buy = await by(auto.id, 'buy');
  assert.equal(buy.status, 'routed'); assert.equal(buy.candidateId, 'INT-' + buy.id);
  const c1 = await cand(buy.candidateId);
  assert.deepEqual([c1.origin, c1.source, c1.strategy_id, c1.side, c1.code], ['strategy', 'adopted', auto.id, 'buy', null]);
  assert.equal(c1.quantity, Math.floor(1500000 / c1.price));
  assert.match(c1.reason, /채택 전략 자동 돌파 v1 · 매수 조건 충족 · 조건 1\/1 충족/);
  const sig = (await db.query('SELECT s.status,d.decision,d.candidate_id FROM signals s JOIN signal_decisions d ON d.signal_id=s.id WHERE s.id=$1', [buy.signalId])).rows[0];
  assert.deepEqual(sig, { status: 'adopted', decision: 'adopt', candidate_id: buy.candidateId }, 'leaves 판단 대기 and counts in the scorecard');

  // 알림: the same kind of candidate, held back as a proposal the owner confirms.
  const alertBuy = await by(alert.id, 'buy');
  assert.equal(alertBuy.status, 'proposed');
  const c2 = await cand(alertBuy.candidateId);
  assert.deepEqual([c2.code, c2.pstatus, c2.source], ['alert', 'pending', 'adopted']);
  assert.equal(c2.quantity, Math.floor(1000000 / c2.price), 'weight 20% × 50%');

  // A stop-loss sell on shares the strategy never bought is held: the owner's own 7 shares stay untouched.
  const sell = await by(auto.id, 'sell');
  assert.equal(sell.status, 'held'); assert.match(sell.note, /이 전략이 산 수량이 없어/);
  assert.equal((await db.query('SELECT status FROM signals WHERE id=$1', [sell.signalId])).rows[0].status, 'open', 'still open for a manual decision');
  const events = (await db.query(`SELECT kind,title FROM app_events WHERE kind IN ('intent.routed','intent.held','proposal.created') ORDER BY id`)).rows;
  assert.deepEqual(events.map((e) => e.kind).sort(), ['intent.held', 'intent.routed', 'proposal.created']);
  assert.match(events.find((e) => e.kind === 'proposal.created').title, /채택 전략 알림/);
  assert.deepEqual(await routeDay('KR', day), { routed: 0, proposed: 0, held: 0 }, 'routing twice does nothing');

  // The buy fills. The strategy now holds it and its budget use is the cost.
  await db.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,trading_date)
    VALUES('o1',$1,'KR','005930','KOSPI','buy',$2,$3,$2,$4,'filled',$5)`, [c1.id, c1.quantity, c1.price, c1.quantity * c1.price, day]);
  let book = await strategyBook(db, auto.id, day);
  assert.equal(book.symbols.get('005930').held, c1.quantity);
  assert.equal(Math.round(book.used), Math.round(c1.quantity * c1.price));
  assert.deepEqual(book.positions, ['005930']);
  await valuation([{ market: 'KR', symbol: '000660', quantity: 7, valueKrw: 1190000 }, { market: 'KR', symbol: '005930', quantity: c1.quantity, valueKrw: c1.quantity * c1.price }]);

  // Later intents, written as the producer would (one signal each).
  let bar = 0;
  const intent = async (strategyId, symbol, side, weightPct) => {
    bar++;
    const barDay = new Date(Date.parse(days[0]) - bar * 86400000).toISOString().slice(0, 10);
    const { rows: [s] } = await db.query(`INSERT INTO signals(strategy_id,version,market,symbol,name,side,bar_day,reference_price,quantity,limit_price,trading_date,reason,expires_at)
      SELECT $1,1,'KR',$2,name,$3,$4,50000,0,50000,$5,'테스트 신호',now()+interval '1 day' FROM instruments WHERE symbol=$2 RETURNING id,name`, [strategyId, symbol, side, barDay, day]);
    await db.query(`INSERT INTO strategy_intents(strategy_id,version,signal_id,mode,market,symbol,name,side,bar_day,trading_date,reference_price,weight_pct,reason,expires_at)
      VALUES($1,1,$2,'auto','KR',$3,$4,$5,$6,$7,50000,$8,'테스트 신호',now()+interval '1 day')`, [strategyId, s.id, symbol, s.name, side, barDay, day, weightPct]);
    return s.id;
  };
  // Budget 30% = 3,000,000원; about 1.5M is used. A 25% entry (2.5M) shrinks to what is left.
  await intent(auto.id, '000660', 'buy', 25);
  assert.deepEqual(await routeDay('KR', day), { routed: 1, proposed: 0, held: 0 });
  const shrunk = (await db.query(`SELECT quantity,reason FROM candidates WHERE strategy_id=$1 AND symbol='000660'`, [auto.id])).rows[0];
  const left = 3000000 - c1.quantity * c1.price;
  assert.equal(shrunk.quantity, Math.floor(left / 50000)); assert.match(shrunk.reason, /전략 예산에 맞춰 50주 → \d+주/);
  // Two positions now (one held, one queued): a third symbol hits 동시 보유 2 and becomes a 'budget' proposal at full size.
  await intent(auto.id, '035420', 'buy', 10);
  assert.deepEqual(await routeDay('KR', day), { routed: 0, proposed: 1, held: 0 });
  const third = (await db.query(`SELECT c.quantity,p.code,p.reason FROM candidates c JOIN order_proposals p ON p.candidate_id=c.id WHERE c.symbol='035420'`)).rows[0];
  assert.deepEqual([third.quantity, third.code], [20, "budget"]); assert.match(third.reason, /동시 보유 2종목 한도/);
  // A held symbol with no budget left: still a proposal, now for the budget.
  await intent(auto.id, '005930', 'buy', 10);
  assert.deepEqual(await routeDay('KR', day), { routed: 0, proposed: 1, held: 0 });
  assert.match((await listIntents(db, { strategyId: auto.id, limit: 1 }))[0].note, /전략 예산 30%를 다 썼습니다/);

  // The strategy sells what it bought, and only that; the alert strategy's buy of the same stock that day waits.
  await intent(auto.id, '005930', 'sell', null);
  await intent(alert.id, '005930', 'buy', 10);
  assert.deepEqual(await routeDay('KR', day), { routed: 1, proposed: 0, held: 1 });
  const exit = (await db.query(`SELECT quantity,origin FROM candidates WHERE strategy_id=$1 AND side='sell'`, [auto.id])).rows[0];
  assert.deepEqual(exit, { quantity: c1.quantity, origin: 'strategy' });
  assert.match((await listIntents(db, { strategyId: alert.id, limit: 1 }))[0].note, /사고팔기가 엇갈려/);
  // A second exit of the same holding is not routed while the first is still on its way.
  await intent(auto.id, '005930', 'sell', null);
  assert.deepEqual(await routeDay('KR', day), { routed: 0, proposed: 0, held: 1 });
  assert.match((await listIntents(db, { strategyId: auto.id, limit: 1 }))[0].note, /이미 다른 매도로 나가는 중/);
  // Cost follows the fills in order: buy 10 at 10,000, sell 10, buy 10 at 20,000 → 10 shares costing 200,000.
  for (const [n, side, price, at] of [[1, 'buy', 10000, '2020-01-01T01:00:00Z'], [2, 'sell', 12000, '2020-01-02T01:00:00Z'], [3, 'buy', 20000, '2020-01-03T01:00:00Z']]) {
    await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,source,strategy_id)
      VALUES($1,'KR','035420','NAVER','KOSPI','2020-01-01',$2,10,$3,'past','adopted',$4)`, ['PAST-' + n, side, price, alert.id]);
    await db.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,trading_date,created_at)
      VALUES($1,$1,'KR','035420','KOSPI',$2,10,$3,10,$4,'filled','2020-01-01',$5)`, ['PAST-' + n, side, price, 10 * price, at]);
  }
  book = await strategyBook(db, alert.id, day);
  assert.deepEqual({ held: book.symbols.get('035420').held, cost: book.symbols.get('035420').cost }, { held: 10, cost: 200000 });

  // A signal the owner already decided by hand is not routed again.
  const manual = await intent(auto.id, '000660', 'buy', 5);
  await db.query(`UPDATE signals SET status='rejected' WHERE id=$1`, [manual]);
  assert.deepEqual(await routeDay('KR', day), { routed: 0, proposed: 0, held: 1 });

  // Pre-open AI feedback never mixes in adopted strategies' orders.
  const { decisionOutcomes } = await import('../../src/feedback.ts');
  assert.equal((await decisionOutcomes(db, 'KR', '2099-01-01')).length, 0);
} finally {
  await db.end();
}
