import {createHmac} from 'node:crypto';
import {number, string} from './http.ts';
import type {BrokerOrder, Market} from './types.ts';

export type KisFacts = Record<string,number|string|boolean|null>;
type Json = Record<string,unknown>;
type BalanceSource = 'kr_balance'|'us_balance'|'present_currency'|'present_total';
type HistorySource = 'execution'|'execution_total'|'execution_range'|'execution_scan';
export type Observation = {
  market:Market; day:string; source:BalanceSource|HistorySource; tr_id:string; item_key:string; facts:KisFacts;
};
const numericKeys = {
  kr_balance: 'dnca_tot_amt nass_amt tot_evlu_amt scts_evlu_amt thdt_tlex_amt bfdy_tlex_amt nxdy_excc_amt prvs_rcdl_excc_amt thdt_buy_amt thdt_sll_amt tot_loan_amt cma_evlu_amt evlu_amt_smtl_amt bfdy_buy_amt bfdy_sll_amt nxdy_auto_rdpt_amt d2_auto_rdpt_amt tot_stln_slng_chgs',
  us_balance: 'frcr_pchs_amt1 ovrs_rlzt_pfls_amt ovrs_tot_pfls tot_evlu_pfls_amt frcr_buy_amt_smtl1 ovrs_rlzt_pfls_amt2 frcr_buy_amt_smtl2',
  present_currency: 'frcr_dncl_amt_2 frst_bltn_exrt frcr_buy_amt_smtl frcr_sll_amt_smtl frcr_buy_mgn_amt frcr_etc_mgna frcr_drwg_psbl_amt_1 frcr_evlu_amt2 nxdy_frcr_drwg_psbl_amt',
  present_total: 'tot_asst_amt tot_nass_amt nass_amt evlu_amt_smtl dncl_amt tot_dncl_amt ustl_sll_amt_smtl ustl_buy_amt_smtl tot_loan_amt cma_evlu_amt pchs_amt_smtl',
  execution_total: 'prsm_tlex_smtl tot_ccld_amt tot_ccld_qty tot_ord_qty',
};
export function pickAmounts(input:Json,keys:string) {
  return Object.fromEntries(keys.split(' ').map(key=>{
    const v=number(input[key]);
    return [key,v!==null&&Math.abs(v)<=Number.MAX_SAFE_INTEGER?v:null];
  })) as Record<string,number|null>;
}

// Some endpoints repeat the same summary on continuation pages. Preserve it once.
// Conflicting totals are unknown, never summed and never used to derive order costs.
export function summaryFacts(input:unknown,source:keyof typeof numericKeys):KisFacts|null {
  if(input===undefined||input===null||typeof input!=='object'||Array.isArray(input))return null;
  const facts=pickAmounts(input as Json,numericKeys[source]);
  return Object.values(facts).some(x=>x!==null)?facts:null;
}
function unify(previous:KisFacts|undefined,facts:KisFacts) {
  if(!previous)return facts;
  if(previous.ambiguous)return previous;
  return JSON.stringify(previous)===JSON.stringify(facts)?previous:{ambiguous:true};
}
export class BalanceEvidence {
  summaries=new Map<string,Omit<Observation,'day'>>();
  add(source:BalanceSource,tr_id:string,item_key:string,input:unknown) {
    const market=source==='kr_balance'?'KR':'US';
    for(const row of Array.isArray(input)?input:[input]){
      const next=summaryFacts(row,source);
      if(!next)continue;
      const key=source+':'+item_key;
      const facts=unify(this.summaries.get(key)?.facts,next);
      this.summaries.set(key,{source,tr_id,market,item_key,facts});
    }
  }
  observations(receivedAt:string):Observation[] {
    const day=new Date(Date.parse(receivedAt)+9*3600_000).toISOString().slice(0,10);
    return [...this.summaries.values()].map(item=>({...item,day}));
  }
}

function digest(scope:string,...parts:unknown[]) {
  return createHmac('sha256',scope).update(JSON.stringify(parts)).digest('hex');
}
function normalized(raw:string) {return raw.trim().replace(/^0+/,'')||'0';}
export function kisOrderKey(scope:string,market:Market,day:string,brokerId:string) {
  return digest(scope,'order',market,day.replaceAll('-',''),normalized(brokerId));
}
export function kisBranchKey(scope:string,branch:string|null) {
  return branch?.trim()?digest(scope,'branch',normalized(branch)):null;
}
export function kisSetKey(scope:string,keys:string[]) {
  return digest(scope,'set',[...keys].sort());
}
function hhmmss(value:unknown) {
  const s=string(value);
  return /^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(s)?s:null;
}
function iso(compact:string) {
  return compact.slice(0,4)+'-'+compact.slice(4,6)+'-'+compact.slice(6,8);
}

