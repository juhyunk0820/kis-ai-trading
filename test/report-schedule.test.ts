import assert from 'node:assert/strict';
import test from 'node:test';
import { reportSlotsBetween } from '../src/report-schedule.ts';

const kst = (s: string) => new Date(s + '+09:00');
test('Korean trading-day slots include the deadline once and keep the two evening editions distinct', () => {
  const morning = kst('2026-12-03T08:30:00');
  const evening = kst('2026-12-03T18:00:00');
  assert.deepEqual(reportSlotsBetween(new Date(+morning-1), morning).map(s=>s.kind), ['market_brief']);
  const reports = reportSlotsBetween(morning, evening);
  assert.deepEqual(reports.map(s=>s.kind), ['trade_review','portfolio_review']);
  assert.equal(reports[0].at.toISOString(), '2026-12-03T09:00:00.000Z');
  assert.equal(new Set(reports.map(s=>s.id)).size, 2);
  assert.deepEqual(reportSlotsBetween(evening, evening), []);
});
test('recovery across Christmas and the weekend publishes only Korean trading days', () => {
  const slots = reportSlotsBetween(kst('2026-12-24T17:59:00'), kst('2026-12-28T08:30:00'));
  assert.deepEqual(slots.map(s=>[s.day,s.kind]), [
    ['2026-12-24','trade_review'],['2026-12-24','portfolio_review'],['2026-12-28','market_brief'],
  ]);
  assert.deepEqual(reportSlotsBetween(kst('2026-12-31T00:00:00'),kst('2026-12-31T23:59:59')), []);
});
