import { groups, integratedTabs, ownerIds, selectFocus, type Focus } from "../../web/desk-core.js";
import { deskRows } from "../../web/desk-model.js";
import type { Candidate, Holding, Order, Snapshot } from "./connection";
import type { EvaluationFilter } from "./evaluation-text";

// Native page labels remain stable for AX shortcuts. The shared web module
// supplies order, groups and access rules for both clients.
export const pageKey = {
  "AI 판단 평가": "evaluations", "공지사항": "notices", "운영 점검": "checks",
  "운용 데스크": "home", "시그널": "signals", "추천 전략": "recommended", "전략 만들기": "lab", "전략 보관함": "library", "전략 설정": "strategy",
  "시장·후보": "markets", "포트폴리오": "portfolio", "보유 자산": "assets", "거래 일지": "journal", "AX·보고서": "ax", "운영·계좌": "account",
  "구루 포트폴리오": "gurus", "공시 보드": "disclosures", "관심종목": "watchlist", "이벤트 캘린더": "calendar", "AI 운영": "aiops",
} as const;
export type Page = keyof typeof pageKey;
const labels = Object.keys(pageKey) as Page[];
const byId = new Map<string, Page>(labels.map(label => [pageKey[label], label]));
export const ownerPages = new Set(labels.filter(label => ownerIds.includes(pageKey[label])));
export const menuGroups: ReadonlyArray<readonly [string, readonly Page[]]> = groups.map(
  ([title, ids]) => [title, ids.map(id => byId.get(id)).filter((label): label is Page => label !== undefined)],
);
export const groupOfPage = (page: Page) => menuGroups.find(([, items]) => items.includes(page))?.[0];

// Extra destinations are alternate views of the same native page. Use the
// shared visibility rules before mounting the page or accepting a deep link.
const aliases = {
  judgments: "AI 판단 평가", statements: "AI 판단 평가", aiPerformance: "AI 판단 평가",
  compare: "포트폴리오", profitCalendar: "포트폴리오",
  reports: "AX·보고서", evidence: "AX·보고서", preview: "AX·보고서",
} as const satisfies Record<string, Page>;
export type Destination = typeof pageKey[Page] | keyof typeof aliases;
const titles: Partial<Record<Destination,string>> = {
  judgments:"판단 추적", evaluations:"성과 집계", statements:"일별 명세", aiPerformance:"AI 성과",
  portfolio:"성과 분석", compare:"종목 비교", profitCalendar:"손익 캘린더",
  ax:"대화", reports:"보고서 보관함", evidence:"근거 추적", preview:"보고서 미리보기",
};
export function nativeTabs(owner:boolean, mode:string) {
  return integratedTabs(owner,mode).map(([group,keys],index) => ({
    group, index,
    tabs:keys.flatMap(key => {
      const page = byId.get(key) ?? aliases[key as keyof typeof aliases];
      if (!page) return [];
      const id = key as Destination;
      return [{id,page,title:titles[id] ?? page}];
    }),
  })).filter(route => route.tabs.length > 0);
}
export function chatDestination(tab:Visit["axTab"], preview:boolean):Destination {
  return tab === "reports" ? "reports" : tab === "graph" ? preview ? "preview" : "evidence" : "ax";
}
export const orderSources = ["전체","장전 AI","채택 전략","직접 시그널","AX 대화","기타"] as const;
export type OrderSource = typeof orderSources[number];
export function orderSource(order:Order):OrderSource {
  return order.origin === "owner_chat" ? "AX 대화" : order.origin === "signal" ? "직접 시그널" :
    order.source === "adopted" ? "채택 전략" : order.source === "preopen" ? "장전 AI" : "기타";
}

// This history is local to a signed-in dashboard. Never remember a password,
// approval, graph response or an instruction to submit an order.
export type Visit = {
  page: Page; focus: Focus | null; y: number; expanded: boolean;
  evaluation: EvaluationFilter; axTab: "chat" | "reports" | "graph"; preview: boolean;
  legacyId?: string; list?: DeskList; destination?: Destination; source?:OrderSource;
};
export function remember(history: readonly Visit[], current: Visit, next: Page, displayedRow?:Focus) {
  if (current.page === next) return history;
  // The first visible row is selected implicitly until the owner clicks a row.
  // Capture its exact identity at the time of the jump, before a new snapshot reorders it.
  const focus = displayedRow ?? current.focus;
  return [...history.slice(-11), {...current, focus: focus && selectFocus(null, focus)}];
}

// An older request can still resolve after the owner has opened another confirmation.
// Stale callbacks must not dismiss or replace the new review, including its error text.
export function controlReplies(current:{current:number}, ticket:number, done:(message:string)=>void, fail:(error:unknown)=>void) {
  return {
    onDone(message:string) { if (current.current === ticket) done(message); },
    onFailure(error:unknown) { if (current.current === ticket) fail(error); },
  };
}

export type DeskList = {market: Focus["market"]; day:string; filter:string; limit:number; step:string};
export function listForDay(m: Pick<Focus,"market"|"day">, saved?:DeskList):DeskList {
  return saved?.market === m.market && saved.day === m.day ? saved :
    {market:m.market,day:m.day,filter:"",limit:12,step:""};
}

// An incoming order can move the chosen row past the current page boundary.
export function visibleCount<T>(rows: readonly T[], selected:T|undefined, limit:number) {
  return Math.max(limit, selected === undefined ? 0 : rows.indexOf(selected) + 1);
}

export function matchesReview(focus: Focus | null, candidate: Candidate) {
  return !!candidate.id && focus?.candidateId === candidate.id && focus.symbol === candidate.symbol &&
    focus.market === candidate.market && focus.day === candidate.tradingDate;
}

export function orderFocus(data: Snapshot, order: Order): Focus | null {
  if ((order.market !== "KR" && order.market !== "US") || !order.tradingDate) return null;
  const rows = deskRows(data, order.market, order.tradingDate).filter(row => row.orderId === order.id);
  return rows.length === 1 && rows[0].symbol === order.symbol ? selectFocus(null, rows[0]) : null;
}

export function holdingFocus(data: Snapshot, h: Holding): Focus | null {
  const m = data.automation?.markets.find(x => x.market === h.market);
  return m ? { market: m.market, day: m.day, symbol: h.symbol, name: h.name } : null;
}

// A selected order may roll out of a later snapshot. A same-ticker replacement
// is not evidence of an earlier fill. Keep only an exact, unambiguous identity.
export function selectedLedger(data: Snapshot, focus: Focus | null, legacyId?: string) {
  const id = focus?.orderId ?? legacyId;
  const orders = id ? data.orders.filter(o => o.id === id) : [];
  const holdings = focus?.symbol
    ? data.holdings.filter(h => h.market === focus.market && h.symbol === focus.symbol) : [];
  const order = orders.length === 1 && (!focus || (orders[0].market === focus.market &&
    orders[0].symbol === focus.symbol && orders[0].tradingDate === focus.day)) ? orders[0] : undefined;
  const row = order && focus && deskRows(data, focus.market, focus.day).find(r => r.orderId === order.id);
  return { order, row, holding: holdings.length === 1 ? holdings[0] : undefined };
}