export class ExecutionEvidence {
  market:Market;
  from:string;
  to:string;
  tr_id:string;
  details:{order:BrokerOrder;fields:KisFacts;original:string|null}[]=[];
  totals?:KisFacts;
  unexpected=false;
  constructor(market:Market,from:string,to:string,tr_id:string) {
    this.market=market;this.from=iso(from);this.to=iso(to);this.tr_id=tr_id;
  }
  addTotal(input:unknown) {
    for(const row of Array.isArray(input)?input:[input]){
      const facts=summaryFacts(row,'execution_total');
      if(facts)this.totals=unify(this.totals,facts);
    }
  }
  add(order:BrokerOrder,row:Json) {
    const d=iso(order.tradingDate);
    const kr=this.market==='KR';
    const exchange=kr?'KRX':string(row.ovrs_excg_cd);
    if(order.market!==this.market||d<this.from||d>this.to||
        !(kr?/^[0-9A-Z]{6}$/:/^[A-Z0-9][A-Z0-9.-]{0,15}$/).test(order.symbol)||
        !['KRX','NASD','NYSE','AMEX'].includes(exchange)||!kr&&string(row.tr_crcy_cd)&&string(row.tr_crcy_cd)!=='USD'){
      this.unexpected=true;return;
    }
    const original=string(row.orgn_odno);
    const dmst=string(row.dmst_ord_dt);
    this.details.push({order:{...order},original:/^0*[1-9]\d*$/.test(original)?original:null,
      fields:{exchange,ord_tmd:hhmmss(row.ord_tmd),infm_tmd:hhmmss(row.infm_tmd),
        thco_ord_tmd:hhmmss(row.thco_ord_tmd),dmst_ord_dt:/^\d{8}$/.test(dmst)?dmst:null}});
  }
  observations(scope:string) {
    const {market,from,to,tr_id}=this;
    const byDay=new Map<string,Map<string,KisFacts>>();
    for(let n=Date.parse(from);n<=Date.parse(to);n+=86400000){
      byDay.set(new Date(n).toISOString().slice(0,10),new Map());
    }
    for(const {order,fields,original} of this.details){
      const day=iso(order.tradingDate);
      const key=kisOrderKey(scope,market,day,order.brokerOrderId);
      const items=byDay.get(day)!;
      const facts={...fields,symbol:order.symbol,side:order.side,quantity:order.orderedQuantity,
        filled:order.filledQuantity,amount:order.filledAmount,price:order.limitPrice??null,
        remaining:order.remainingQuantity,status:order.status,
        branch_key:kisBranchKey(scope,order.branch),original_key:original?kisOrderKey(scope,market,day,original):null,
        ambiguous:false};
      items.set(key,unify(items.get(key),facts));
    }
    const rows:Observation[]=[];
    let count=0,ambiguous=this.unexpected||!!this.totals?.ambiguous;
    for(const [day,items] of byDay){
      const conflict=this.unexpected||[...items.values()].some(x=>x.ambiguous);
      for(const [item_key,facts] of items)rows.push({day,market,tr_id,source:'execution',item_key,facts});
      const set_key=kisSetKey(scope,[...items.keys()]);
      const content_key=digest(scope,'scan',[...items.entries()].sort(([a],[b])=>a.localeCompare(b)));
      rows.push({market,day,tr_id,source:'execution_scan',item_key:'summary',
        facts:{count:items.size,complete:!conflict,ambiguous:conflict,set_key,content_key}});
      count+=items.size;
      ambiguous||=conflict;
    }
    if(this.totals){
      rows.push({market,day:to,tr_id,source:from===to?'execution_total':'execution_range',
        item_key:from===to?'summary':digest(scope,'range',from,to),
        facts:{...this.totals,from,to,estimated:true}});
    }
    return {rows,count,ambiguous,complete:!ambiguous};
  }
}

// Coalesce repeated reads, not transitions such as partial → filled. A failed
// flush keeps its position in the queue. Bound memory during a database outage.
export class ExecutionEvidenceQueue {
  private queue:{history:ExecutionEvidence;observedAt:string}[]=[];
  private overflow=false;
  get pending(){return this.queue.length>0||this.overflow;}
  add(history:ExecutionEvidence,observedAt:string) {
    const previous=this.queue.findLast(x=>x.history.market===history.market&&x.history.from===history.from);
    if(previous&&JSON.stringify(previous.history)===JSON.stringify(history))return;
    if(this.queue.length>=128){
      this.queue.shift();
      this.overflow=true;
    }
    this.queue.push({history,observedAt});
  }
  async drain(save:(history:ExecutionEvidence,observedAt:string)=>Promise<unknown>) {
    for(const entry of this.queue.slice(0,16)){
      await save(entry.history,entry.observedAt);
      if(this.queue[0]===entry)this.queue.shift();
    }
    if(this.overflow){
      this.overflow=false;
      throw new Error('증빙 버퍼 초과, 이력 재조회 필요');
    }
  }
}
