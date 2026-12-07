import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dartUrl, kindOf } from '../src/disclosure-board.ts';

test('공시 보드 분류: 위험 우선, 실적·정기·지분·주요사항·공정', () => {
  assert.equal(kindOf('주요사항보고서(전환사채권발행결정)', 'dilution'), 'risk');
  assert.equal(kindOf('연결재무제표기준영업(잠정)실적(공정공시)', null), 'earnings');
  assert.equal(kindOf('[기재정정]분기보고서 (2026.09)', null), 'periodic');
  assert.equal(kindOf('임원ㆍ주요주주특정증권등소유상황보고서', null), 'ownership');
  assert.equal(kindOf('주식등의대량보유상황보고서(일반)', null), 'ownership');
  assert.equal(kindOf('현금ㆍ현물배당결정', null), 'major');
  assert.equal(kindOf('기업설명회(IR)개최(안내공시)', null), 'fair');
  assert.equal(kindOf('기타경영사항(자율공시)', null), 'fair');
  assert.equal(kindOf('증권발행실적보고서', null), 'other');
  assert.equal(dartUrl('20261201900001'), 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261201900001');
  assert.equal(dartUrl('demo-1'), null);
});
test('공시 보드: 날짜·범위·종류·검색, 내 종목 먼저', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_dboard_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/disclosure-board.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
