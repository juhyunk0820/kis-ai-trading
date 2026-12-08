import test from 'node:test';
import assert from 'node:assert/strict';
import { backtest, type Bar, type Rules } from '../src/backtest.ts';
import { digest, explainRun, type RunCard } from '../src/backtest-commentary.ts';

const day = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const wave = (n: number, drift = 0): Bar[] => Array.from({ length: n }, (_, i) => {
  const c = Math.round(70000 * (1 + 0.15 * Math.sin(i / 9) + drift * i) / 100) * 100;
  return { day: day(i), open: c, high: c * 1.01, low: c * 0.99, close: c, volume: 1000 };
});
const rules: Rules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'sma', period: 5 }, op: 'crossAbove', right: { ind: 'sma', period: 20 } }] },
  exit: { any: [{ left: { ind: 'sma', period: 5 }, op: 'crossBelow', right: { ind: 'sma', period: 20 } }] }, stopLossPct: 10 };
const card = (bars: Bar[], r = rules, others: RunCard['others'] = []): RunCard =>
  ({ ...backtest(bars, r), symbol: '005930', name: '삼성전자', market: 'KR', rules: r, version: 1, others });

test('해설: 결과 카드의 숫자만으로 문장을 만든다', () => {
  const run = card(wave(300));
  const e = explainRun(run);
  assert.ok(e.verdict.includes(run.grade.letter) && e.verdict.includes(String(run.grade.score)));
  assert.match(e.points[0], /단순 보유/);
  assert.ok(e.points[0].includes(Math.abs(run.metrics.excessPct).toFixed(2) + '%p'));
  assert.ok(e.points.some((p) => p.includes(String(run.metrics.longestRecoveryBars) + '거래일')));
  assert.match(e.cautions.at(-1)!, /보장하지 않습니다/);
  if (run.metrics.trades < 30) assert.ok(e.cautions.some((c) => c.includes(run.metrics.trades + '회뿐')));
});

test('해설: 매매가 없으면 평가하지 않는다', () => {
  const never: Rules = { ...rules, entry: { all: [{ left: { ind: 'close' }, op: '>', right: { value: 1e9 } }] } };
  const e = explainRun(card(wave(120), never));
  assert.equal(e.tone, 'weak'); assert.match(e.verdict, /평가할 수 없습니다/);
  assert.equal(e.next.action, 'improve'); assert.match(e.next.text, /완화/);
});

test('해설: 다른 종목 비교가 약하면 한 종목 운일 수 있다고 쓴다', () => {
  const others = Array.from({ length: 6 }, (_, i) => ({ symbol: 'X' + i, name: '종목' + i, totalReturnPct: i === 0 ? 5 : -3, buyHoldPct: 1, trades: 4, maxDrawdownPct: -8 }));
  const e = explainRun(card(wave(300), rules, others));
  assert.ok(e.points.some((p) => p.includes('6종목에 돌리면 1종목이 수익') && p.includes('이 종목에서만')));
});

test('모델 입력은 자산 곡선 없이 최근 20건 거래만 담는다', () => {
  const d = digest(card(wave(600)));
  assert.ok(!('equity' in d) && !('trades' in d));
  assert.ok(d.recentTrades.length <= 20);
  assert.equal(d.exitReasons.reduce((a, r) => a + r.count, 0), card(wave(600)).trades.length);
});
