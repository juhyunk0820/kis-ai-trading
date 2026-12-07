import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isClosingSnapshot, tapeSymbols } from '../src/market-tape.ts';

test('시세 띠 기본 종목은 lab 시장 시세와 같은 지수 5개와 종목 4개', () => {
  assert.deepEqual(tapeSymbols.map((t) => t.symbol), ['KOSPI', 'KOSDAQ', 'NASDAQ', 'DOW', 'SP500', '005930', '000660', 'AAPL', 'MSFT']);
});
test('지수 조회값은 그날 정규장이 끝난 뒤 받은 것만 종가로 본다', () => {
  assert.equal(isClosingSnapshot('KR', '2026-12-03', new Date('2026-12-03T07:00Z')), true);
  assert.equal(isClosingSnapshot('KR', '2026-12-03', new Date('2026-12-03T05:00Z')), false);
  assert.equal(isClosingSnapshot('KR', '2026-12-03', new Date('2026-12-04T00:10Z')), true);
  assert.equal(isClosingSnapshot('US', '2026-12-03', new Date('2026-12-03T20:30Z')), false);
  assert.equal(isClosingSnapshot('US', '2026-12-03', new Date('2026-12-03T21:30Z')), true);
  assert.equal(isClosingSnapshot('US', null, new Date('2026-12-03T21:30Z')), false);
});
test('시세 띠는 지수 변동률, 전일 종가 대비 종목 등락, 보유 종목과 최신 확정 종가를 만든다',
  { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
    const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
    const schema = 'test_tape_' + randomUUID().replaceAll('-', '');
    try {
      await pool.query('CREATE SCHEMA ' + schema);
      const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/market-tape.mjs', import.meta.url)), schema], {
        encoding: 'utf8', timeout: 30_000,
        env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
      });
      assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
    } finally {
      await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await pool.end();
    }
  });
