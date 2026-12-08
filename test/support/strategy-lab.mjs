import assert from 'node:assert/strict';
import { db, initDb, transaction } from '../../src/db.ts';
import { createStrategy, listStrategies, readRun, readStrategy, runBacktest, updateStrategy, LabError } from '../../src/strategy-lab.ts';

assert.match(process.argv[2], /^test_lab_[0-9a-f]{32}$/);
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES ('KR','005930','KOSPI','삼성전자'),('KR','000660','KOSPI','SK하이닉스'),('KR','111111','KOSDAQ','짧은종목')`);
  // 200 sessions: a slow wave so a moving-average cross trades several times. Old rows without open/high/low use the close.
  const day = (i) => new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
  for (const [symbol, scale] of [['005930', 70000], ['000660', 150000]])
    for (let i = 0; i < 200; i++) {
      const c = Math.round(scale * (1 + 0.15 * Math.sin(i / 9)) / 100) * 100;
      await db.query('INSERT INTO daily_prices(market,symbol,day,close,volume,open,high,low) VALUES($1,$2,$3,$4,1000,$5,$6,$7)',
        ['KR', symbol, day(i), c, i % 2 ? c : null, i % 2 ? c * 1.01 : null, i % 2 ? c * 0.99 : null]);
    }
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close) VALUES ('KR','111111','2025-01-01',1000)`);
  const rules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'sma', period: 5 }, op: 'crossAbove', right: { ind: 'sma', period: 20 } }] },
    exit: { any: [{ left: { ind: 'sma', period: 5 }, op: 'crossBelow', right: { ind: 'sma', period: 20 } }] }, stopLossPct: 10 };

  await assert.rejects(transaction((c) => createStrategy(c, { name: '틀린 규칙', market: 'KR', rules: { ...rules, entry: {} } })), LabError);
  await assert.rejects(transaction((c) => createStrategy(c, { name: '시장 불일치', market: 'US', rules })), /시장/);
  const s = await transaction((c) => createStrategy(c, { name: '골든크로스', market: 'KR', prompt: '5일선이 20일선을 넘으면 산다', rules }));
  assert.equal(s.version, 1); assert.equal(s.status, 'draft'); assert.equal(s.rules.stopLossPct, 10);

  const run = await transaction((c) => runBacktest(c, { strategyId: s.id, symbol: '005930', years: 0 }));
  assert.ok(run.metrics.trades >= 3, 'trades ' + run.metrics.trades);
  assert.equal(run.name, '삼성전자'); assert.equal(run.version, 1);
  assert.deepEqual(run.others.map((o) => o.symbol), ['000660'], 'other symbols need 120 bars');
  assert.equal(run.assumptions.costs.sellTaxPct, 0.2);
  await assert.rejects(transaction((c) => runBacktest(c, { strategyId: s.id, symbol: '111111', years: 0 })), /부족/);
  await assert.rejects(transaction((c) => runBacktest(c, { strategyId: s.id, symbol: '005930', testShare: 0.9 })), /검증 구간/);

  const stored = await readRun(db, run.id);
  assert.equal(stored.metrics.totalReturnPct, run.metrics.totalReturnPct);
  assert.equal(stored.equity.length, 200);
  assert.equal(stored.aiCommentary, null);

  // 백테스트 AI 해설: the model reads a digest (no equity curve) and the answer is kept with the run.
  const { commentRun } = await import('../../src/backtest-commentary.ts');
  await assert.rejects(commentRun(db, run.id, { key: null, simulated: false }), /OpenAI 키/);
  let sent;
  const answer = { summary: ' 표본이 적어 결론은 이릅니다. ', strengths: ['검증 구간 수익', '', '낙폭 작음', '셋', '넷'], weaknesses: [], tryNext: ['손절 10%→7%'] };
  const fetcher = async (_url, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }] });
  };
  const ai = await commentRun(db, run.id, { key: { apiKey: 'k', model: 'm' }, simulated: false, fetcher });
  const input = JSON.parse(sent.input);
  assert.equal(input.metrics.totalReturnPct, run.metrics.totalReturnPct);
  assert.ok(!('equity' in input) && input.recentTrades.length <= 20);
  assert.equal(sent.text.format.name, 'backtest_commentary');
  assert.equal(ai.summary, '표본이 적어 결론은 이릅니다.');
  assert.deepEqual(ai.strengths, ['검증 구간 수익', '낙폭 작음', '셋'], 'blank items dropped, at most three');
  assert.equal(ai.model, 'm');
  const reread = await readRun(db, run.id);
  assert.equal(reread.aiCommentary.summary, ai.summary); assert.ok(reread.aiCommentary.createdAt);
  assert.equal((await commentRun(db, run.id, { key: null, simulated: true })).model, 'example');
  await assert.rejects(commentRun(db, '999999', { key: null, simulated: true }), /찾을 수 없/);

  await assert.rejects(transaction((c) => updateStrategy(c, s.id, { rules: { ...rules, stopLossPct: 5 }, expectedVersion: 2 })), /다른 곳/);
  const v2 = await transaction((c) => updateStrategy(c, s.id, { rules: { ...rules, stopLossPct: 5 }, expectedVersion: 1, pinned: true }));
  assert.equal(v2.version, 2); assert.equal(v2.status, 'verified'); assert.equal(v2.pinned, true);
  assert.equal(v2.versions.length, 2); assert.equal(v2.runs[0].version, 1, 'runs of the old version stay');
  const renamed = await transaction((c) => updateStrategy(c, s.id, { name: '골든크로스 v2' }));
  assert.equal(renamed.version, 2);

  const list = await listStrategies(db);
  assert.equal(list.length, 1); assert.equal(list[0].name, '골든크로스 v2'); assert.equal(list[0].grade, run.grade.letter);
  assert.equal(list[0].kind, 'mine'); assert.equal(list[0].recommend, null);
  assert.ok(list[0].next.action && list[0].next.text, 'every card carries one action sentence');
  assert.equal(list[0].checks, undefined, 'internal columns stay off the card');
  await assert.rejects(readStrategy(db, '999'), /찾을 수 없/);
} finally {
  await db.end();
}
