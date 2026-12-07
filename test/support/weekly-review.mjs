import assert from 'node:assert/strict';
import { db, initDb, transaction } from '../../src/db.ts';
import { createStrategy, readStrategy, runBacktest } from '../../src/strategy-lab.ts';
import { decideProposal, listProposals, reviewStrategy, weeklyReview } from '../../src/weekly-review.ts';

assert.match(process.argv[2], /^test_review_[0-9a-f]{32}$/);
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  const days = [];
  for (let d = new Date(Date.now() - 86400000); days.length < 300; d = new Date(d.valueOf() - 86400000))
    if (d.getUTCDay() % 6) days.unshift(d.toISOString().slice(0, 10));
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES ('KR','005930','KOSPI','삼성전자')`);
  for (const [i, day] of days.entries()) {
    const c = 50000 + Math.round(4000 * Math.sin(i / 9)) + i * 10;
    await db.query('INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES($1,$2,$3,$4,$4,$4,$4,1000)', ['KR', '005930', day, c]);
  }
  const rules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'rsi', period: 14 }, op: 'crossAbove', right: { value: 35 } }] },
    exit: { any: [{ left: { ind: 'rsi', period: 14 }, op: '>', right: { value: 65 } }] }, stopLossPct: 7 };
  const s = await transaction((c) => createStrategy(c, { name: 'RSI 반등', market: 'KR', rules, prompt: 'RSI 35 돌파 매수' }));
  await assert.rejects(reviewStrategy(db, s.id, '2026-W50', { key: null, simulated: true, trigger: 'owner' }), /성적표가 아직 없습니다/);
  await transaction((c) => runBacktest(c, { strategyId: s.id, symbol: '005930', years: 3 }));
  await db.query(`UPDATE strategies SET status='signal' WHERE id=$1`, [s.id]);
  const card = (status) => db.query(`INSERT INTO strategy_scorecards(strategy_id,version,day,status,data) VALUES($1,1,current_date,$2,'{}')
    ON CONFLICT(strategy_id,version,day) DO UPDATE SET status=excluded.status`, [s.id, status]);
  await card('ok');
  assert.equal(await reviewStrategy(db, s.id, '2026-W50', { key: null, simulated: true, trigger: 'owner' }), null, 'a healthy example card proposes nothing');

  // The model proposes a tighter stop and a volume filter; the server backtests both versions on the same symbol.
  let asked;
  const fetcher = async (_url, init) => {
    asked = JSON.parse(init.body);
    const raw = (ind, extra = {}) => ({ ind, value: null, period: null, k: null, ...extra });
    const out = { keep: false, rationale: '시그널 평균이 기대 하위 5% 아래입니다.', changes: ['손절: 7% → 5%', '진입: 거래량 배수 1.5 이상 추가'],
      rules: { name: 'RSI 반등', entryMatch: 'all', exitMatch: 'any', stopLossPct: 5, takeProfitPct: null, maxHoldDays: null, positionPct: null, summary: '', questions: [],
        entry: [{ left: raw('rsi', { period: 14 }), op: 'crossAbove', right: raw('value', { value: 35 }) }, { left: raw('volumeRatio', { period: 20 }), op: '>=', right: raw('value', { value: 1.5 }) }],
        exit: [{ left: raw('rsi', { period: 14 }), op: '>', right: raw('value', { value: 65 }) }] } };
    return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(out) }] }] }));
  };
  await card('stop');
  const key = { apiKey: 'test-key', model: 'test-model' };
  const first = await reviewStrategy(db, s.id, '2026-W50', { key, simulated: false, trigger: 'owner', fetcher });
  assert.ok(first);
  assert.equal(JSON.parse(asked.input).rules.stopLossPct, 7);
  const second = await reviewStrategy(db, s.id, '2026-W50', { key, simulated: false, trigger: 'owner', fetcher });
  let [p, old] = await listProposals(db, s.id);
  assert.equal(p.id, second); assert.equal(old.status, 'stale', 'a newer proposal replaces a pending one');
  assert.equal(p.rules.stopLossPct, 5); assert.equal(p.rules.entry.all.length, 2); assert.equal(p.symbol, '005930');
  assert.ok(p.current.grade && p.proposed.grade); assert.equal(typeof p.proposed.trades, 'number');
  assert.equal((await listProposals(db)).length, 1, 'pending list');

  await assert.rejects(transaction((c) => decideProposal(c, first, 'approve')), /이미 처리했거나/);
  const ok = await transaction((c) => decideProposal(c, second, 'approve'));
  assert.equal(ok.version, 2);
  const after = await readStrategy(db, s.id);
  assert.equal(after.version, 2); assert.equal(after.rules.stopLossPct, 5); assert.match(after.prompt, /\[주간 리뷰 2026-W50 승인\] 손절: 7% → 5%/);
  assert.equal(after.status, 'signal');

  // Scheduled: only after the week's last close, once per strategy per week, and never without a model key outside the synthetic account.
  await db.query(`INSERT INTO strategy_scorecards(strategy_id,version,day,status,data) VALUES($1,2,current_date,'watch','{}')`, [s.id]);
  const friday = new Date('2026-12-11T09:00Z');
  assert.deepEqual(await weeklyReview(db, 'KR', friday, { key: null, simulated: false }), { week: '2026-W50', proposals: 0 });
  assert.equal((await db.query('SELECT count(*)::int AS n FROM strategy_reviews')).rows[0].n, 0);
  const third = await weeklyReview(db, 'KR', friday, { key, simulated: false, fetcher });
  assert.deepEqual(third, { week: '2026-W50', proposals: 1 });
  assert.deepEqual(await weeklyReview(db, 'KR', friday, { key, simulated: false, fetcher }), { week: '2026-W50', proposals: 0 }, 'once a week');
  [p] = await listProposals(db, s.id);
  assert.equal(p.trigger, 'schedule'); assert.equal(p.baseVersion, 2);
  assert.equal((await transaction((c) => decideProposal(c, p.id, 'reject'))).status, 'rejected');
  assert.equal((await readStrategy(db, s.id)).version, 2);
} finally {
  await db.end();
}
