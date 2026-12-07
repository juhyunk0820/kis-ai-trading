// AI 재량 판단 게이트: the pre-open AI's own buy record decides how much of its buying the server lets through.
// It reads the same 90-day feedback the model sees (src/feedback.ts). Rule-strategy signals and sells are not gated.
import type { Feedback } from './feedback.ts';

export const gateRules = {
  /** Fewer scored buys than this and the gate stays open: too little evidence either way. */
  minSample: 20,
  /** Buy quantities are halved when the 5-session average is negative and fewer than this share of buys went up. */
  reduceHitPct: 45,
  /** New buys stop when the 5-session average is at or below this and the hit rate under stopHitPct. */
  stopAvgPct: -2,
  stopHitPct: 35,
} as const;

export type GateStatus = 'insufficient' | 'ok' | 'reduced' | 'stopped';
export type AiGate = { status: GateStatus; sample: number; avg5dPct: number | null; hit5dPct: number | null; reason: string };

const label: Record<GateStatus, string> = {
  insufficient: 'AI 재량 매수 정상 (표본 부족)', ok: 'AI 재량 매수 정상', reduced: 'AI 재량 매수 축소 (수량 절반)', stopped: 'AI 재량 매수 정지',
};
/**
 * The gate from the feedback summary. Unfilled and held-back buys still count: they are measured from their limit
 * price, so a stopped AI keeps a record and the gate reopens by itself when its picks improve.
 */
export function aiGate(feedback: Feedback | null): AiGate {
  const b = feedback?.buy;
  const sample = Number(b?.measured5d ?? 0), avg = (b?.avg5dPct ?? null) as number | null, hit = (b?.hit5dPct ?? null) as number | null;
  let status: GateStatus = 'ok';
  if (sample < gateRules.minSample || avg === null || hit === null) status = 'insufficient';
  else if (avg <= gateRules.stopAvgPct && hit < gateRules.stopHitPct) status = 'stopped';
  else if (avg < 0 && hit < gateRules.reduceHitPct) status = 'reduced';
  const numbers = avg === null ? '최근 90일 채점된 매수 ' + sample + '건' :
    '최근 90일 매수 ' + sample + '건 · 5거래일 평균 ' + (avg > 0 ? '+' : '') + avg + '% · 오른 비율 ' + hit + '%';
  return { status, sample, avg5dPct: avg, hit5dPct: hit, reason: label[status] + ' · ' + numbers };
}

/** Applies the gate to priced picks. Sells pass; a reduced buy keeps at least one share; a stopped buy is kept but held. */
export function gatePicks<T extends { pick: { side: 'buy' | 'sell'; quantity: number } }>(picks: T[], gate: AiGate) {
  return picks.map((p) => {
    if (p.pick.side !== 'buy' || (gate.status !== 'reduced' && gate.status !== 'stopped')) return { ...p, gate: null as GateStatus | null };
    if (gate.status === 'stopped') return { ...p, gate: 'stopped' as GateStatus };
    return { ...p, pick: { ...p.pick, quantity: Math.max(1, Math.floor(p.pick.quantity / 2)) }, gate: 'reduced' as GateStatus };
  });
}

/** One line for the model when the gate is not open. */
export function gateInstruction(gate: AiGate) {
  if (gate.status === 'stopped') return '\naiGate는 최근 매수 판단 성과로 정한 서버 규칙이다. 지금은 신규 매수가 정지되어 매수를 골라도 주문되지 않고 기록만 남아 성과 채점에 쓰인다. 매수는 가장 확신하는 것만 고르고 매도는 평소대로 판단하라.';
  if (gate.status === 'reduced') return '\naiGate는 최근 매수 판단 성과로 정한 서버 규칙이다. 지금은 매수 수량이 절반으로 줄어든다. 근거가 약한 매수는 고르지 마라.';
  return '';
}
