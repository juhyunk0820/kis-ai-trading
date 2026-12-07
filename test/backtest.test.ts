import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backtest, evaluate, indicator, krTick, monteCarlo, simulate, validateRules, type Bar, type Rules } from '../src/backtest.ts';

const day = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const bars = (closes: number[], extra: Partial<Bar>[] = []): Bar[] =>
  closes.map((c, i) => ({ day: day(i), open: c, high: c, low: c, close: c, volume: 1000, ...extra[i] }));
const noCosts = { buyPct: 0, sellPct: 0, sellTaxPct: 0, slippagePct: 0 };

test('indicators match hand-computed values', () => {
  const b = bars([1, 2, 3, 4, 5, 6]);
  assert.deepEqual(indicator(b, { ind: 'sma', period: 3 }), [null, null, 2, 3, 4, 5]);
  // highest() looks at the previous n bars only, so a breakout compares with yesterday's range.
  assert.deepEqual(indicator(b, { ind: 'highest', period: 2 }), [null, null, 2, 3, 4, 5]);
  assert.equal(indicator(b, { ind: 'rsi', period: 3 })[3], 100);
  const v = bars([1, 1, 1, 1], [{ volume: 100 }, { volume: 100 }, { volume: 100 }, { volume: 300 }]);
  assert.equal(indicator(v, { ind: 'volumeRatio', period: 3 })[3], 3);
  const e = indicator(bars([2, 4, 6, 8]), { ind: 'ema', period: 2 });
  assert.equal(e[1], 3); assert.ok(Math.abs(e[2]! - 5) < 1e-9);
});

test('crossAbove fires only on the crossing bar', () => {
  const b = bars([5, 5, 5, 1, 1, 9, 9, 9]);
  const hits = evaluate(b, { all: [{ left: { ind: 'close' }, op: 'crossAbove', right: { ind: 'sma', period: 3 } }] });
  assert.deepEqual(hits.map((h, i) => (h ? i : -1)).filter((i) => i >= 0), [5]);
});

test('signals fill at the next open, costs and KR ticks apply, and an open position is closed at the end', () => {
  const rules: Rules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'close' }, op: '>', right: { value: 10_500 } }] },
    exit: { all: [{ left: { ind: 'close' }, op: '<', right: { value: 10_500 } }] } };
  const b = bars([10_000, 11_000, 12_000, 10_000, 10_000], [{}, {}, { open: 11_500 }, { open: 13_000 }, {}]);
  const run = simulate(b, rules, noCosts, 1_000_000);
  assert.equal(run.trades.length, 1);
  const [t] = run.trades;
  assert.equal(t.entryDay, day(2)); assert.equal(t.entryPrice, 11_500);
  assert.equal(t.exitDay, day(4)); assert.equal(t.exitPrice, 10_000); assert.equal(t.quantity, 86);
  const costly = simulate(b, rules, { buyPct: 0.015, sellPct: 0.015, sellTaxPct: 0.2, slippagePct: 0.05 }, 1_000_000).trades[0];
  assert.equal(costly.entryPrice % krTick(costly.entryPrice), 0);
  assert.ok(costly.entryPrice > 11_500 && costly.exitPrice < 10_000 && costly.returnPct < t.returnPct);
  assert.equal(krTick(1999), 1); assert.equal(krTick(49_999), 50); assert.equal(krTick(600_000), 1000);
});

test('stop loss triggers intrabar and a gap fills at the open; the stop wins when both levels are touched', () => {
  const rules: Rules = { version: 1, market: 'US', entry: { all: [{ left: { ind: 'close' }, op: '>', right: { value: 0 } }] },
    exit: {}, stopLossPct: 10, takeProfitPct: 10 };
  const b = bars([100, 100, 100, 100], [{}, {}, { low: 85, high: 115 }, {}]);
  const [t] = simulate(b, rules, noCosts, 10_000).trades;
  assert.equal(t.reason, 'stop'); assert.equal(t.exitPrice, 90);
  const gap = bars([100, 100, 80, 80], [{}, {}, { open: 80, low: 78, high: 81 }, {}]);
  assert.equal(simulate(gap, rules, noCosts, 10_000).trades[0].exitPrice, 80);
});

test('holding limit exits are labelled as time exits, and a KR limit-up open does not fill', () => {
  const rules: Rules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'close' }, op: '>', right: { value: 0 } }] }, exit: {}, maxHoldDays: 2 };
  const run = simulate(bars([1000, 1000, 1000, 1000, 1000, 1000]), rules, noCosts, 100_000);
  assert.equal(run.trades[0].reason, 'time'); assert.equal(run.trades[0].bars, 2);
  const limit = bars([1000, 1000, 1300, 1300, 1300], [{}, { open: 1000 }, { open: 1300 }, { open: 1300 }]);
  const first = simulate(limit, { ...rules, maxHoldDays: 50, entry: { all: [{ left: { ind: 'close' }, op: '>=', right: { value: 1000 } }] } }, noCosts, 100_000).trades[0];
  assert.equal(first.entryDay, day(1));
  const blocked = bars([1000, 1000, 1000], [{}, { open: 1300 }, { open: 1100 }]);
  const late = simulate(blocked, { ...rules, maxHoldDays: 50, entry: { all: [{ left: { ind: 'close' }, op: '<=', right: { value: 1000 } }] } }, noCosts, 100_000).trades[0];
  assert.equal(late.entryDay, day(2), 'the limit-up open on day 1 does not fill; the order retries at the next open');
});

