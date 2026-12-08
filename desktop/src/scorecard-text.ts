// Wording for the desktop 실전 비교 (전략 성적표) block, matching scoreBlock in web/lab.js.
export type ScoreStatus = "insufficient" | "ok" | "watch" | "stop";
export type ScoreData = {
  status: ScoreStatus; reason: string; horizon: 1 | 5 | 20; minSample: number;
  signals: { total: number; scored: number; avgPct: number | null; hitPct: number | null; avg1dPct: number | null; avg5dPct: number | null; avg20dPct: number | null };
  decisions: { adopted: number; rejected: number; expired: number; open: number; adoptRatePct: number | null; reasons: { label: string; pct: number }[];
    adoptedAvgPct: number | null; rejectedAvgPct: number | null };
  fills: { orders: number; filledPct: number | null; slippagePct: number | null };
  path?: ScorePoint[];
  expected: { symbol: string; grade: string | null; trades: number; winRatePct: number | null; avgTradePct: number | null; p5Pct: number | null; p25Pct: number | null } | null;
};
export type ScorePoint = { n: number; day: string | null; avgPct: number; p5Pct: number | null; p25Pct: number | null; p50Pct: number | null };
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

// 주간 리뷰 proposals, matching proposalBlock in web/lab.js.
export type Bt = { grade: string; score: number; totalReturnPct: number; maxDrawdownPct: number; winRatePct: number | null; trades: number };
export type Proposal = { id: string; week: string; baseVersion: number; trigger: "schedule" | "owner"; model: string; changes: string[]; rationale: string;
  symbol: string; current: Bt; proposed: Bt; status: "pending" | "approved" | "rejected" | "stale"; newVersion: number | null };
export const proposalNames: Record<Proposal["status"], string> = { pending: "승인 대기", approved: "승인됨", rejected: "거절", stale: "지난 제안" };
export function proposalTitle(p: Proposal) {
  return p.week + " · v" + p.baseVersion + " 수정안 · " + (p.trigger === "owner" ? "직접 요청" : "정기 리뷰") + " · " + (p.model === "example" ? "예시 규칙" : p.model);
}
/** 항목 · 현재 · 수정안, same symbol and costs. */
export function proposalRows(p: Proposal): [string, string, string, number | null, number | null][] {
  const c = p.current, n = p.proposed;
  return [
    ["등급", c.grade + " (" + c.score + ")", n.grade + " (" + n.score + ")", null, null],
    ["총수익률", pct(c.totalReturnPct), pct(n.totalReturnPct), c.totalReturnPct, n.totalReturnPct],
    ["최대 낙폭", pct(c.maxDrawdownPct), pct(n.maxDrawdownPct), null, null],
    ["승률", rate(c.winRatePct), rate(n.winRatePct), null, null],
    ["매매 횟수", c.trades + "회", n.trades + "회", null, null],
  ];
}

/**
 * 누적 비교 geometry for a view of the given height (top = 0), matching pathChart in web/lab.js: one column per point
 * with the backtest 5~50% range as a band, the 25% mark, and the running live average.
 */
export function pathColumns(path: ScorePoint[] | undefined, height: number) {
  if (!path || path.length < 2) return null;
  const values = path.flatMap((p) => [p.avgPct, p.p5Pct, p.p50Pct]).filter((v): v is number => v != null).concat(0);
  let min = Math.min(...values), max = Math.max(...values);
  const pad = (max - min || 1) * 0.08; min -= pad; max += pad;
  const y = (v: number) => Math.round((height - ((v - min) / (max - min)) * height) * 10) / 10;
  const last = path[path.length - 1];
  return {
    zeroY: y(0),
    columns: path.map((p) => ({
      n: p.n, liveY: y(p.avgPct),
      band: p.p5Pct != null && p.p50Pct != null ? { top: y(p.p50Pct), height: Math.max(1, y(p.p5Pct) - y(p.p50Pct)) } : null,
      p25Y: p.p25Pct != null ? y(p.p25Pct) : null,
    })),
    first: path[0].n + "건째" + (path[0].day ? " · " + path[0].day : ""),
    last: last.n + "건째" + (last.day ? " · " + last.day : ""),
    summary: "시그널 " + last.n + "건 누적 평균 " + pct(last.avgPct) + (last.p5Pct != null ? " · 백테스트 같은 표본 하위 5% " + pct(last.p5Pct) + " · 중앙 " + pct(last.p50Pct) : ""),
  };
}
