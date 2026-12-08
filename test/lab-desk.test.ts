import test from 'node:test';
import assert from 'node:assert/strict';
import { deskSummary, showcaseSummary, type DeskInput, type ShowcaseInput } from '../src/lab-desk.ts';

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

const part = (returnPct: number) => ({ returnPct, maxDrawdownPct: -8.456, trades: 40, winRatePct: 51.234 });
const showcase: ShowcaseInput = {
  signals: [{ market: 'KR', day: '2026-12-07', counts: { breakout20: 30, dead_cross: 2 }, items: Array.from({ length: 30 }, (_, i) => ({
    symbol: String(i).padStart(6, '0'), name: '종목' + i, kind: 'breakout20' as const, close: 1234.5678, held: true,
    checks: [{ label: '종가', value: 1234.5678, op: '>' as const, refLabel: '직전 20일 최고가', ref: 1200.111, pass: true }] })) }],
  scorecards: [{ market: 'KR', from: '2025-12-07', to: '2026-12-07', note: '메모', kinds: [{ kind: 'breakout20', label: '20일 신고가 돌파', side: 'buy', about: '설명',
    count: 120, symbols: 80, n: [118, 110, 90], avg: [0.123, 0.4567, null], hit5: 53.333, bench5: 0.1, excess5: 0.3456, verdict: '판정' }] }],
  recommended: [{ market: 'KR', combos: 40, note: '메모', waiting: [{ label: '코스닥 대형 30', ready: 12, need: 20 }],
    lastRun: { day: '2026-12-06', summary: { baskets: [{ id: 'KOSPI50', label: '코스피 대형 50', symbols: 50, tested: 40, passed: 3 }] } },
    active: [{ name: '20일 신고가 돌파 · 손절 5%', basketLabel: '코스피 대형 50', entry: '20일 신고가 돌파', filter: '', exit: '손절 5%', strategyId: 'secret-id',
      promotedAt: new Date('2026-11-30T01:00:00Z'), demotedAt: null, demoteReason: null, since: { since: '2026-11-30', trades: 3, winRatePct: 66.667, returnPct: 1.234, holdPct: 0.5 },
      result: { from: '2023-01-02', split: '2025-06-02', to: '2026-12-04', symbols: 50, trades: 300, train: part(12), validate: part(6), hold: { train: part(10), validate: part(2) },
        ratio: { strategy: 0.71, hold: 0.2 }, checks: [{ label: '거래 수', pass: true, detail: '전체 300회' }],
        equity: Array.from({ length: 160 }, (_, i) => ({ day: 'd' + i, s: 100 + i, h: 100 + i / 2 })) } }] as unknown as ShowcaseInput['recommended'][number]['active'],
    demoted: [{ name: '강등', basketLabel: '코스피 대형 50', entry: 'RSI', filter: '', exit: '5일', promotedAt: null, demotedAt: '2026-12-01T00:00:00Z',
      demoteReason: '검증 기준을 2주 연속 통과하지 못했습니다.', result: null, since: null }] }],
};

test('showcase carries market signals and recommendations without holdings or ids', () => {
  const s = showcaseSummary(showcase);
  assert.equal(s.signals[0].items.length, 24);
  assert.equal(s.signals[0].items[0].close, 1234.57);
  assert.deepEqual(s.signals[0].counts.map((c) => c.n), [30, 0, 0, 0, 0, 0, 2, 0]);
  assert.equal(s.scorecards[0].kinds[0].n5, 110);
  assert.deepEqual(s.scorecards[0].kinds[0].avg, [0.12, 0.46, null]);
  const r = s.recommended[0].active[0];
  assert.equal(r.promotedAt, '2026-11-30');
  assert.ok(r.test && r.test.curve.length <= 81 && r.test.curve.at(-1)!.day === 'd159');
  assert.equal(r.test?.validate?.winRatePct, 51.2);
  assert.equal(s.recommended[0].demoted[0].reason, '검증 기준을 2주 연속 통과하지 못했습니다.');
  const text = JSON.stringify(s);
  for (const secret of ['held', 'secret-id', 'strategyId']) assert.ok(!text.includes(secret), secret);
});

test('the desk summary adds the showcase only when it was read', () => {
  assert.equal(deskSummary(base).showcase, null);
  assert.equal(deskSummary({ ...base, showcase }).showcase?.recommended[0].combos, 40);
});
