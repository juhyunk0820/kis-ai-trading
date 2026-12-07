// Wording for the desktop 실전 비교 (전략 성적표) block, matching scoreBlock in web/lab.js.
export type ScoreStatus = "insufficient" | "ok" | "watch" | "stop";
export type ScoreData = {
  status: ScoreStatus; reason: string; horizon: 1 | 5 | 20; minSample: number;
  signals: { total: number; scored: number; avgPct: number | null; hitPct: number | null; avg1dPct: number | null; avg5dPct: number | null; avg20dPct: number | null };
  decisions: { adopted: number; rejected: number; expired: number; open: number; adoptRatePct: number | null; reasons: { label: string; pct: number }[];
    adoptedAvgPct: number | null; rejectedAvgPct: number | null };
  fills: { orders: number; filledPct: number | null; slippagePct: number | null };
  expected: { symbol: string; grade: string | null; trades: number; winRatePct: number | null; avgTradePct: number | null; p5Pct: number | null; p25Pct: number | null } | null;
};
export type ScoreCard = { version: number; day: string; status: ScoreStatus; data: ScoreData };
export const scoreNames: Record<ScoreStatus, string> = { insufficient: "표본 부족", ok: "정상", watch: "주의", stop: "정지 기준" };

const pct = (v: number | null | undefined) => (v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(2) + "%");
const rate = (v: number | null | undefined) => (v == null ? "—" : (Math.round(v * 10) / 10).toString() + "%");

export function scoreKpis(d: ScoreData): [string, string, number | null][] {
  return [["채점한 매수 시그널", d.signals.scored + "/" + d.minSample + "건", null], ["평균 수익", pct(d.signals.avgPct), d.signals.avgPct],
    ["적중률", rate(d.signals.hitPct), null], ["채택률", rate(d.decisions.adoptRatePct), null], ["체결률", rate(d.fills.filledPct), null],
    ["지정가 대비 체결", pct(d.fills.slippagePct), null]];
}
/** 항목 · 실전 시그널 · 백테스트 기대. */
export function compareRows(d: ScoreData): [string, string, string][] {
  const e = d.expected;
  return [
    ["평균 수익(매수)", pct(d.signals.avgPct), e ? pct(e.avgTradePct) + " / 거래" : "—"],
    ["적중률·승률", rate(d.signals.hitPct), e ? rate(e.winRatePct) : "—"],
    ["같은 표본의 하위 5% · 25%", "—", e?.p5Pct != null ? pct(e.p5Pct) + " · " + pct(e.p25Pct) : "표본 " + d.minSample + "건부터"],
    ["1 · 5 · 20거래일 평균", [d.signals.avg1dPct, d.signals.avg5dPct, d.signals.avg20dPct].map(pct).join(" · "),
      e ? e.symbol + " · 등급 " + (e.grade ?? "—") + " · " + e.trades + "거래" : "백테스트 없음"],
  ];
}
export function decisionLine(d: ScoreData) {
  const k = d.decisions;
  return "채택 " + k.adopted + " · 거절 " + k.rejected + " · 만료 " + k.expired + " · 대기 " + k.open +
    (k.adoptedAvgPct != null || k.rejectedAvgPct != null ? " · 채택한 것 " + pct(k.adoptedAvgPct) + ", 거절한 것 " + pct(k.rejectedAvgPct) : "") +
    (k.reasons.length ? "\n거절 이유 " + k.reasons.map((r) => r.label + " " + Math.round(r.pct) + "%").join(" · ") : "");
}
