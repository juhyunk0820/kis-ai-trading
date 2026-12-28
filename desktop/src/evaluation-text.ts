export const markets = { KR: "국내", US: "미국" };
export const kinds = { buy: "매수", sell: "매도", hold: "종목 보류", market_hold: "시장 보류", unselected: "미선정", invalid: "검증 제외" };
export const pageSize = 10;
type Market = keyof typeof markets;
type Kind = keyof typeof kinds;
type Side = "buy" | "sell";
type Value = number | null;
export type EvaluationFilter = { market?: Market; day?: string; kind?: Kind };
export type Decision = {
  id: string; market: Market; day: string; name: string; symbol: string | null; kind: Kind; side: Side | null;
  legacy: boolean; model: string | null; prompt: string | null; strategy: Value; decidedAt: string | null;
  reason: string | null; evidence: string[]; rank: Value; changePct: Value; closeDay: string | null;
  proposed: Value; allowed: Value; limit: Value; blocked: string | null; avg: Value; realized: Value;
  decisionRef?:string | null; executionIssue?:string | null; executionState?:keyof typeof linkage;
  order: { directed: boolean; status: string | null; receipt: boolean; filled: number; quantity: Value;
    observationRef?:string | null; observedAt?:string | null } | null;
  benchmark: string;
  levels: { h: number; day: string | null; state: string; stockPct: Value; indexPct: Value; relative: Value; mark: Value }[];
};
type Stats = {
  h: number; auto: number; accepted: number; filled: number; scored: number; marked: number; days: number;
  waiting: number; unscored: number; mean: Value; median: Value; mark: Value;
  marketHolds: number; holds: number; unselected: number; invalid: number; unlinked?:number; unconfirmed?:number;
};
export type EvaluationPage = {
  revision: string; stale: boolean; offset: number; total: number; asOf: string; formula: string;
  mode: "fixture" | "paper" | "live"; runCount: number; legacyRuns: number; invalidHolds: number;
  records: Decision[]; stats: Stats[];
  groups: { market: Market; side: Side; model: string; prompt: string; strategy: Value; strategyHash: string | null;
    from: string; to: string; stats: Stats[] }[];
  portfolio: { returnPct: Value; drawdownPct: Value; riskAdjusted: Value; days: number; reason: string | null;
    reviewed?: import("./nav-review").NavPage["period"] };
};

export function evaluationPath(filter: EvaluationFilter, offset = 0, revision?: string) {
  const query = ["offset=" + offset, "limit=" + pageSize];
  if (filter.market) query.push("market=" + filter.market);
  if (filter.kind) query.push("kind=" + filter.kind);
  if (filter.day) query.push("day=" + encodeURIComponent(filter.day));
  if (offset && revision) query.push("revision=" + encodeURIComponent(revision));
  return "/api/evaluations?" + query.join("&");
}
export const pct = (value: Value, points = false) => value == null || !Number.isFinite(value) ? "—" :
  (value > 0 ? "+" : "") + value.toFixed(2) + (points ? "%p" : "%");
export const money = (n: Value, market: Market) => n == null ? "—" :
  n.toLocaleString("ko-KR", { maximumFractionDigits: 4 }) + (market === "US" ? " USD" : "원");
export const decisionKind = (r: Decision) =>
  kinds[r.kind] + ((r.kind === "hold" || r.kind === "market_hold") && r.side ? " · " + kinds[r.side] : "");
export const decisionReason = (r: Decision) => r.reason?.trim() || (
  r.kind === "unselected" ? "모델에 전달됐지만 제안이나 명시적인 보류가 없었습니다." :
  r.kind === "invalid" ? "응답을 검증할 수 없어 집계에서 제외했습니다." : "판단 근거가 기록되지 않았습니다.");

const orderStates: Record<string,string> = {
  open:"접수", partial:"부분 체결", filled:"전량 체결", cancelled:"취소", rejected:"거절", not_sent:"미전송",
  uncertain:"전송 결과 확인 중", sending:"전송 중", intent:"의도 기록",
  pending:"승인 대기", dismissed:"제안 거절", accepted:"제안 승인",
};
const blocks: Record<string,string> = {
  unknown:"구매력 미확인", quantity:"주문 가능 수량 부족", budget:"공통 예산 초과",
  risk:"위험 검사 차단", reduced:"매수 수량 축소", stopped:"매수 중지",
};
const linkage = {
  unconfirmed:"주문 결과 미확정", unlinked:"주문 연결 미확인", unobserved:"주문 기록 없음",
  no_order:"주문 대상 아님", directed:"오너 개입 · 자동 집계 제외", awaiting:"처리 대기",
  rejected:"거절", accepted:"접수", partial:"부분 체결", filled:"전량 체결", cancelled:"취소",
};
export function execution(r: Decision) {
  const o = r.order;
  if (r.executionState === "unlinked" || r.executionState === "unconfirmed" ||
      (r.executionState === "unobserved" && !r.blocked)) return linkage[r.executionState];
  if (!o) return r.blocked ? blocks[r.blocked] ?? "실행 제한" : "연결된 주문 기록 없음";
  const state = !o.receipt && ["open","partial","filled"].includes(o.status ?? "") ? "접수 미확인" :
    o.status === "cancelled" && o.filled > 0 ? "잔량 취소" :
    orderStates[o.status ?? ""] ?? (r.executionState ? linkage[r.executionState] : "상태 미확인");
  return (o.directed ? "오너 개입 · 자동 집계 제외 · " : "") + state +
    (o.receipt ? " · 체결 " + o.filled + "/" + (o.quantity ?? "—") + "주" : "");
}
export const states: Record<string,string> = {
  scored:"산출 완료", observed:"관찰 전용", excluded:"집계 제외", calendar:"거래일 미확인", waiting:"기간 미도래",
  unknown_time:"판단 시각 미확인", late:"개장 후 판단", adjustment:"체결가와 수정주가의 비교 기준 미확인", missing_open:"시가 누락", missing_close:"종가 누락", missing_index:"지수 미확인",
};
export const sample = (s: Stats) => "초과 성과 " + pct(s.mean, true) + " · 중앙값 " + pct(s.median, true) +
  " · 산출 " + s.scored + "/" + s.auto + "건 · 판단일 " + s.days + "일";
