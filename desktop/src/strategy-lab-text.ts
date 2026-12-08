// Rule sentences for the desktop 전략 만들기 screen, matching web/lab.js.
export type Operand = { value: number } | { ind: string; period?: number; k?: number };
export type Condition = { left: Operand; op: string; right: Operand };
export type RuleGroup = { all?: Condition[]; any?: Condition[] };
export type Rules = {
  version: 1; market: "KR" | "US"; entry: RuleGroup; exit: RuleGroup;
  stopLossPct?: number | null; takeProfitPct?: number | null; maxHoldDays?: number | null; positionPct?: number;
};
const num = (v: number) => v.toLocaleString("ko-KR", { maximumFractionDigits: 4 });
export function operandText(o: Operand): string {
  if ("value" in o) return num(o.value);
  const n = o.period;
  const names: Record<string, string> = {
    close: "종가", open: "시가", high: "고가", low: "저가", volume: "거래량", sma: n + "일 이동평균", ema: n + "일 지수이동평균",
    rsi: "RSI(" + n + ")", atr: "ATR(" + n + ")", volumeRatio: "거래량 배수(직전 " + n + "일 평균 대비)", highest: "직전 " + n + "일 최고가",
    lowest: "직전 " + n + "일 최저가", macd: "MACD", macdSignal: "MACD 시그널", macdHist: "MACD 히스토그램",
    bbUpper: "볼린저 상단(" + (o.period ?? 20) + "," + (o.k ?? 2) + ")", bbLower: "볼린저 하단(" + (o.period ?? 20) + "," + (o.k ?? 2) + ")",
  };
  return names[o.ind] ?? o.ind;
}
export function conditionText(c: Condition): string {
  const l = operandText(c.left), r = operandText(c.right);
  if (c.op === "crossAbove") return l + "이(가) " + r + "을(를) 위로 돌파";
  if (c.op === "crossBelow") return l + "이(가) " + r + "을(를) 아래로 돌파";
  return l + " " + ({ ">": ">", "<": "<", ">=": "≥", "<=": "≤" } as Record<string, string>)[c.op] + " " + r;
}
export function groupLines(g: RuleGroup | undefined): string[] {
  const all = g?.all ?? [], any = g?.any ?? [];
  const lines = all.map(conditionText);
  if (any.length) lines.push((all.length ? "그리고 다음 중 하나: " : "다음 중 하나: ") + any.map(conditionText).join(" · "));
  return lines;
}
export const pct = (v: number | null | undefined, d = 2) => (v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(d) + "%");
/** Evenly spaced samples for a compact bar chart of the equity curve. */
export function sample<T>(points: T[], count: number): T[] {
  if (points.length <= count) return points;
  return Array.from({ length: count }, (_, i) => points[Math.round((i * (points.length - 1)) / (count - 1))]);
}

// 전략 보관함 · 다음에 할 일 (stage 3), matching web/lab.js.
export type Next = { action: "signal" | "watch" | "retest" | "improve" | "drop" | "test"; text: string };
export type Recommend = { status: "active" | "demoted"; basket: string | null; demoteReason?: string | null; validatePct: number | null; holdPct: number | null; trades: number | null };
export const nextNames: Record<Next["action"], string> = { signal: "켜 볼 만함", watch: "지켜보기", retest: "다시 테스트", improve: "고치기", drop: "쓰지 않기", test: "테스트 먼저" };
export const isLowGrade = (letter: string | null | undefined) => letter === "D" || letter === "E" || letter === "F";
export const kindFilters = [["", "추천 + 내 전략"], ["recommended", "추천"], ["mine", "내 전략"]] as const;
export const gradeFilters = [["", "모든 신뢰도"], ["ab", "A·B"], ["c", "C"], ["low", "D 이하"], ["none", "백테스트 전"]] as const;
type Filterable = { kind?: "recommended" | "mine"; grade: string | null };
export function filterLibrary<T extends Filterable>(items: T[], kind: string, grade: string): T[] {
  const ok: Record<string, (i: T) => boolean> = {
    "": () => true, ab: (i) => i.grade === "A" || i.grade === "B", c: (i) => i.grade === "C", low: (i) => isLowGrade(i.grade), none: (i) => !i.grade,
  };
  return items.filter((i) => (!kind || i.kind === kind) && (ok[grade] ?? ok[""])(i));
}
export function recommendLine(r: Recommend | null | undefined): string {
  if (!r) return "";
  return (r.status === "demoted" ? "추천 해제" : "추천") + (r.basket ? " · " + r.basket : "") +
    (r.validatePct != null ? " · 검증 " + pct(r.validatePct) + " (보유 " + pct(r.holdPct) + ")" : "") + (r.trades != null ? " · " + r.trades + "회" : "");
}

// 채택 → 자동매매 (stage 4), matching web/lab.js adoptBlock.
export type Allocation = { mode: "auto" | "alert"; budgetPct: number; maxPositions: number };
export const modeNames: Record<Allocation["mode"], string> = { auto: "자동", alert: "알림" };
export function allocationLine(a: Allocation | null | undefined): string {
  return a ? "채택됨 · " + modeNames[a.mode] + " · 예산 " + Number(a.budgetPct) + "% · 동시 보유 최대 " + a.maxPositions + "종목" : "";
}
/** Budget and position count as the owner typed them, or the sentence that says what is wrong. */
export function adoptInput(mode: Allocation["mode"], budget: string, max: string): Allocation | string {
  const b = Number(budget), m = Number(max);
  if (!Number.isFinite(b) || b <= 0 || b > 100) return "전략 예산은 0% 초과 100% 이하로 정하세요.";
  if (!Number.isInteger(m) || m < 1 || m > 30) return "동시 보유 종목 수는 1~30개로 정하세요.";
  return { mode, budgetPct: b, maxPositions: m };
}
