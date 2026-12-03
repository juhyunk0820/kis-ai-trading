import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { marketClock, readMarketCalendar } from '../src/market-calendar.ts';
const phase = (market: 'KR' | 'US', time: string) => marketClock(market, new Date(time)).phase;

test('KR regular session is half-open and premarket analysis has a four-hour window', () => {
  assert.equal(phase('KR', '2026-12-02T19:59:59Z'), 'closed');
  assert.equal(phase('KR', '2026-12-02T20:00:00Z'), 'pre');
  assert.equal(phase('KR', '2026-12-02T23:59:59Z'), 'pre');
  assert.deepEqual(marketClock('KR', new Date('2026-12-03T00:00:00Z')), {
    date: '2026-12-03', phase: 'open', open: '2026-12-03T00:00:00.000Z', close: '2026-12-03T06:30:00.000Z',
  });
  assert.equal(phase('KR', '2026-12-03T06:29:59Z'), 'open');
  assert.equal(phase('KR', '2026-12-03T06:30:00Z'), 'post');
});

test('KR year opening and college entrance exam use the announced special hours', () => {
  assert.equal(phase('KR', '2026-01-02T00:00:00Z'), 'pre');
  assert.equal(phase('KR', '2026-01-02T01:00:00Z'), 'open');
  assert.equal(phase('KR', '2026-01-02T06:30:00Z'), 'post');
  assert.equal(phase('KR', '2026-11-19T00:00:00Z'), 'pre');
  assert.equal(phase('KR', '2026-11-19T07:29:59Z'), 'open');
  assert.equal(phase('KR', '2026-11-19T07:30:00Z'), 'post');
  for (const date of ['2026-06-03','2026-07-17','2026-12-25','2026-12-31','2027-02-09','2027-05-03','2027-12-31']) {
    assert.equal(phase('KR', date + 'T02:00:00Z'), 'closed', date);
  }
  for (const date of ['2027-01-04','2027-11-18','2028-01-03']) {
    assert.deepEqual(marketClock('KR', new Date(date + 'T02:00:00Z')), {date, phase:'unknown', open:null, close:null});
  }
});

test('US uses New York dates and DST, including overnight Seoul dates', () => {
  assert.equal(phase('US', '2027-03-12T14:29:59Z'), 'pre');
  assert.equal(phase('US', '2027-03-12T14:30:00Z'), 'open');
  assert.equal(phase('US', '2027-03-15T13:30:00Z'), 'open');
  assert.equal(phase('US', '2027-11-08T13:30:00Z'), 'pre');
  assert.equal(marketClock('US', new Date('2026-12-04T02:00:00Z')).date, '2026-12-03');
  for (const date of ['2026-12-06','2026-11-26','2027-06-18','2027-07-05','2027-12-24']) {
    assert.equal(phase('US', date + 'T16:00:00Z'), 'closed', date);
  }
  for (const date of ['2026-11-27','2026-12-24','2027-11-26']) {
    assert.equal(phase('US', date + 'T17:59:59Z'), 'open');
    assert.equal(phase('US', date + 'T18:00:00Z'), 'post');
  }
  assert.equal(phase('US','2027-12-31T20:59:59Z'), 'open');
  assert.equal(phase('US','2028-01-03T16:00:00Z'), 'unknown');
});

test('calendar updates reject overlapping exceptions, invalid dates and out-of-range changes', () => {
  const source = readFileSync(new URL('../src/sessions.json', import.meta.url), 'utf8');
  for (const invalidate of [
    (calendar: ReturnType<typeof readMarketCalendar>) => calendar.KR.closed.push('2026-02-31'),
    (calendar: ReturnType<typeof readMarketCalendar>) => calendar.KR.closed.push('2027-01-04'),
    (calendar: ReturnType<typeof readMarketCalendar>) => calendar.KR.closed.push('2029-01-02'),
    (calendar: ReturnType<typeof readMarketCalendar>) => calendar.US.special['2026-12-24'] = ['16:00','09:30'],
  ]) {
    const calendar = readMarketCalendar(source);
    invalidate(calendar);
    assert.throws(() => readMarketCalendar(JSON.stringify(calendar)));
  }
});
