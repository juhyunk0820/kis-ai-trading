// Wording for the desktop 시그널 screen, matching web/signals.js.
export type Evidence = { label: string; value: number };
export type Signal = {
  id: string; strategyName: string; version: number; market: "KR" | "US"; symbol: string; name: string; side: "buy" | "sell"; barDay: string;
  referencePrice: number; quantity: number; limitPrice: number; tradingDate: string; reason: string; evidence: Evidence[] | null; status: string;
  expiresAt: string; decision: "adopt" | "reject" | null; reasonCode: string | null; note: string | null; decidedQuantity: number | null; decidedPrice: number | null;
  orderStatus: string | null; grade: string | null; testReturnPct: string | number | null; testDrawdownPct: string | number | null;
  outcomes: Record<string, number> | null; risk: { label: string; date?: string }[] | null;
  checks?: SignalCheck[] | null; intentId?: string | null; intentMode?: "auto" | "alert" | null; intentStatus?: string | null; intentNote?: string | null;
};
export type SignalCheck = { label: string; value: number | null; target: number | null; pass: boolean };
// 채택 전략의 매매 의도: the router (AX) turns it into a candidate (자동) or a proposal card (알림), or holds it with a note.
const intentNames: Record<string, string> = { new: "처리 대기", routed: "주문 후보로 보냄", proposed: "제안 카드로 올림", held: "보류", expired: "만료", cancelled: "채택 해제로 취소" };
export function intentLine(x: Pick<Signal, "intentMode" | "intentStatus" | "intentNote">) {
  if (!x.intentMode) return "";
  return "채택 전략(" + (x.intentMode === "auto" ? "자동" : "알림") + ") · " + (intentNames[x.intentStatus ?? ""] ?? x.intentStatus ?? "") + (x.intentNote ? " · " + x.intentNote : "");
}
/** The router owns the signal while its intent is waiting, sent or proposed; the owner decides by hand only when it was held or has lapsed. */
export const routerOwns = (x: Pick<Signal, "intentMode" | "intentStatus">) => !!x.intentMode && ["new", "routed", "proposed"].includes(x.intentStatus ?? "");
export function checksText(list: SignalCheck[] | null | undefined) {
  return (list ?? []).map((k) => (k.pass ? "✓ " : "✗ ") + k.label + (k.value == null ? "" : " (" + num(k.value, Math.abs(k.value) >= 1000 ? 0 : 2) +
    (k.target == null ? "" : " / " + num(k.target, Math.abs(k.target) >= 1000 ? 0 : 2)) + ")")).join(" · ");
}
export const tabs = [["market", "시장 신호"], ["score", "신호 성적표"], ["today", "내 전략 · 판단 대기"], ["pending", "실행 대기"], ["history", "지난 시그널"]] as const;
export const rejectReasons: Record<string, string> = { price: "비싸서", evidence: "근거 부족", weight: "비중 초과", other: "다른 이유" };
export const statusNames: Record<string, string> = { open: "판단 대기", adopted: "채택", rejected: "거절", expired: "만료" };
const orderNames: Record<string, string> = { not_sent: "장 시작 대기", sending: "전송 중", open: "접수", partial: "부분 체결", filled: "체결", cancelled: "취소", canceled: "취소", rejected: "거절", uncertain: "확인 중", unknown: "최종 상태 확인 필요" };
export const num = (v: number | string | null | undefined, digits = 2) => (v == null || v === "" ? "—" : Number(v).toLocaleString("ko-KR", { maximumFractionDigits: digits }));
export const signed = (v: number | string | null | undefined) => (v == null || v === "" ? "—" : (Number(v) > 0 ? "+" : "") + Number(v).toFixed(2) + "%");
export const unit = (market: string) => (market === "KR" ? "원" : " USD");
export const money = (v: number, market: string) => num(v, market === "KR" ? 0 : 2) + unit(market);
export function evidenceText(e: Evidence[] | null | undefined) {
  return (e ?? []).map((x) => x.label + " " + num(x.value, Math.abs(x.value) >= 1000 ? 0 : 2)).join(" · ");
}
export function gradeText(x: Pick<Signal, "grade" | "testReturnPct" | "testDrawdownPct">) {
  return x.grade ? "검증 " + x.grade + " · " + signed(x.testReturnPct) + " · 낙폭 " + signed(x.testDrawdownPct) : "검증 결과 없음";
}
export function decisionText(x: Signal) {
  let text = statusNames[x.status] ?? x.status;
  if (x.decision === "adopt") text += " · " + num(x.decidedQuantity, 0) + "주 @ " + money(Number(x.decidedPrice), x.market) + " · 주문 " + (x.orderStatus ? orderNames[x.orderStatus] ?? x.orderStatus : "후보 등록");
  if (x.decision === "reject") text += " · " + (rejectReasons[x.reasonCode ?? ""] ?? "") + (x.note ? " · " + x.note : "");
  return text;
}
export function outcomeParts(o: Signal["outcomes"]): { label: string; value: number | null }[] | null {
  return o ? [1, 5, 20].map((h) => ({ label: h + "일", value: o[h] ?? null })) : null;
}
/** Codes typed by the owner: comma or space separated, upper-cased, de-duplicated, at most 30. */
export function parseSymbols(text: string) {
  return [...new Set(text.split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean))].slice(0, 30);
}