test('result card: metrics, grade checks and a deterministic Monte Carlo table', () => {
  let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const closes = [100]; for (let i = 1; i < 600; i++) closes.push(closes[i - 1] * (1 + (rnd() - 0.48) * 0.04));
  const b = closes.map((c, i) => ({ day: day(i), open: i ? closes[i - 1] : c, high: c * 1.01, low: c * 0.99, close: c, volume: 1000 }));
  const rules: Rules = { version: 1, market: 'US', entry: { all: [{ left: { ind: 'sma', period: 5 }, op: 'crossAbove', right: { ind: 'sma', period: 20 } }] },
    exit: { any: [{ left: { ind: 'sma', period: 5 }, op: 'crossBelow', right: { ind: 'sma', period: 20 } }] }, stopLossPct: 8 };
  const card = backtest(b, rules);
  assert.ok(card.metrics.trades >= 5);
  assert.equal(card.grade.checks.length, 5);
  assert.match(card.grade.letter, /^[A-F]$/);
  assert.equal(card.grade.quarters.length, 4);
  assert.ok(card.monteCarlo && card.monteCarlo.returnPct.p5 <= card.monteCarlo.returnPct.p50 && card.monteCarlo.returnPct.p50 <= card.monteCarlo.returnPct.p95);
  assert.deepEqual(monteCarlo(card.trades), card.monteCarlo);
  assert.equal(card.equity.length, b.length);
  const total = card.trades.reduce((a, t) => a + t.pnl, 0);
  assert.ok(Math.abs(card.equity.at(-1)!.equity - (card.assumptions.capital + total)) < 1e-6, 'equity ends at capital plus trade P&L');
  assert.equal(card.regimes.reduce((a, r) => a + r.trades, 0), card.trades.length);
});

test('validateRules reports problems in Korean instead of throwing', () => {
  assert.deepEqual(validateRules({ version: 1, market: 'KR', entry: { all: [{ left: { ind: 'close' }, op: '>', right: { ind: 'sma', period: 20 } }] }, exit: {}, stopLossPct: 5 }).problems, []);
  const bad = validateRules({ version: 1, market: 'JP', entry: { all: [{ left: { ind: 'foo' }, op: '=', right: { ind: 'sma' } }] }, exit: {} });
  assert.equal(bad.rules, null);
  assert.ok(bad.problems.some((p) => p.includes('시장')) && bad.problems.some((p) => p.includes('foo')) && bad.problems.some((p) => p.includes('기간')));
  assert.ok(bad.problems.some((p) => p.includes('매도 조건')), 'no exit rule and no stop/target/time limit');
});

test('전략 보관함: 버전, 백테스트 저장, 다른 종목 비교', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pg = (await import('pg')).default;
  const { randomUUID } = await import('node:crypto');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_lab_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/strategy-lab.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});

test('예시 전략 템플릿은 모두 유효한 규칙이고, 모델 초안은 규칙으로 옮겨 문제를 확인 질문으로 남긴다', async () => {
  const { parseStrategy, templates } = await import('../src/strategy-parse.ts');
  for (const t of templates) for (const m of ['KR', 'US'] as const) assert.deepEqual(validateRules(t.rules(m)).problems, [], t.label);
  const offline = await parseStrategy({ prompt: 'RSI 과매도에서 반등하면 사자', market: 'US' }, null, false);
  assert.equal(offline.model, 'template'); assert.equal(offline.rules.market, 'US');
  await assert.rejects(parseStrategy({ prompt: 'PER 10 이하' }, null, true), /예시 전략/);
  const none = { value: null, period: null, k: null };
  const draft = { name: '이평 돌파', entryMatch: 'all', exitMatch: 'any', summary: '20일선 돌파',
    entry: [{ left: { ind: 'close', ...none }, op: 'crossAbove', right: { ind: 'sma', ...none, period: 20 } }],
    exit: [{ left: { ind: 'rsi', ...none, period: 0 }, op: '>', right: { ind: 'value', ...none, value: 70 } }],
    stopLossPct: 5, takeProfitPct: null, maxHoldDays: null, positionPct: null, questions: ['확인 필요: 손절 5%로 가정'] };
  let sent: { text?: { format?: { strict?: boolean } } } = {};
  const fetcher = (async (_url: string, init: RequestInit) => {
    sent = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(draft) }] }] }));
  }) as typeof fetch;
  const out = await parseStrategy({ prompt: '20일선 돌파하면 사고 RSI 70 넘으면 판다', market: 'KR' }, { apiKey: 'k', model: 'm' }, false, fetcher);
  assert.equal(sent.text?.format?.strict, true);
  assert.deepEqual(out.rules.entry, { all: [{ left: { ind: 'close' }, op: 'crossAbove', right: { ind: 'sma', period: 20 } }] });
  assert.deepEqual(out.rules.exit.any?.[0].right, { value: 70 });
  assert.ok(out.questions.some((q) => q.includes('손절')) && out.questions.some((q) => q.includes('period')), 'invalid RSI period is reported back');
});

test('예시 칩의 문장은 그대로 자기 템플릿으로 변환된다', async () => {
  const { parseStrategy, templates } = await import('../src/strategy-parse.ts');
  for (const t of templates) assert.equal((await parseStrategy({ prompt: t.prompt }, null, true)).name, t.name);
});
