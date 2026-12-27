import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { exampleProposal, isoWeek, reviewWeek } from '../src/weekly-review.ts';

test('주간 리뷰: ISO 주, 그 주 마지막 거래일 장 마감 2시간 뒤에만', () => {
  assert.equal(isoWeek('2026-12-07'), '2026-W50'); assert.equal(isoWeek('2026-12-13'), '2026-W50');
  assert.equal(isoWeek('2027-01-01'), '2026-W53'); assert.equal(isoWeek('2026-01-01'), '2026-W01');
  // Friday 2026-12-11 KST: close 15:30 → 17:30 KST is 08:30Z.
  assert.equal(reviewWeek('KR', new Date('2026-12-11T08:00Z')), null, 'before close + 2h');
  assert.equal(reviewWeek('KR', new Date('2026-12-11T09:00Z')), '2026-W50');
  assert.equal(reviewWeek('KR', new Date('2026-12-10T09:00Z')), null, 'Thursday is not the last session');
  assert.equal(reviewWeek('KR', new Date('2026-12-12T09:00Z')), null, 'no session on Saturday');
  assert.equal(reviewWeek('KR', new Date('2027-11-17T09:00Z')), null, 'an unresolved Thursday cannot finish the week on Wednesday');
  assert.equal(reviewWeek('KR', new Date('2026-12-30T09:00Z')), '2026-W53', 'confirmed holiday week ending');
});
test('주간 리뷰 예시 제안: 약한 성적표면 손절을 2%p 좁힌다', () => {
  const rules = { version: 1 as const, market: 'KR' as const, entry: { all: [] }, exit: {}, stopLossPct: 7 };
  assert.deepEqual(exampleProposal(rules, 'stop')?.changes, ['손절: 7% → 5%']);
  assert.equal(exampleProposal(rules, 'ok'), null); assert.equal(exampleProposal({ ...rules, stopLossPct: 3 }, 'watch'), null);
  assert.deepEqual(exampleProposal({ ...rules, stopLossPct: null }, 'watch')?.rules.stopLossPct, 8);
});
test('주간 리뷰: 모델 제안 → 비교 백테스트 저장 → 승인 시 새 버전, 거절·오래된 제안', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_review_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/weekly-review.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
