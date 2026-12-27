import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nextSession, operandLabel } from '../src/signals.ts';

test('시그널은 거래시간 미확정일을 휴장으로 간주해 다음 날짜로 넘기지 않는다', () => {
  assert.equal(nextSession('KR', new Date('2027-11-17T15:29:59+09:00'))?.date, '2027-11-17');
  assert.equal(nextSession('KR', new Date('2027-11-17T15:30:00+09:00')), null);
  assert.equal(nextSession('KR', new Date('2027-11-18T09:30:00+09:00')), null);
  assert.equal(nextSession('KR', new Date('2026-12-30T15:30:00+09:00'))?.date, '2027-01-04');
});

test('시그널 주문일: 장 시작 전이면 오늘, 장 마감 뒤나 휴일이면 다음 거래일', () => {
  assert.equal(nextSession('KR', new Date('2026-12-04T00:30Z'))?.date, '2026-12-04');
  assert.equal(nextSession('KR', new Date('2026-12-04T08:00Z'))?.date, '2026-12-07');
  assert.equal(nextSession('KR', new Date('2026-12-05T03:00Z'))?.date, '2026-12-07');
  assert.equal(nextSession('US', new Date('2026-12-04T22:00Z'))?.date, '2026-12-07');
  assert.equal(operandLabel({ ind: 'sma', period: 20 }), '20일 이동평균');
});
test('시그널: 생성, 채택 → 주문 후보, 거절 이유, 사후 수익 채점, 만료', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_signal_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/signals.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
