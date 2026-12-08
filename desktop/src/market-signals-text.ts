// Wording for the desktop 시장 신호 · 신호 성적표 tabs, matching web/signals.js.
// Self-contained (no imports) so node --test can load it directly.
const num = (v: number | null | undefined, digits = 2) => (v == null ? "—" : Number(v).toLocaleString("ko-KR", { maximumFractionDigits: digits }));
const signed = (v: number | null | undefined) => (v == null ? "—" : (Number(v) > 0 ? "+" : "") + Number(v).toFixed(2) + "%");

export type Check = { label: string; value: number; op: string; refLabel: string; ref: number; pass: boolean };
export type MarketSignal = { symbol: string; name: string; kind: string; label: string; side: "buy" | "sell"; close: number; checks: Check[]; held: boolean };
export type SignalDay = { market: "KR" | "US"; day: string | null; counts: Record<string, number>; items: MarketSignal[]; timing: string; note: string };
export type KindScore = {
  kind: string; label: string; side: "buy" | "sell"; about: string; count: number; symbols: number;
  n: [number, number, number]; avg: [number | null, number | null, number | null]; hit5: number | null; bench5: number | null; excess5: number | null; verdict: string;
};
export type Scorecard = { market: "KR" | "US"; period: string; from: string; to: string; kinds: KindScore[]; note: string };
export const periods = [["3m", "최근 3개월"], ["1y", "1년"], ["3y", "3년"], ["5y", "5년"]] as const;

const value = (v: number) => num(v, Math.abs(v) >= 1000 ? 0 : 2);
/** "종가 99,007 > 직전 20일 최고가 91,593 ✓" */
export function checkText(k: Check) {
  return k.label + " " + value(k.value) + " " + k.op + " " + k.refLabel + " " + value(k.ref) + (k.pass ? " ✓" : "");
}
export const pointText = (v: number | null | undefined) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%p");
export const hitText = (v: number | null | undefined) => (v == null ? "—" : Number(v).toFixed(0) + "%");
/** One-line track record shown on each signal group: "5일 뒤 평균 +0.29% · 지수 대비 +0.39%p · 적중 54% · 71건". */
export function recordText(k: KindScore | undefined) {
  if (!k || !k.n[1]) return "성적 집계 전";
  return "5일 뒤 평균 " + signed(k.avg[1]) + " · 지수 대비 " + pointText(k.excess5) + " · 적중 " + hitText(k.hit5) + " · " + num(k.n[1], 0) + "건";
}
/** Items grouped by signal kind in the server's order; holdings already come first. */
export function groupByKind(items: MarketSignal[]) {
  const groups = new Map<string, MarketSignal[]>();
  for (const x of items) { const g = groups.get(x.kind); if (g) g.push(x); else groups.set(x.kind, [x]); }
  return [...groups];
}
