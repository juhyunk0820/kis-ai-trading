import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { horizonFor, pathPoints, sampleMeans, scorecard, scorePath, type SignalRow } from '../src/scorecards.ts';

const buy = (r: number, status = 'expired', reasonCode: string | null = null): SignalRow => ({ side: 'buy', status, reasonCode, r1: r, r5: r, r20: r });

test('성적표: 표본 20건 미만은 규칙에 쓰지 않는다', () => {
  const card = scorecard(Array.from({ length: 19 }, () => buy(-9)), [], { symbol: 'X', grade: 'B', trades: Array(30).fill(2), avgHoldBars: 6, winRatePct: 60 });
  assert.equal(card.status, 'insufficient'); assert.match(card.reason, /19\/20/);
  assert.equal(card.horizon, 5);
});
test('성적표: 백테스트 기대치 하위 5% 밖이면 정지, 하위 25% 밖이면 주의', () => {
  const trades = Array.from({ length: 40 }, (_, i) => (i % 2 ? 4 : -1)); // mean 1.5
  const expected = { symbol: 'X', grade: 'B', trades, avgHoldBars: 4, winRatePct: 50 };
  const band = sampleMeans(trades, 20);
  assert.ok(band.p5 < band.p25 && band.p25 < band.p50);
  assert.deepEqual(sampleMeans(trades, 20), band, 'deterministic');
  assert.equal(scorecard(Array.from({ length: 20 }, () => buy(-2)), [], expected).status, 'stop');
  assert.equal(scorecard(Array.from({ length: 20 }, () => buy(band.p25 - 0.05)), [], expected).status, band.p25 - 0.05 < band.p5 ? 'stop' : 'watch');
  assert.equal(scorecard(Array.from({ length: 20 }, () => buy(2)), [], expected).status, 'ok');
  // Without a backtest there is no stop, only a warning on losing, mostly wrong signals.
  assert.equal(scorecard(Array.from({ length: 20 }, () => buy(-2)), [], null).status, 'watch');
});
test('누적 비교: 시그널 순서대로 평균을 쌓고, 같은 표본 수의 백테스트 범위를 옆에 둔다', () => {
  const trades = Array.from({ length: 40 }, (_, i) => (i % 2 ? 4 : -1));
  const expected = { symbol: 'X', grade: 'B', trades, avgHoldBars: 4, winRatePct: 50 };
  // Out of order on purpose: the path follows the signal day, not the row order.
  const rows: SignalRow[] = [{ ...buy(-3), day: '2026-03-03' }, { ...buy(5), day: '2026-03-01' }, { ...buy(1), day: '2026-03-02' },
    { side: 'sell', status: 'expired', reasonCode: null, r1: 9, r5: 9, r20: 9, day: '2026-03-01' }, { ...buy(2), day: '2026-03-04' }, { ...buy(0), day: '2026-03-05' }];
  const card = scorecard(rows, [], expected);
  assert.deepEqual(card.path.map((p) => [p.n, p.day, p.avgPct]), [[1, '2026-03-01', 5], [2, '2026-03-02', 3], [3, '2026-03-03', 1], [4, '2026-03-04', 1.25], [5, '2026-03-05', 1]]);
  assert.equal(card.path[3].p5Pct, null, 'no range under 5 signals');
  assert.deepEqual([card.path[4].p5Pct, card.path[4].p25Pct, card.path[4].p50Pct], Object.values(sampleMeans(trades, 5)));
  assert.equal(scorecard(rows, [], null).path[4].p5Pct, null, 'no backtest, no range');
  // At 20+ the newest point is exactly the band the status used.
  const many = scorecard(Array.from({ length: 25 }, (_, i) => ({ ...buy(-2), day: '2026-04-' + String(i + 1).padStart(2, '0') })), [], expected);
  assert.equal(many.status, 'stop');
  assert.equal(many.path.at(-1)!.p5Pct, sampleMeans(trades, 25).p5);
  assert.ok(many.path.at(-1)!.avgPct < many.path.at(-1)!.p5Pct!);
  // A long history is thinned evenly to at most pathPoints, always keeping the newest.
  const long = scorePath(Array.from({ length: 500 }, (_, i) => ({ day: null, r: i % 3 })), null, null);
  assert.ok(long.length <= pathPoints + 1 && long.at(-1)!.n === 500);
  assert.deepEqual(scorePath([], trades, null), []);
});
test('성적표: 채택률, 거절 이유, 거절이 옳았는지, 체결 품질', () => {
  const rows = [buy(3, 'adopted'), buy(1, 'adopted'), buy(-4, 'rejected', 'price'), buy(-2, 'rejected', 'price'), buy(5, 'rejected', 'evidence'), buy(0, 'open')];
  const card = scorecard(rows, [{ side: 'buy', quantity: 10, filled: 10, limitPrice: 100, fillPrice: 101 }, { side: 'sell', quantity: 5, filled: 0, limitPrice: 50, fillPrice: null }], null);
  assert.equal(card.decisions.adoptRatePct, 40);
  assert.deepEqual(card.decisions.reasons.map((r) => [r.label, r.pct]), [['비싸서', 66.67], ['근거 부족', 33.33]]);
  assert.equal(card.decisions.adoptedAvgPct, 2); assert.equal(card.decisions.rejectedAvgPct, -0.33);
  assert.deepEqual(card.fills, { orders: 2, filledPct: 50, slippagePct: 1 });
  assert.equal(horizonFor(1), 1); assert.equal(horizonFor(30), 20); assert.equal(horizonFor(null), 5);
});
test('성적표: 계산·저장, 정지 기준 도달 시 자동 정지, 다시 켜면 유지, 장전 입력 요약', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_scorecard_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/scorecards.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
