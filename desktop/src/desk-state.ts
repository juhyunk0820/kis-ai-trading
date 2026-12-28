import { selectFocus, type Focus } from "../../web/desk-core.js";
import { deskRows, type CheckItem, type DeskRow } from "../../web/desk-model.js";
import type { Snapshot } from "./connection";
import type { Page } from "./desk-navigation";

export type DeskSession = NonNullable<Snapshot["automation"]>["markets"][number];
export type DeskOpen = (page:Page, focus?:Focus, preview?:boolean)=>void;
export type DeskPlan = { market:string; day:string; mode?:string; capture?:string; entries:object[] };

export function activeMarket(data:Snapshot, focus:Focus|null) {
  const sessions=data.automation?.markets ?? [];
  return sessions.find(m=>m.market===focus?.market) ??
    sessions.find(m=>/정규장|거래 중|장전/.test(m.phase)) ?? sessions[0];
}

export function selectedStep(m:DeskSession, chosen:string){
  const steps=m.progress?.steps ?? [];
  return steps.find(x=>x.key===chosen) ??
    steps.find(x=>["attention","running","held"].includes(x.tone)) ?? steps[steps.length-1];
}

export function canReadPlan(data:Snapshot){
  return data.canManageStrategy===true && data.mode!=="live";
}

export function planMatches(data:Snapshot, market:Focus["market"], day:string, plan:DeskPlan){
  return canReadPlan(data) && (!plan.mode||plan.mode===data.mode) && plan.market===market &&
    plan.day===day && Array.isArray(plan.entries) && (plan.capture==="present"||!plan.entries.length) &&
    plan.entries.every(item=>!!item && typeof item==="object");
}

// Multiple actions on a single ticker can have different evidence and owners.
export function selectedRow(rows:DeskRow[], f:Focus|null){
  if(!f)return undefined;
  const found=rows.filter(r=>r.market===f.market && r.day===f.day && (!f.symbol||f.symbol===r.symbol) &&
    (f.orderId ? r.orderId===f.orderId : f.decisionRef ? f.decisionRef===r.decisionRef :
      !!f.candidateId && r.candidateId===f.candidateId));
  return found.length===1?found[0]:undefined;
}

export function rowFocus(row:DeskRow, previous?:Focus|null){
  const f=selectFocus(null,row);
  if(previous?.asOf && previous.decisionRef===row.decisionRef && selectedRow([row],previous))f.asOf=previous.asOf;
  return f;
}

const pages:Record<CheckItem["action"],Page>={
  order:"거래 일지",account:"운영·계좌",aiops:"AI 운영",evaluation:"AI 판단 평가",market:"시장·후보"
};
export function checkTarget(data:Snapshot,item:CheckItem):{page:Page;focus?:Focus}{
  const page=pages[item.action];
  if(item.orderId){
    const records=data.orders.filter(x=>x.id===item.orderId),o=records[0];
    if(records.length!==1 || !o.tradingDate || (o.market!=="KR"&&o.market!=="US") ||
      (item.market&&item.market!==o.market))return {page};
    const row=deskRows(data,o.market,o.tradingDate).find(r=>r.orderId===o.id);
    return row?{page,focus:rowFocus(row)}:{page};
  }
  const m=data.automation?.markets.find(x=>x.market===item.market);
  return m?{page,focus:{market:m.market,day:m.day}}:{page};
}
