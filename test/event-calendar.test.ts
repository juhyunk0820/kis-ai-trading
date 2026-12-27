import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expiries, marketDays, range, reviewDays } from '../src/event-calendar.ts';

test('캘린더: 휴장·단축 거래·만기일', () => {
  const kr = marketDays('KR', '2026-12-01', '2027-01-05').map((i) => i.date + ' ' + i.kind);
  assert.deepEqual(kr, ['2026-12-25 holiday', '2026-12-31 holiday', '2027-01-01 holiday', '2027-01-04 short']);
  assert.equal(marketDays('KR', '2027-01-04', '2027-01-04')[0]?.title, '국내 거래 시간 변경 10:00~15:30');
  assert.equal(marketDays('KR', '2027-11-18', '2027-11-18')[0]?.kind, 'unknown');
  const us = marketDays('US', '2026-11-25', '2026-11-30').map((i) => i.date + ' ' + i.kind + ' ' + i.title);
  assert.deepEqual(us, ['2026-11-26 holiday 미국 휴장', '2026-11-27 short 미국 거래 시간 변경 09:30~13:00']);
  assert.deepEqual(expiries('KR', '2026-12-01', '2027-03-31').map((i) => i.date), ['2026-12-10', '2027-01-14', '2027-02-11', '2027-03-11']);
  assert.match(expiries('US', '2026-12-01', '2026-12-31')[0].title, /동시 만기일/);
  assert.equal(expiries('US', '2027-01-01', '2027-01-31')[0].date, '2027-01-15');
});

test('캘린더: 주간 리뷰는 그 주 마지막 거래일', () => {
  assert.deepEqual(reviewDays('KR', '2026-12-21', '2027-01-03'), ['2026-12-24', '2026-12-30']);
  assert.deepEqual(reviewDays('US', '2026-11-23', '2026-11-29'), ['2026-11-27']);
});

test('캘린더: 기간', () => {
  const now = new Date('2026-12-08T03:00:00Z');
  assert.deepEqual(range(null, null, now), { from: '2026-12-01', to: '2027-01-12', today: '2026-12-08' });
  assert.equal(range('2026-12-10', '2026-12-01', now).to, '2026-12-10');
  assert.equal(range('bad', null, now).from, '2026-12-01');
});

test('캘린더: 오너 일정과 공시', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_cal_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/event-calendar.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
