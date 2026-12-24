import assert from 'node:assert/strict';
import { db, initDb, transaction } from '../../src/db.ts';
import { createStrategy, listStrategies, readStrategy, updateStrategy } from '../../src/strategy-lab.ts';
import { refreshScorecards, signalDigest, strategyScorecards } from '../../src/scorecards.ts';

assert.match(process.argv[2], /^test_scorecard_[0-9a-f]{32}$/);
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  const rules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'close' }, op: 'crossAbove', right: { ind: 'sma', period: 20 } }] }, exit: {}, stopLossPct: 10 };
  const s = await transaction((c) => createStrategy(c, { name: '돌파', market: 'KR', rules }));
  await db.query(`UPDATE strategies SET status='signal',signal_symbols='{005930}' WHERE id=$1`, [s.id]);
  // Backtest: 30 trades averaging +2% held ~5 bars, so signals are judged at 5 sessions.
  const trades = Array.from({ length: 30 }, (_, i) => ({ returnPct: i % 3 ? 4 : -2 }));
  await db.query(`INSERT INTO backtest_runs(strategy_id,version,symbol,test_share,costs,grade,score,summary,result) VALUES($1,1,'005930',0.3,'{}','B',70,$2,$3)`,
    [s.id, JSON.stringify({ avgHoldBars: 5, winRatePct: 66.67 }), JSON.stringify({ trades })]);
  async function addSignals(n, ret, from) {
    for (let i = 0; i < n; i++) {
      const day = new Date(Date.UTC(2026, 0, 5) + (from + i) * 86400000).toISOString().slice(0, 10);
      const { rows: [g] } = await db.query(
        `INSERT INTO signals(strategy_id,version,market,symbol,name,side,bar_day,reference_price,quantity,limit_price,trading_date,reason,status,expires_at)
         VALUES($1,1,'KR','005930','삼성전자','buy',$2,100,1,100,$2,'매수 조건 충족',$3,now()) RETURNING id`, [s.id, day, i % 4 === 0 ? 'rejected' : 'expired']);
      if (i % 4 === 0) await db.query(`INSERT INTO signal_decisions(signal_id,decision,reason_code) VALUES($1,'reject','price')`, [g.id]);
      for (const h of [1, 5, 20]) await db.query('INSERT INTO signal_outcomes(signal_id,horizon,day,return_pct) VALUES($1,$2,$3,$4)', [g.id, h, day, ret]);
    }
  }
  // Match the database's rolling 7-day digest and 30-day history windows.
  const {rows:[days]} = await db.query('SELECT (current_date-2)::text AS first, (current_date-1)::text AS second, current_date::text AS third');
  await addSignals(10, -3, 0);
  let r = await transaction((c) => refreshScorecards(c, days.first));
  assert.deepEqual(r, { versions: 1, paused: [] });
  let [card] = await strategyScorecards(db, s.id);
  assert.equal(card.status, 'insufficient'); assert.equal(card.data.horizon, 5); assert.equal(card.data.expected.trades, 30);

  await addSignals(15, -3, 20);
  r = await transaction((c) => refreshScorecards(c, days.second));
  assert.deepEqual(r.paused, ['돌파']);
  const paused = await readStrategy(db, s.id);
  assert.equal(paused.status, 'paused'); assert.match(paused.pausedReason, /자동 정지 · v1 시그널 평균 -3%가 백테스트 기대치 하위 5%/);
  assert.equal((await listStrategies(db))[0].scoreStatus, 'stop');
  [card] = await strategyScorecards(db, s.id);
  assert.equal(card.label, '정지 기준'); assert.deepEqual(card.history.map((h) => h.status), ['insufficient', 'stop']);

  // The owner switches it back on: the note clears and the next day's 'stop' does not pause it again.
  await transaction((c) => updateStrategy(c, s.id, { status: 'signal' }));
  assert.equal((await readStrategy(db, s.id)).pausedReason, null);
  r = await transaction((c) => refreshScorecards(c, days.third));
  assert.deepEqual(r.paused, []); assert.equal((await readStrategy(db, s.id)).status, 'signal');

  const digest = await signalDigest(db, 'KR');
  assert.equal(digest.strategies[0].status, '정지 기준'); assert.equal(digest.strategies[0].scored, 25); assert.equal(digest.strategies[0].avgPct, -3);
  assert.deepEqual(digest.ownerRejections, [{ reason: '비싸서', pct: 100 }]);
  assert.equal(await signalDigest(db, 'US'), null);
  await db.query('UPDATE strategy_scorecards SET day=day-7');
  assert.deepEqual((await signalDigest(db, 'KR')).strategies, []);
} finally {
  await db.end();
}
