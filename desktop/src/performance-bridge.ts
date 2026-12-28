import type { Destination } from "./desk-navigation";
import type { Session, Snapshot } from "./connection";
import type { ScrollStep } from "./performance-scroll";

export type StockScope = {market?:"KR"|"US"; symbol?:string};
export type Period = {from:string; to:string} & StockScope;
export type PerformanceView = "home" | "overview" | "compare" | "calendar";

// Only send the approved period and symbol, never the snapshot, an anchor or
// a command. Call this only after a ready event from the exact frame address.
export function performanceInit(session:Session,data:Snapshot,tab:PerformanceView,light:boolean,selection:Partial<Period>,viewId?:number) {
  const {from,to,market,symbol}=selection;
  return JSON.stringify({type:"init",token:session.token,tab,from,to,viewId,
    ...(tab==="home"?{}:{market,symbol}),owner:data.canManageStrategy===true,mode:data.mode,
    theme:light?"light":"dark",asOf:data.asOf});
}
export const performanceDestinations = {
  overview:"portfolio", compare:"compare", calendar:"profitCalendar", markets:"markets",
  assets:"assets", evaluations:"evaluations", statement:"statements", strategyPerformance:"aiPerformance",
} as const satisfies Record<string,Destination>;
export type PerformanceLink = {type:"navigate"; page:keyof typeof performanceDestinations; market?:"KR"|"US"; symbol?:string};
type FrameEvent = PerformanceLink | {type:"ready";reuse?:true} | {type:"expired"} | {type:"height";height:number}
  | {type:"scroll"; step:ScrollStep; viewId:number} | ({type:"range"} & Period);

function day(value:unknown):value is string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const stamp = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10) === value;
}

// Read-only frame. Never accept credentials, mutations, URLs, order references
// or arbitrary route names from WebView2. Login already validates session.base.
export function performanceMessage(base:string, url:string, data:unknown, expectedView?:number):FrameEvent|null {
  if (url !== base + "/performance-frame.html" || typeof data !== "string" || data.length > 2048) return null;
  let value:unknown;
  try { value = JSON.parse(data); } catch { return null; }
  if (!value || typeof value !== "object") return null;
  const {type,height,from,to,page,market,symbol,reuse,viewId,step} = value as Record<string,unknown>;
  if (type === "ready") return reuse===true?{type,reuse:true}:{type};
  if (expectedView!==undefined && expectedView!==viewId) return null;
  if (type === "scroll") {
    if (typeof viewId !== "number" || !Number.isSafeInteger(viewId) || viewId < 1) return null;
    if (step==="PageUp" || step==="PageDown" || step==="Home" || step==="End" ||
        (typeof step==="number" && Math.abs(step)>0 && Math.abs(step)<=1200)) return {type,step,viewId};
    return null;
  }
  if (type === "expired") return {type};
  if (type === "height" && typeof height === "number" && height > 0 && height <= 12000) return {type,height:Math.ceil(height)};
  const stock:StockScope = {};
  if (market != null) {
    if (market !== "KR" && market !== "US") return null;
    stock.market = market;
  }
  if (symbol != null) {
    if (!stock.market || typeof symbol !== "string" || !/^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(symbol)) return null;
    stock.symbol = symbol;
  }
  if (type === "range" && day(from) && day(to) && from <= to) return {type,from,to,...stock};
  if (type !== "navigate" || typeof page !== "string" || !Object.prototype.hasOwnProperty.call(performanceDestinations,page)) return null;
  return {type,page,...stock} as PerformanceLink;
}
