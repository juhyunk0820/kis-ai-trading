import test from 'node:test';
import assert from 'node:assert/strict';
import { aiGate, gateInstruction, gatePicks, gateRules } from '../src/ai-gate.ts';
import type { Feedback } from '../src/feedback.ts';

const fb = (measured5d: number, avg5dPct: number | null, hit5dPct: number | null) =>
  ({ buy: { count: measured5d, fillRate: 50, measured5d, avg5dPct, hit5dPct } }) as unknown as Feedback;

test('AI 게이트: 피드백이 없거나 채점 표본이 20건 미만이면 열어 둔다', () => {
  assert.equal(aiGate(null).status, 'insufficient');
  assert.equal(aiGate(fb(gateRules.minSample - 1, -9, 0)).status, 'insufficient');
  assert.match(aiGate(fb(19, -9, 0)).reason, /표본 부족/);
});

test('AI 게이트: 평균 손실과 낮은 적중률이면 축소, 더 나쁘면 정지', () => {
  assert.equal(aiGate(fb(30, 0.5, 30)).status, 'ok', '평균이 플러스면 적중률이 낮아도 정상');
  assert.equal(aiGate(fb(30, -0.5, 50)).status, 'ok', '오른 비율이 45% 이상이면 정상');
  assert.equal(aiGate(fb(30, -0.5, 40)).status, 'reduced');
  assert.equal(aiGate(fb(30, -2, 40)).status, 'reduced', '적중률이 35% 이상이면 정지까지는 가지 않는다');
  const stopped = aiGate(fb(30, -2.5, 30));
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.reason, 'AI 재량 매수 정지 · 최근 90일 매수 30건 · 5거래일 평균 -2.5% · 오른 비율 30%');
});

test('AI 게이트: 매도는 그대로, 축소는 수량 절반(최소 1주), 정지는 기록만', () => {
  const picks = [
    { pick: { side: 'buy' as const, quantity: 5 } },
    { pick: { side: 'buy' as const, quantity: 1 } },
    { pick: { side: 'sell' as const, quantity: 7 } },
  ];
  const reduced = gatePicks(picks, aiGate(fb(30, -1, 40)));
  assert.deepEqual(reduced.map((p) => [p.pick.quantity, p.gate]), [[2, 'reduced'], [1, 'reduced'], [7, null]]);
  const stopped = gatePicks(picks, aiGate(fb(30, -3, 20)));
  assert.deepEqual(stopped.map((p) => [p.pick.quantity, p.gate]), [[5, 'stopped'], [1, 'stopped'], [7, null]]);
  const open = gatePicks(picks, aiGate(fb(30, 1, 60)));
  assert.deepEqual(open.map((p) => p.gate), [null, null, null]);
  assert.equal(picks[0].pick.quantity, 5, '원본 판단은 바꾸지 않는다');
});

test('AI 게이트: 열려 있으면 모델 지시문에 아무것도 더하지 않는다', () => {
  assert.equal(gateInstruction(aiGate(null)), '');
  assert.equal(gateInstruction(aiGate(fb(30, 1, 60))), '');
  assert.match(gateInstruction(aiGate(fb(30, -1, 40))), /절반/);
  assert.match(gateInstruction(aiGate(fb(30, -3, 20))), /정지/);
});
