import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backtest, scheduledDay, scheduleText, validateRules, type Bar, type Rules } from '../src/backtest.ts';
import { detectSchedule, parseStrategy, plainSchedule } from '../src/strategy-parse.ts';
import { firstScheduled } from '../src/schedule-strategy.ts';

const days = (n: number) => {
  const out: string[] = [];
  for (let d = new Date('2026-01-02T00:00:00Z'); out.length < n; d = new Date(d.valueOf() + 86400000)) if (d.getUTCDay() % 6) out.push(d.toISOString().slice(0, 10));
  return out;
};
const bars = (n: number, price = (i: number) => 50000 + i * 100): Bar[] =>
  days(n).map((day, i) => ({ day, open: price(i), high: price(i), low: price(i), close: price(i), volume: 1000 }));
const daily: Rules = { version: 1, market: 'KR', entry: {}, exit: {}, positionPct: 100, schedule: { every: 'day', shares: 1 } };

test('정기 매수 규칙: 매수·매도 조건 없이 유효하고, 수량·금액은 하나만', () => {
  assert.deepEqual(validateRules(daily).problems, []);
  assert.match(validateRules({ ...daily, schedule: { every: 'day' } }).problems.join(), /하나만/);
  assert.match(validateRules({ ...daily, schedule: { every: 'day', shares: 1, amount: 100000 } }).problems.join(), /하나만/);
  assert.match(validateRules({ ...daily, schedule: { every: 'hour', shares: 1 } }).problems.join(), /주기/);
  assert.match(validateRules({ ...daily, schedule: { every: 'day', shares: 1.5 } }).problems.join(), /정수/);
  // Without a schedule the old rule stands: a strategy needs a buy condition and some way out.
  assert.deepEqual(validateRules({ ...daily, schedule: null }).problems, ['매수 조건이 없습니다.', '매도 조건이 없습니다.']);
  assert.equal(scheduleText({ every: 'day', shares: 1 }, 'KR'), '매 거래일 개장 때 1주');
  assert.equal(scheduleText({ every: 'week', amount: 100000 }, 'KR'), '매주 첫 거래일 개장 때 100,000원어치');
});

test('정기 매수 날짜: 매 거래일, 주의 첫 거래일, 달의 첫 거래일', () => {
  assert.equal(scheduledDay('day', '2026-12-09', '2026-12-10'), true);
  assert.equal(scheduledDay('week', '2026-12-04', '2026-12-07'), true, 'Friday → Monday');
  assert.equal(scheduledDay('week', '2026-12-07', '2026-12-08'), false);
  assert.equal(scheduledDay('week', '2026-12-24', '2026-12-28'), true, 'holiday week');
  assert.equal(scheduledDay('month', '2026-11-30', '2026-12-01'), true);
  assert.equal(scheduledDay('month', '2026-12-01', '2026-12-02'), false);
});

test('정기 매수 백테스트: 매일 개장 때 1주씩 모으고 끝까지 판다', () => {
  const b = bars(100);
  const card = backtest(b, daily);
  // Bought on every session after the first (decided on the previous close), one share each, at the open plus slippage rounded to the tick.
  assert.equal(card.trades.length, 99);
  assert.ok(card.trades.every((t) => t.quantity === 1 && t.reason === 'end' && t.exitDay === b.at(-1)!.day));
  assert.equal(card.trades[0].entryDay, b[1].day);
  assert.ok(card.assumptions.capital >= 99 * 50000 && card.assumptions.capital < 99 * 61000, 'capital = what the plan costs');
  assert.equal(card.assumptions.schedule, '매 거래일 개장 때 1주');
  assert.ok(card.metrics.totalReturnPct > 0, 'rising prices: accumulated lots gain');
  // Weekly by amount: about one buy a week, as many shares as the amount buys.
  const weekly = backtest(b, { ...daily, schedule: { every: 'week', amount: 200000 } });
  assert.ok(weekly.trades.length >= 19 && weekly.trades.length <= 21, String(weekly.trades.length));
  assert.ok(weekly.trades.every((t) => t.quantity === 3 || t.quantity === 4));
  // A stop against the average cost sells everything; buying resumes on the next scheduled day.
  const falling = bars(80, (i) => (i < 40 ? 50000 : 40000));
  const stopped = backtest(falling, { ...daily, stopLossPct: 10 });
  assert.ok(stopped.trades.some((t) => t.reason === 'stop'));
  assert.ok(stopped.trades.some((t) => t.entryDay > falling[40].day), 'buys again after the stop');
  // A condition filters the scheduled days.
  const filtered = backtest(b, { ...daily, entry: { all: [{ left: { ind: 'close' }, op: '>', right: { value: 55000 } }] } });
  assert.ok(filtered.trades.length > 0 && filtered.trades.every((t) => t.entryPrice > 55000));
});

