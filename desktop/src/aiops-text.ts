// AI 운영 화면(웹 web/aiops.js와 같은 내용)에서 쓰는 순수 계산. 테스트: desktop/test/aiops.test.mjs.

export const traceName: Record<string, string> = { "ax.chat": "AX 대화", "preopen.plan": "장전 판단", report: "보고서", weekly_review: "주간 리뷰",
  strategy_rules: "전략 변환", backtest_commentary: "백테스트 해설", mcp: "외부 AI 연결" };
export const taskName: Record<string, string> = { session_candidates: "장전 판단", ax_answer: "총괄 AI (AX 대화)", portfolio_report: "보고서", weekly_review: "주간 리뷰",
  strategy_rules: "전략 변환", backtest_commentary: "백테스트 해설", kb_embed: "지식 색인", kb_query: "지식 검색" };
export const kbKinds: ReadonlyArray<readonly [string, string]> = [["report", "보고서"], ["news", "뉴스"], ["disclosure", "공시"], ["journal", "매매 일지"], ["chat", "지난 AX 대화"]];

export type UsageRow = { day: string; role: string; calls: number; errors: number; inputTokens: number; outputTokens: number; costUsd: number | null; unpriced: number };

export const num = (n: number | null | undefined) => Number(n || 0).toLocaleString("ko-KR");
export const usd = (n: number | null | undefined) => (n == null ? "단가 미등록" : "$" + (n < 0.01 ? Number(n).toFixed(4) : Number(n).toFixed(2)));
export const sec = (ms: number | null | undefined) => (ms == null ? "—" : (ms / 1000).toFixed(1) + "초");
export const size = (n: number | null | undefined) => {
  const v = Number(n || 0);
  return v >= 1073741824 ? (v / 1073741824).toFixed(1) + "GB" : (v / 1048576).toFixed(1) + "MB";
};
/** prompt_versions id "task@hash12" → first 7 of the hash. */
export const shortVersion = (id: string | null | undefined) => (id ? id.split("@")[1]?.slice(0, 7) ?? id : "—");
/** Seoul calendar day (YYYY-MM-DD) of a moment. */
export const seoulDay = (d: Date = new Date()) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

/** Today's totals from usage rows (Seoul days). Cost is null when no call of the day had a price. */
export function todayTotals(rows: UsageRow[], now: Date = new Date()) {
  const today = seoulDay(now), yesterday = seoulDay(new Date(now.getTime() - 86400_000));
  const of = (day: string) => rows.filter((r) => r.day === day);
  const sum = (list: UsageRow[], k: "calls" | "errors" | "unpriced" | "costUsd") => list.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const t = of(today);
  return { calls: sum(t, "calls"), errors: sum(t, "errors"), unpriced: sum(t, "unpriced"), cost: t.some((r) => r.costUsd != null) ? sum(t, "costUsd") : null,
    yesterdayCalls: sum(of(yesterday), "calls") };
}
/** Seven bars, oldest first, ending today. Uses cost when any day has a price, else calls. `pct` is 0-100 of the largest. */
export function sevenDays(rows: UsageRow[], now: Date = new Date()) {
  const days = Array.from({ length: 7 }, (_, i) => seoulDay(new Date(now.getTime() - (6 - i) * 86400_000)));
  const bars = days.map((d) => {
    const list = rows.filter((r) => r.day === d);
    return { day: d, calls: list.reduce((a, r) => a + r.calls, 0), cost: list.some((r) => r.costUsd != null) ? list.reduce((a, r) => a + (r.costUsd ?? 0), 0) : null };
  });
  const byCost = bars.some((b) => b.cost);
  const value = (b: (typeof bars)[number]) => (byCost ? b.cost ?? 0 : b.calls);
  const max = Math.max(...bars.map(value), byCost ? 0.0001 : 1);
  const today = days[6];
  return { byCost, bars: bars.map((b) => ({ ...b, label: b.day === today ? "오늘" : b.day.slice(5).replace("-", "/"), text: byCost ? (b.cost == null ? "—" : usd(b.cost)) : num(b.calls),
    pct: Math.round((value(b) / max) * 100) })) };
}
/** Lines removed from `before` and added in `after` (order kept, blank lines skipped). */
export function lineDiff(before: string | null | undefined, after: string | null | undefined) {
  const a = (before ?? "").split("\n"), b = (after ?? "").split("\n");
  const had = new Set(a), has = new Set(b);
  return [...a.filter((l) => !has.has(l) && l.trim()).map((text) => ({ kind: "del" as const, text })),
    ...b.filter((l) => !had.has(l) && l.trim()).map((text) => ({ kind: "add" as const, text }))];
}
/** "2026-12-11 08:30" (Seoul wall time) → ISO with +09:00, or null when empty; undefined when unreadable. */
export function seoulInput(text: string): string | null | undefined {
  const t = text.trim();
  if (!t) return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(t);
  if (!m) return undefined;
  return m[1] + "T" + (m[2] ?? "23").padStart(2, "0") + ":" + (m[3] ?? "59") + ":00+09:00";
}
