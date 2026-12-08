// Wording for the desktop 이벤트 캘린더 page, matching web/calendar.js. Self-contained so node --test can load it.
export type CalendarItem = { date: string; market: "KR" | "US" | null; kind: string; title: string; detail: string; time: string | null; symbol?: string };
export type Calendar = { from: string; to: string; today: string; items: CalendarItem[]; kinds: Record<string, string>; note: string };
export type MarketFilter = "all" | "KR" | "US";

const wd = ["일", "월", "화", "수", "목", "금", "토"];
export const addDays = (date: string, n: number) => new Date(Date.parse(date + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
export function dayLabel(date: string) {
  const d = new Date(date + "T00:00:00Z");
  return d.getUTCMonth() + 1 + "월 " + d.getUTCDate() + "일 (" + wd[d.getUTCDay()] + ")";
}
/** Items grouped by date, in order, after the market filter. Items without a market (app schedules) always show. */
export function groupByDate(items: CalendarItem[], market: MarketFilter): [string, CalendarItem[]][] {
  const out = new Map<string, CalendarItem[]>();
  for (const i of items) if (market === "all" || i.market == null || i.market === market) out.set(i.date, [...(out.get(i.date) ?? []), i]);
  return [...out];
}
export const marketTag = (m: CalendarItem["market"]) => (m === "KR" ? "국내 " : m === "US" ? "미국 " : "");
/** Which colour family a kind uses: closures red, changed hours and expiries amber, filings blue, app schedules neutral. */
export function kindTone(kind: string): "alert" | "warn" | "info" | "plain" {
  return kind === "holiday" || kind === "unknown" ? "alert" : kind === "short" || kind === "expiry" ? "warn" : kind === "disclosure" ? "info" : "plain";
}