test('말로 쓴 정기 매수를 읽는다', async () => {
  assert.deepEqual(detectSchedule('장이 열리면 매일 삼성전자 주식 1주 매수'), { every: 'day', shares: 1 });
  assert.deepEqual(detectSchedule('매일 장이 열리면 삼성전자 주식을 1주 매수하는 전략을 실행해봐'), { every: 'day', shares: 1 });
  assert.deepEqual(detectSchedule('매주 10만원어치 삼성전자 사줘'), { every: 'week', amount: 100000 });
  assert.deepEqual(detectSchedule('매달 첫 거래일 5주 적립'), { every: 'month', shares: 5 });
  assert.equal(detectSchedule('20일선이 60일선을 뚫으면 사고 손절 8%'), null);
  assert.equal(detectSchedule('매일 사과 1주'), null);
  // Only a plain recurring buy is read without the model; anything with a filter or an exit is never shortened to one.
  const names = (w: string) => ['삼성전자', '카카오'].includes(w);
  assert.deepEqual(await plainSchedule('장이 열리면 매일 삼성전자 주식 1주 매수', names), { every: 'day', shares: 1 });
  assert.deepEqual(await plainSchedule('매일 삼성전자를 1주 매수해줘', names), { every: 'day', shares: 1 });
  assert.equal(await plainSchedule('장이 열리면 매일 삼성전자 주식 1주 매수'), null, 'an unverified word is never taken as a name');
  assert.equal(await plainSchedule('급락해야 매일 1주 매수', names), null);
  assert.equal(await plainSchedule('RSI 40 아래일 때만 매일 1주 매수, 손절 5%'), null);
  assert.equal(await plainSchedule('매일 1주 사고 10% 오르면 팔아'), null);
});

test('카드의 첫 매수일은 시그널과 같은 규칙: 매주는 다음 주 첫 거래일', () => {
  // Wednesday 2026-12-09 10:00 KST, last stored bar Tuesday 12-08.
  const now = new Date('2026-12-09T01:00:00Z');
  assert.equal(firstScheduled('KR', 'day', '2026-12-08', now), '2026-12-09');
  assert.equal(firstScheduled('KR', 'week', '2026-12-08', now), '2026-12-14');
  assert.equal(firstScheduled('KR', 'month', '2026-11-24', new Date('2026-11-25T01:00:00Z')), '2026-12-01');
  assert.equal(firstScheduled('KR', 'day', '2027-11-17', new Date('2027-11-17T09:00:00Z')), null);
});

test('정기 매수 전략: AX 카드 → 저장·채택·시그널 → 매일 정해진 수량의 자율 후보, 보유 중에도 계속', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_sched_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/schedule-strategy.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});

test('parseStrategy without a model key never turns a conditional schedule into the plain template', async () => {
  const plain = await parseStrategy({ prompt: '장이 열리면 매일 삼성전자 주식 1주 매수' }, null, true, fetch, (w) => w === '삼성전자');
  assert.deepEqual(plain.rules.schedule, { every: 'day', shares: 1 });
  for (const prompt of ['매일 1주 정기 매수, 손절 5%', 'RSI 40 이하일 때만 매일 1주 적립', '종가가 50000원 미만이면 매일 1주 매수', '삼성전자가 5만원보다 싸면 매주 1주 매수', '종가가 5만원 도달 시 매일 1주 매수', '외국인 순매수 매일 1주 매수', '반등하면 매일 1주 매수', '하락한 날 매일 1주 매수', '급락 시 매일 1주 매수', '급락해야 매일 1주 매수', '사상최저가면 매일 1주 매수', '사상최고가 매일 1주 매수']) {
    await assert.rejects(parseStrategy({ prompt }, null, true), /조건\(손절·필터·매도 등\)이나 종목 목록에 없는 말이 붙은 정기 매수/, prompt);
  }
  const chip = await parseStrategy({ prompt: '매일 장이 열리면 1주씩 사서 계속 모은다.' }, null, true);
  assert.deepEqual(chip.rules.schedule, { every: 'day', shares: 1 });
  assert.match((await parseStrategy({ prompt: 'RSI 과매도' }, null, true)).name, /RSI/);
});
