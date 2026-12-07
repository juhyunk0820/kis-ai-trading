// Wording for the desktop 재무 체력 block, matching healthMarkup in web/market.js.

export type HealthYear = { year: number; revenue: number | null; operatingIncome: number | null; netIncome: number | null; assets: number | null; liabilities: number | null; equity: number | null };
export type HealthCheck = { group: string; label: string; state: "pass" | "warn" | "fail" | "na"; value: string; rule: string };
export type Health = {
  statements: { unit: "KRW" | "USD"; source: string; basis: string; years: HealthYear[] } | null;
  health: { score: number | null; groups: { group: string; score: number | null }[]; checks: HealthCheck[] } | null;
  fetchedAt: string | null; notice: string | null; note: string;
};
export const marks = { pass: "✓", warn: "△", fail: "✕", na: "–" } as const;

/** 억원/조원 for won, compact Korean dollars otherwise. */
export function bigMoney(v: number | null | undefined, unit: "KRW" | "USD") {
  if (v == null) return "—";
  if (unit !== "KRW") { // same as usd() in gurus-text.ts; text modules stay import-free for node --test
    const a = Math.abs(v), [u, div] = a >= 1e12 ? ["조", 1e12] : a >= 1e8 ? ["억", 1e8] : a >= 1e4 ? ["만", 1e4] : ["", 1];
    return String(Math.round((v / (div as number)) * 10) / 10) + u + " 달러";
  }
  const e = v / 1e8;
  return (Math.abs(e) >= 10000 ? (e / 10000).toLocaleString("ko-KR", { maximumFractionDigits: 1 }) + "조" : e.toLocaleString("ko-KR", { maximumFractionDigits: 0 }) + "억") + "원";
}
export function grade(score: number | null | undefined): "good" | "mid" | "low" | null {
  return score == null ? null : score >= 70 ? "good" : score >= 40 ? "mid" : "low";
}
export function yearCells(y: HealthYear, unit: "KRW" | "USD") {
  return [String(y.year), ...[y.revenue, y.operatingIncome, y.netIncome, y.assets, y.liabilities, y.equity].map((v) => bigMoney(v, unit))];
}
export const yearHeads = ["사업연도", "매출", "영업이익", "순이익", "자산", "부채", "자본"];
