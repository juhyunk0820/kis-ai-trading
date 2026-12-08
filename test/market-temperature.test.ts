import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { labelOf, percentile, temperatureSeries } from '../src/market-temperature.ts';

test('온도계: 백분위와 이름', () => {
  const s = Array.from({ length: 100 }, (_, i) => i);
  assert.equal(percentile(s, 99), 100);
  assert.equal(percentile(s, 30), null, 'fewer than 60 points of history');
  assert.equal(percentile([...s.slice(0, 99), -1], 99), 1);
  assert.deepEqual([5, 25, 50, 70, 95].map(labelOf), ['극단적 공포', '공포', '중립', '탐욕', '극단적 탐욕']);
});

test('온도계: 넓게 오르면 뜨겁고 넓게 무너지면 차갑다', () => {
  const day = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
  const calm = (i: number) => ({ day: day(i), measured: 100, up: 50, down: 50, base20: 100, above20: 50, base60: 100, above60: 50, highs: 5, lows: 5 });
  const rows = Array.from({ length: 300 }, (_, i) => calm(i));
  const index = new Map(rows.map((r, i) => [r.day, 1000 + (i % 2 ? 5 : -5)]));
  const hot = rows.map((r, i) => (i >= 280 ? { ...r, up: 80, down: 20, above20: 90, above60: 85, highs: 30, lows: 0 } : r));
  const hotIndex = new Map([...index].map(([d, v], i) => [d, i >= 280 ? 1000 + (i - 279) * 10 : v]));
  const h = temperatureSeries(hot, hotIndex).at(-1)!;
  assert.ok(h.score! >= 80, 'hot score ' + h.score);
  const cold = rows.map((r, i) => (i >= 280 ? { ...r, up: 15, down: 85, above20: 8, above60: 15, highs: 0, lows: 40 } : r));
  const coldIndex = new Map([...index].map(([d, v], i) => [d, i >= 280 ? 1000 - (i - 279) * 25 * (i % 2 ? 1 : 0.6) : v]));
  const c = temperatureSeries(cold, coldIndex).at(-1)!;
  assert.ok(c.score! <= 20, 'cold score ' + c.score);
  assert.equal(temperatureSeries(rows.slice(0, 40), index).at(-1)!.score, null, 'not enough history');
});

test('온도계: 저장된 일봉에서 시장 폭 계산', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_temp_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/market-temperature.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
