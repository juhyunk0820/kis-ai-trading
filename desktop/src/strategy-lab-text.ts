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
