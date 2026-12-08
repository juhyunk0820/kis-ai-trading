import test from 'node:test';
import assert from 'node:assert/strict';
import { deskSummary, type DeskInput } from '../src/lab-desk.ts';

const base: DeskInput = {
  mode: 'paper',
  now: new Date('2026-12-08T03:00:00Z'), // 12:00 KST on 2026-12-08
  running: true,
  valuation: {
    as_of: '2026-12-07T09:00:00Z', fx: '1400', cash_krw: '100000',
    holdings: [{ market: 'KR', symbol: '005930', name: '삼성전자', quantity: 10, marketValue: 700000 }],
    account_details: { cash: { KRW: 300000, USD: 0 } },
  },
  series: [
    { day: '2026-12-05', valueKrw: 1000000 },
    { day: '2026-12-07', valueKrw: 1000000 * 1.05 },
    { day: '2026-12-08', valueKrw: 900000 },
  ],
  cashFlows: [{ day: '2026-12-07', cash: 0 }, { day: '2026-12-08', cash: 0 }],
  fills: [
    { day: '2026-12-08', market: 'KR', symbol: '000660', name: 'SK하이닉스', side: 'buy', quantity: 5, filled: 5 },
    { day: '2026-12-07', market: 'KR', symbol: '005930', name: '삼성전자', side: 'buy', quantity: 10, filled: 6 },
  ],
  scorecards: [{ name: '돌파', market: 'KR', version: 2, running: true, status: 'ok', horizon: 5, scored: 24, avgPct: 1.234, hitPct: 55.55 }],
  reports: [
    { kind: 'market_brief', title: '12월 9일 시장 브리핑', scheduledFor: '2026-12-08T23:30:00Z', periodDate: '2026-12-09' },
    { kind: 'trade_review', title: '12월 7일 매매 결과', scheduledFor: '2026-12-07T09:00:00Z', periodDate: '2026-12-07' },
  ],
};

test('desk summary carries percentages only and nothing from the current Seoul day', () => {
  const d = deskSummary(base);
  assert.deepEqual(d.history.map((h) => h.day), ['2026-12-05', '2026-12-07']);
  assert.equal(d.returnPct, 5);
  assert.deepEqual(d.trades, [{ day: '2026-12-07', market: 'KR', symbol: '005930', name: '삼성전자', side: 'buy', fill: 'partial' }]);
  assert.deepEqual(d.allocation.items.map((i) => [i.label, i.weightPct]), [['원화 예수금', 30], ['삼성전자', 70]]);
  assert.deepEqual(d.reports.map((r) => r.kind), ['trade_review']);
  assert.equal(d.strategies[0].avgPct, 1.23);
  const text = JSON.stringify(d);
  for (const secret of ['700000', '300000', '1050000', 'quantity', 'amount', 'cash_krw', 'nav']) assert.ok(!text.includes(secret), secret);
});

test('weights are omitted when the account has no single KRW denominator', () => {
  const d = deskSummary({ ...base, valuation: { ...base.valuation!, fx: null, account_details: { cash: { KRW: 300000, USD: null } } } });
  assert.equal(d.allocation.available, false);
  assert.deepEqual(d.allocation.items, []);
});

test('an empty account yields an empty but well-formed summary', () => {
  const d = deskSummary({ ...base, valuation: null, series: [], cashFlows: [], fills: [], scorecards: [], reports: [] });
  assert.equal(d.asOf, null);
  assert.equal(d.returnPct, null);
  assert.deepEqual(d.history, []);
});
