import test from 'node:test';
import assert from 'node:assert/strict';
import { sectorFlow, summarize } from '../src/market-overview.ts';

test('업종 흐름: 최근 5일이 20일 평균 주간 속도보다 1.5%p 이상 강하면 rising, 약하면 fading', () => {
  assert.equal(sectorFlow(4, 4), 'rising');      // 20일 +4% = 주당 +1%, 이번 주 +4%
  assert.equal(sectorFlow(-3, 4), 'fading');
  assert.equal(sectorFlow(1, 4), 'steady');
  assert.equal(sectorFlow(null, 4), null);
});
test('업종 행: 5일 수익률, 상승 비율, 상위 종목', () => {
  const closes = (last: number) => [last, ...Array.from({ length: 25 }, () => 100)];
  const row = (symbol: string, last: number, cap: number) =>
    ({ symbol, name: symbol, exchange: 'KOSPI', sector: '0013', cap, closes: closes(last), volumes: Array(26).fill(1000) });
  const o = summarize('KR', [row('A', 110, 300), row('B', 95, 100)], 2, '2026-12-08', () => '전기전자');
  const g = o.sectors[0];
  assert.equal(g.name, '전기전자');
  assert.equal(g.change5dPct, 6.25);               // (10%×300 + −5%×100) / 400
  assert.equal(g.upShare, 50);
  assert.deepEqual(g.members.map((m) => m.symbol), ['A', 'B']);
});
