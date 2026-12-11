// 경위·판단 재현·데이터 지도 화면(웹 web/lineage.js와 같은 내용)에서 쓰는 순수 계산. 테스트: desktop/test/lineage.test.mjs.

export const pathKinds = ["order", "candidate", "proposal", "intent", "signal"];
export const replayKinds = ["order", "candidate", "proposal", "signal"];
export const kindName: Record<string, string> = { order: "주문", candidate: "후보", proposal: "제안", intent: "매매 의도", signal: "시그널", strategy: "전략", stock: "종목",
  report: "보고서", news: "뉴스", disclosure: "공시", journal: "매매 일지", event: "알림", chat: "AX 대화" };
const refPattern = /\b(?:order|candidate|proposal|intent|signal|strategy|stock|report|news|disclosure|journal|event|chat):[A-Za-z0-9._:-]*[A-Za-z0-9]/g;

/** Refs written in an answer, in order, without repeats. */
export function refsIn(text: string | null | undefined): string[] {
  return [...new Set(String(text ?? "").match(refPattern) ?? [])];
}
export const refKind = (ref: string) => ref.split(":")[0];
/** The API path that opens a ref: the order path, a one-glance view, or the record itself. */
export function refPath(ref: string, mode: "path" | "replay" = "path"): string {
  const kind = refKind(ref), q = encodeURIComponent(ref);
  if (mode === "replay" && replayKinds.includes(kind)) return "/api/semantic/replay?ref=" + q;
  if (pathKinds.includes(kind)) return "/api/semantic/lineage?ref=" + q;
  if (kind === "stock") { const [, m, s] = ref.split(":"); return "/api/semantic/symbol?market=" + m + "&symbol=" + encodeURIComponent(s ?? ""); }
  if (kind === "strategy") return "/api/semantic/strategy?id=" + encodeURIComponent(ref.slice("strategy:".length));
  return "/api/semantic/entity?ref=" + q;
}
/** Dot colour group of a lineage step: alerts and journal lines are quieter than the main path. */
export const stepTone = (step: string) => (step.startsWith("알림") ? "event" : step.startsWith("일지") ? "journal" : "main");
export const signed = (n: number) => (n > 0 ? "+" : "") + n + "%";
export const outcomeText = (o: { horizonDays: number; returnPct: number }[]) => o.map((x) => x.horizonDays + "거래일 뒤 " + signed(x.returnPct)).join(" · ");
export const counts = (rows: { status: string; n: number }[] | null | undefined) => (rows?.length ? rows.map((r) => r.status + " " + r.n).join(" · ") : "없음");
/** Seoul wall time for a step. */
export const stamp = (v: string | null | undefined) => v ? new Intl.DateTimeFormat("ko-KR", { year: "2-digit", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul" }).format(new Date(v)) : "시각 없음";
