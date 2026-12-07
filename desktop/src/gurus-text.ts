// Wording for the desktop 구루 포트폴리오 screen, matching web/gurus.js.
export type Change = "new" | "added" | "reduced" | "same" | "sold" | "unknown";
export type Holding = { cusip: string; ticker: string | null; issuer: string; putCall: string; shares: number; value: number; weightPct: number; change: Change; changePct: number | null; mine: boolean };
export type GuruCard = { id: string; name: string; manager: string; group: "investor" | "company" | "fund"; error: string | null; period: string | null; filed: string | null; totalValue: number | null; positions: number | null; stale: boolean };
export type CommonPick = { cusip: string; issuer: string; ticker: string | null; holders: number; value: number; names: string[]; mine: boolean };
export const groups = [["investor", "유명 투자자"], ["company", "유명인 관련 회사·재단"], ["fund", "연기금·국부펀드"]] as const;
export const filters = [["all", "보유 종목"], ["new", "신규 편입"], ["sold", "전량 매도"], ["added", "비중 확대"], ["reduced", "비중 축소"]] as const;
export type Filter = (typeof filters)[number][0];
const names: Record<Change, string> = { new: "신규 편입", added: "비중 확대", reduced: "비중 축소", sold: "전량 매도", same: "유지", unknown: "" };

/** Korean compact dollars: 1.5억 달러, 8280만 달러. */
export function usd(v: number | null | undefined) {
  if (v == null) return "—";
  const a = Math.abs(v);
  const [unit, div] = a >= 1e12 ? ["조", 1e12] : a >= 1e8 ? ["억", 1e8] : a >= 1e4 ? ["만", 1e4] : ["", 1];
  return String(Math.round((v / div) * 10) / 10) + unit + " 달러"; // no digit grouping, like Intl compact on the web
}
export function changeText(h: Pick<Holding, "change" | "changePct">) {
  if ((h.change === "added" || h.change === "reduced") && h.changePct != null) return names[h.change] + " " + (h.changePct > 0 ? "+" : "") + h.changePct.toFixed(0) + "%";
  return names[h.change];
}
export function filterRows(rows: Holding[], f: Filter) {
  return rows.filter((h) => (f === "all" ? h.change !== "sold" : h.change === f));
}
