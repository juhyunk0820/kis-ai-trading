import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { nextPlanningDay } from '../src/strategy.ts';
import { validateMarket, validateStrategyDraft, StrategyError } from '../src/strategy-settings.ts';

const draft = {
  limit: 40,
  ranking: 'abs_change',
  preferHeld: true,
  maxAgeDays: 8,
  minChangePct: null,
  maxChangePct: null,
  minVolume: null,
  prompt: '첫 줄\n두 번째 줄',
};
test('시장, 후보 필터 및 소유자 프롬프트를 엄격하게 검증한다', () => {
  assert.equal(validateMarket('US'), 'US');
  assert.throws(() => validateMarket('US;'), StrategyError);
  const valid = validateStrategyDraft(draft);
  assert.deepEqual(valid, { ...draft, rules: [], ruleMatch: 'all', considerations: '' });
  assert.equal(validateStrategyDraft({ ...draft, prompt: '  보존\n' }).prompt, '  보존\n');
  for (const bad of [
    { limit: 0 },
    { limit: 201 },
    { limit: '40' },
    { ranking: 'symbol' },
    { preferHeld: 1 },
    { maxAgeDays: 31 },
    { minChangePct: -101 },
    { maxChangePct: NaN },
    { minChangePct: 2, maxChangePct: -1 },
    { minVolume: -1 },
    { minVolume: 0.5 },
    { prompt: '   ' },
    { prompt: '🚀'.repeat(2001) },
    { prompt: 'x\0' },
    { prompt: '\uD800' },
    { sql: 'ORDER BY x' },
  ]) {
    assert.throws(() => validateStrategyDraft({ ...draft, ...bad }), StrategyError);
  }
  assert.equal(validateStrategyDraft({ ...draft, minChangePct: -100, minVolume: 0 }).minVolume, 0);
});
test('미리보기는 시장별 다음 개장일을 선택하고 수동 확인이 필요한 달력 범위를 넘지 않는다', () => {
  const reference = new Date('2026-12-03T10:24:00+09:00');
  assert.equal(nextPlanningDay('KR', reference), '2026-12-04');
  assert.equal(nextPlanningDay('US', reference), '2026-12-03');
  assert.equal(nextPlanningDay('KR', new Date('2026-12-24T18:00:00+09:00')), '2026-12-28');
  assert.throws(() => nextPlanningDay('US', new Date('2030-01-01T00:00Z')), StrategyError);
});

test(
  '모의계좌의 GPT 테스트는 입력·결과를 검증하고 주문 원장과 저장된 전략을 변경하지 않는다',
  { skip: !process.env.TEST_EXTERNAL_DATABASE_URL },
  async () => {
    const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
    const schema = 'test_strategy_' + randomUUID().replaceAll('-', '');
    try {
      await pool.query('CREATE SCHEMA ' + schema);
      const probe = spawnSync(
        process.execPath,
        [fileURLToPath(new URL('./support/strategy-paper.mjs', import.meta.url)), schema],
        {
          encoding: 'utf8',
          timeout: 30_000,
          env: {
            ...process.env,
            APP_MODE: 'paper',
            DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL,
            PGOPTIONS: '-c search_path=' + schema,
            DATA_DIR: '/no-credentials-in-strategy-test',
          },
        },
      );
      assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
    } finally {
      await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await pool.end();
    }
  },
);
test(
  '국내 위험 공시 종목은 매수 후보에서 빠지고 지난 판단 성과가 장전 입력에 들어간다',
  { skip: !process.env.TEST_EXTERNAL_DATABASE_URL },
  async () => {
    const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
    const schema = 'test_risk_' + randomUUID().replaceAll('-', '');
    try {
      await pool.query('CREATE SCHEMA ' + schema);
      const probe = spawnSync(
        process.execPath,
        [fileURLToPath(new URL('./support/strategy-risk.mjs', import.meta.url)), schema],
        {
          encoding: 'utf8',
          timeout: 30_000,
          env: {
            ...process.env,
            APP_MODE: 'paper',
            DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL,
            PGOPTIONS: '-c search_path=' + schema,
            DATA_DIR: '/no-credentials-in-strategy-test',
          },
        },
      );
      assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
    } finally {
      await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await pool.end();
    }
  },
);
