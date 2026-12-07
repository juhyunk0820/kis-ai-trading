import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, highWindow } from '../src/market-overview.ts';

const series = (last: number, prev: number, n = highWindow) => [last, prev, ...Array.from({ length: n - 2 }, (_, i) => prev * (0.9 + (i % 5) * 0.01))];
const row = (symbol: string, exchange: string, sector: string | null, cap: number | null, closes: number[], volumes?: (number | null)[]) =>
  ({ symbol, name: symbol, exchange, sector, cap, closes, volumes: volumes ?? closes.map(() => 1000) });

test('시장 폭, 히트맵 비중, 지수 기여도와 업종 랭킹', () => {
  const o = summarize('KR', [
    row('A', 'KOSPI', '0013', 300, series(110, 100)),
    row('B', 'KOSPI', '0013', 100, series(95, 100)),
    row('C', 'KOSPI', '0019', 50, series(100, 100)),
    row('D', 'KOSPI', '0019', 50, series(102, 100)),
    row('E', 'KOSDAQ', null, null, series(90, 100)),
  ], 9, '2026-12-03', (code) => ({ '0013': '전기전자', '0019': '서비스' })[code] ?? code);
  assert.deepEqual(o.breadth, { up: 2, down: 2, flat: 1 });
  assert.deepEqual(o.coverage, { measured: 5, total: 9 });
  assert.deepEqual(o.heatmap.map((s) => s.symbol), ['A', 'B', 'C', 'D'], 'by cap; E has no cap and stays out');
  const kospi = o.contribution!.KOSPI;
  assert.equal(kospi.members, 4);
  assert.equal(kospi.up[0].symbol, 'A');
  assert.equal(kospi.down[0].symbol, 'B');
  // A: prior cap 300/1.1 moved 10% of a prior total of 300/1.1+100/0.95+50+50/1.02.
  const prior = 300 / 1.1 + 100 / 0.95 + 50 + 50 / 1.02;
  assert.equal(kospi.up[0].points, Number(((300 / 1.1) * 0.1 / prior * 100).toFixed(3)));
  assert.deepEqual(o.sectors.map((g) => [g.name, g.count, g.change1dPct]), [['전기전자', 2, 6.25], ['서비스', 2, 1]]);
  assert.equal(o.sectors[0].leader, 'A');
});

test('신고가·신저가는 60거래일 전부가 있을 때만, 거래량 급증은 평소 20일 평균의 3배 이상', () => {
  const high = [120, 100, ...Array(highWindow - 2).fill(100)];
  const short = [120, 100, 100];
  const low = [80, 100, ...Array(highWindow - 2).fill(100)];
  const surge = [100, 100, ...Array(highWindow - 2).fill(100)];
  const o = summarize('US', [
    row('H', 'NASD', null, null, high), row('S', 'NASD', null, null, short), row('L', 'NYSE', null, null, low),
    row('V', 'NASD', null, null, surge, [5000, ...Array(highWindow - 1).fill(1000)]),
  ], 4, '2026-12-03', (c) => c);
  assert.deepEqual(o.highs.high.map((s) => s.symbol), ['H', 'V'], 'an unchanged close at the window high also counts');
  assert.deepEqual(o.highs.low.map((s) => s.symbol), ['L', 'V']);
  assert.deepEqual(o.highs.surge.map((s) => [s.symbol, s.surge]), [['V', 5]]);
  assert.equal(o.contribution, null);
  assert.equal(o.heatmap[0].symbol, 'V', 'US weight is traded value');
});
