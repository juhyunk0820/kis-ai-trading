import type {PoolClient} from 'pg';
import {kisSetKey,kisBranchKey,kisOrderKey,type KisFacts} from './kis/accounting.ts';
import type {Market} from './kis/types.ts';
import type {Order} from './period-performance-data.ts';

export type PrivateOrder=Order & {broker_id:string|null;branch:string|null};
type Evidence={day:string;market:Market;source:string;item_key:string;facts:KisFacts;observed_at:Date;valuation_at:string|null};
type Check={count:number;matched:number;filled:number;duplicates:number;complete:boolean;asOf:string};
export type DayEvidence={
  KR?:Check;US?:Check;
  local?:{at:string;nav:number|null;costs:number|null};
  overseas?:{at:string;assets:number|null};
  currency?:{at:string;fx:number|null};
};
function amount(v:unknown){return typeof v==='number'&&Number.isFinite(v)?v:null;}

// The ledger is append-only. A scan is usable only when its complete key set
// still agrees with all the latest order rows. No broker IDs leave this module.
export async function periodEvidence(c:PoolClient,scope:string,from:string,asOf:string,orders:PrivateOrder[]){
  const rows=(await c.query<Evidence>(`
    SELECT DISTINCT ON (day,market,source,item_key) day::text AS day,market,source,item_key,facts,observed_at,
      to_char(valuation_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS valuation_at
    FROM kis_accounting_evidence
    WHERE scope=$1 AND mode='paper' AND day>=$2::date-2 AND recorded_at<=$3 AND observed_at<=$3
      AND source IN ('kr_balance','present_total','present_currency','execution','execution_scan')
    ORDER BY day,market,source,item_key,revision DESC`,[scope,from,asOf])).rows;
  return reconcileEvidence(scope,orders,rows);
}

export function reconcileEvidence(scope:string,orders:PrivateOrder[],rows:Evidence[]){
  const summary=new Map<string,DayEvidence>();
  const executions=Map.groupBy(rows.filter(r=>r.source==='execution'),r=>r.market+r.day);
  const candidates=orders.map(o=>({...o}));
  const locals=Map.groupBy(candidates.filter(o=>!o.external&&o.broker_id),o=>o.market+o.day);
  const outside=Map.groupBy(candidates.filter(o=>o.external&&o.broker_id),
    o=>kisOrderKey(scope,o.market,o.day,o.broker_id!));
  const duplicates=new Set<Order>();
  const projection:Order[]=[...candidates];
  for(const r of rows){
    const {market,day,facts:f,valuation_at:at}=r;
    const item=summary.get(day)??{};
    summary.set(day,item);
    if(r.source==='kr_balance'&&at&&!f.ambiguous)item.local={at,nav:amount(f.nass_amt),costs:amount(f.thdt_tlex_amt)};
    if(r.source==='present_total'&&at&&!f.ambiguous)item.overseas={at,assets:amount(f.tot_asst_amt)};
    if(r.source==='present_currency'&&at&&!f.ambiguous)item.currency={at,fx:amount(f.frst_bltn_exrt)};
    if(r.source!=='execution_scan')continue;
    const entries=executions.get(market+day)??[];
    const complete=f.complete===true&&f.ambiguous===false&&f.count===entries.length&&
      entries.every(e=>!e.facts.ambiguous)&&f.set_key===kisSetKey(scope,entries.map(e=>e.item_key));
    const actual=new Map(entries.map(e=>[e.item_key,e.facts]));
    const local=locals.get(market+day)??[];
    const byId=Map.groupBy(local,o=>kisOrderKey(scope,market,day,o.broker_id!));
    let matched=0,overlap=0;
    for(const [key,group] of byId){
      const x=actual.get(key),o=group[0];
      if(!complete||group.length!==1||!x||x.original_key!==null||
        x.symbol!==o.symbol||x.side!==o.side||x.quantity!==o.qty||x.amount!==o.amount||
        x.filled!==o.filled||!x.branch_key||x.branch_key!==kisBranchKey(scope,o.branch)||
        !(market==='KR'?x.exchange==='KRX':x.exchange===o.exchange)||
        x.status!=='filled'||o.status!=='filled'||o.qty!==o.filled||typeof x.amount!=='number'||x.amount<=0||
        (x.remaining!=null&&x.remaining!==0)||x.ambiguous!==false||typeof x.ord_tmd!=='string'||
        (market==='KR'&&x.ord_tmd==='000000')){
        for(const candidate of group) candidate.history='conflict';
        continue;
      }
      o.history='matched';
      matched++;
      // Older imports can contain the same fill both as an app receipt
      // and as an outside observation. Keep the source rows immutable.
      // Collapse only a unique three-way match in the performance view.
      const other=outside.get(key);
      if(other?.length===1){
        const e=other[0];
        if(e.symbol===o.symbol&&e.side===o.side&&e.qty===o.qty&&e.status==='filled'&&
           e.filled===o.filled&&e.amount===o.amount&&kisBranchKey(scope,e.branch)===x.branch_key&&
           e.observed&&e.created<=e.observed&&e.observed<=r.observed_at){
          duplicates.add(e);
          overlap++;
        }
      }
    }
    for(const x of entries){
      const a=x.facts;
      if(typeof a.symbol!=='string'||!(Number(a.filled)>0))continue;
      if(byId.get(x.item_key)?.some(o=>o.symbol===a.symbol))continue;
      // An off-platform execution can be a round trip. It must block even
      // when no position change is visible. Never write to the order book.
      projection.push({market,day,symbol:a.symbol,side:String(a.side),qty:Number(a.quantity),
        filled:Number(a.filled),amount:amount(a.amount),external:true,receipt:false,status:null,
        observed:x.observed_at,created:x.observed_at});
    }
    item[market]={count:entries.length,matched,complete,duplicates:overlap,
      filled:entries.filter(e=>Number(e.facts.filled)>0).length,asOf:r.observed_at.toISOString()};
  }
  return {summary,orders:projection.filter(o=>!duplicates.has(o))};
}
