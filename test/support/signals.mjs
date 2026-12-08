import assert from 'node:assert/strict';
import { db, initDb, transaction } from '../../src/db.ts';
import { createStrategy, runBacktest, updateStrategy } from '../../src/strategy-lab.ts';
import { decideSignal, expireSignals, generateSignals, listSignals, scoreSignals } from '../../src/signals.ts';

assert.match(process.argv[2], /^test_signal_[0-9a-f]{32}$/);
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  // 100 weekdays ending yesterday: flat, then the last close jumps above the 20-day average (a fresh cross).
  const days = [];
  for (let d = new Date(Date.now() - 86400000); days.length < 100; d = new Date(d.valueOf() - 86400000))
    if (d.getUTCDay() % 6) days.unshift(d.toISOString().slice(0, 10));
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES ('KR','005930','KOSPI','삼성전자'),('KR','000660','KOSPI','SK하이닉스')`);
  for (const [i, day] of days.entries()) {
    await db.query('INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES($1,$2,$3,$4,$4,$4,$4,1000)', ['KR', '005930', day, i === 99 ? 52000 : 50000]);
    await db.query('INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES($1,$2,$3,$4,$4,$4,$4,1000)', ['KR', '000660', day, i < 90 ? 200000 : 170000]);
  }
  // Holding SK하이닉스 at 200,000: the 170,000 close is past a 10% stop.
  await db.query(`INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,account_details) VALUES(now(),0,10000000,1,$1,$2)`,
    [JSON.stringify([{ market: 'KR', symbol: '000660', quantity: 7, averagePrice: 200000 }]), JSON.stringify({ cash: { KRW: 10000000 } })]);
  const rules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'close' }, op: 'crossAbove', right: { ind: 'sma', period: 20 } }] },
    exit: {}, stopLossPct: 10, positionPct: 50 };
  const s = await transaction((c) => createStrategy(c, { name: '20일선 돌파', market: 'KR', rules }));
  await assert.rejects(transaction((c) => updateStrategy(c, s.id, { status: 'signal' })), /종목을 정하거나/);
  await transaction((c) => runBacktest(c, { strategyId: s.id, symbol: '005930', years: 0 }));
  // The flat synthetic series grades F: switching on needs the owner's explicit risk confirmation (stage 3 rule).
  await assert.rejects(transaction((c) => updateStrategy(c, s.id, { status: 'signal', signalSymbols: ['005930', '000660'] })),
    (e) => e.status === 409 && /신뢰도가 F/.test(e.message));
  await transaction((c) => updateStrategy(c, s.id, { status: 'signal', signalSymbols: ['005930', '000660'], confirmLowGrade: true }));
  assert.equal(await transaction((c) => generateSignals(c, 'KR', new Date(Date.now() + 20 * 86400000))), 0, 'a stale close proposes nothing');
  assert.equal(await transaction((c) => generateSignals(c, 'KR')), 2);
  assert.equal(await transaction((c) => generateSignals(c, 'KR')), 0, 'one signal per strategy, symbol, bar and side');

  const today = await listSignals(db, { market: 'KR', tab: 'today' });
  const buy = today.items.find((x) => x.side === 'buy'), sell = today.items.find((x) => x.side === 'sell');
  assert.equal(buy.symbol, '005930'); assert.equal(buy.quantity, Math.floor(5000000 / 52000)); assert.equal(buy.limitPrice, 52000);
  assert.equal(buy.barDay, days[99]); assert.ok(buy.evidence.some((e) => e.label === '20일 이동평균'));
  assert.equal(buy.grade !== undefined, true);
  assert.equal(sell.symbol, '000660'); assert.equal(sell.quantity, 7); assert.match(sell.reason, /손절 10%/);
  assert.deepEqual(sell.evidence.map((e) => e.label), ['평균단가', '종가', '평균단가 대비(%)']);

  await assert.rejects(transaction((c) => decideSignal(c, buy.id, { decision: 'adopt', price: 52050 })), /호가 단위/);
  await assert.rejects(transaction((c) => decideSignal(c, sell.id, { decision: 'reject' })), /거절 이유/);
  const adopted = await transaction((c) => decideSignal(c, buy.id, { decision: 'adopt', quantity: 10 }));
  assert.equal(adopted.candidateId, 'SIG-' + buy.id);
  const cand = (await db.query('SELECT origin,signal_id::text,quantity,price::float8,side,exchange,trading_date::text AS day FROM candidates WHERE id=$1', [adopted.candidateId])).rows[0];
  assert.deepEqual({ ...cand }, { origin: 'signal', signal_id: buy.id, quantity: 10, price: 52000, side: 'buy', exchange: 'KOSPI', day: adopted.tradingDate });
  await assert.rejects(transaction((c) => decideSignal(c, buy.id, { decision: 'adopt' })), /이미 처리/);
  await transaction((c) => decideSignal(c, sell.id, { decision: 'reject', reason: 'weight', note: '비중 유지' }));

  const pending = await listSignals(db, { tab: 'pending' });
  assert.deepEqual(pending.items.map((x) => x.id), [buy.id]);
  const history = await listSignals(db, { tab: 'history' });
  assert.equal(history.items.find((x) => x.id === sell.id).reasonCode, 'weight');

  // Prices after the signal: 1, 5 and 20 sessions later, in the signal's direction.
  const later = [];
  for (let d = new Date(Date.parse(days[99]) + 86400000); later.length < 20; d = new Date(d.valueOf() + 86400000)) if (d.getUTCDay() % 6) later.push(d.toISOString().slice(0, 10));
  for (const [i, day] of later.entries()) {
    await db.query('INSERT INTO daily_prices(market,symbol,day,close) VALUES($1,$2,$3,$4)', ['KR', '005930', day, 52000 + (i + 1) * 520]);
    await db.query('INSERT INTO daily_prices(market,symbol,day,close) VALUES($1,$2,$3,$4)', ['KR', '000660', day, 170000 - (i + 1) * 1700]);
  }
  assert.equal(await scoreSignals(db), 6);
  const outcomes = Object.fromEntries((await db.query('SELECT signal_id::text AS id,horizon,return_pct::float8 AS r FROM signal_outcomes')).rows.map((r) => [r.id + ':' + r.horizon, r.r]));
  assert.equal(outcomes[buy.id + ':1'], 1); assert.equal(outcomes[buy.id + ':20'], 20);
  assert.equal(outcomes[sell.id + ':5'], 5, 'a sell scores the fall it avoided');
  assert.equal(await scoreSignals(db), 0);

  await db.query(`UPDATE signals SET status='open',expires_at=now()-interval '1 minute' WHERE id=$1`, [sell.id]);
  assert.equal(await expireSignals(db), 1);
} finally {
  await db.end();
}
