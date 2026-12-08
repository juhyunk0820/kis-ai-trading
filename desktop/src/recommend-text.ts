// Wording for the desktop 추천 전략 page, matching web/recommend.js. Self-contained so node --test can load it.
export type Part = { returnPct: number; maxDrawdownPct: number; trades: number; winRatePct: number | null };
export type Result = {
  from: string; split: string; to: string; symbols: number; trades: number; train: Part; validate: Part; hold: { train: Part; validate: Part };
  ratio: { strategy: number; hold: number }; checks: { label: string; pass: boolean; detail: string }[]; passed: boolean; equity: { day: string; s: number; h: number }[];
};
export type Since = { since: string; trades: number; winRatePct: number | null; returnPct: number; holdPct: number };
export type Recommended = {
  key: string; basketLabel: string; strategyId: string; name: string; strategyStatus: string; status: "active" | "demoted"; promotedAt: string; demotedAt: string | null;
  demoteReason: string | null; entry: string; filter: string; exit: string; result: Result | null; since: Since | null;
};
export type RunSummary = { baskets: { id: string; label: string; symbols: number; tested: number; passed: number }[] };
export type RecommendedList = { active: Recommended[]; demoted: Recommended[]; lastRun: { day: string; summary: RunSummary } | null;
  waiting: { id: string; label: string; ready: number; need: number }[]; note: string };

export const pct = (v: number | null | undefined) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%");
export const shortName = (name: string) => name.replace(/^\[추천\] /, "");
export function runLine(d: RecommendedList) {
  if (!d.lastRun) return "아직 검증하지 않았습니다. 주 1회 자동으로 돌고, \"지금 검증\"으로 바로 돌릴 수 있습니다.";
  return "마지막 검증 " + d.lastRun.day + " 마감 기준 · " + d.lastRun.summary.baskets.map((b) => b.label + " " + b.symbols + "종목, " + b.tested + "개 조합 중 " + b.passed + "개 통과").join(" · ");
}
export function waitingLine(d: RecommendedList) {
  return d.waiting.length ? d.waiting.map((w) => w.label + ": 3년치 일봉이 있는 종목 " + w.ready + "/" + w.need).join(" · ") + ". 과거 일봉을 채우는 중이라 이 묶음은 아직 검증하지 않습니다." : "";
}
/** The four headline numbers of a card: [label, value, sub]. */
export function numbers(r: Recommended): [string, number | null, string][] {
  const x = r.result, s = r.since;
  if (!x) return [];
  return [["학습 구간", x.train.returnPct, "보유 " + pct(x.hold.train.returnPct)], ["검증 구간", x.validate.returnPct, "보유 " + pct(x.hold.validate.returnPct)],
    ["검증 최대 낙폭", x.validate.maxDrawdownPct, "보유 " + pct(x.hold.validate.maxDrawdownPct)],
    ["추천 뒤 실제", s ? s.returnPct : null, s ? "보유 " + pct(s.holdPct) + " · " + s.trades + "회" : "다음 주 검증부터"]];
}
export function nextStep(r: Recommended) {
  if (r.status === "demoted") return "강등된 전략입니다. 시그널이 켜져 있었다면 일시정지했습니다.";
  if (r.strategyStatus === "signal") return "시그널이 켜져 있습니다. 시그널 화면의 내 전략 탭에서 판단하세요.";
  return "다음에 할 일: 전략 만들기에서 열어 관심 종목으로 백테스트해 보고, 괜찮으면 시그널로 켜세요.";
}
