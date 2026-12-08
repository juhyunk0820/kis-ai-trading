// Wording for the desktop 관심종목 page, matching web/watchlist.js. Self-contained so node --test can load it.
export type AlertKind = "price_above" | "price_below" | "change_up" | "change_down" | "signal";
export type WatchAlert = { id: string; kind: AlertKind; value: number | null; active: boolean; lastFiredDay: string | null; text: string };
export type WatchItem = {
  market: "KR" | "US"; symbol: string; name: string; exchange: string | null; note: string; addedAt: string;
  day: string | null; close: number | null; change1: number | null; change20: number | null; stale: boolean; held: boolean;
  signals: { kind: string; label: string; side: "buy" | "sell"; day: string }[]; alerts: WatchAlert[];
};
export type WatchList = { items: WatchItem[]; limit: number; note: string };

export const alertOptions: readonly (readonly [AlertKind, string])[] = [
  ["price_above", "종가 이상"], ["price_below", "종가 이하"], ["change_up", "하루 상승률 %"], ["change_down", "하루 하락률 %"], ["signal", "시장 신호"],
];
export const pct = (v: number | null | undefined) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%");
export function price(market: "KR" | "US", v: number | null) {
  if (v == null) return "—";
  return market === "KR" ? Math.round(v).toLocaleString("ko-KR") + "원" : "$" + Number(v).toFixed(2);
}
/** The value typed for an alert, or a sentence saying what is wrong. Signal alerts take none. */
export function alertValue(kind: AlertKind, raw: string): number | null | string {
  if (kind === "signal") return null;
  const v = Number(raw.replaceAll(",", "").trim());
  if (!raw.trim() || !Number.isFinite(v) || v <= 0) return "기준값을 0보다 큰 숫자로 넣으세요.";
  if ((kind === "change_up" || kind === "change_down") && v > 50) return "등락률 기준은 50% 이하로 정하세요.";
  return v;
}
export function alertState(a: WatchAlert) {
  return (a.lastFiredDay ? "울림 " + a.lastFiredDay : "대기") + (a.active ? "" : " · 꺼짐");
}
export const signalChip = (s: WatchItem["signals"][number]) => s.label + " · " + s.day.slice(5);
export const staleNote = "최근 마감 일봉을 아직 받지 못했습니다. 관심종목은 먼저 수집합니다.";
