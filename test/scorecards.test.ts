import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { horizonFor, sampleMeans, scorecard, type SignalRow } from '../src/scorecards.ts';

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
