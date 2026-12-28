import {bindScope,decisionKey,ontologyEnabled,privateRef,validDay,type Reader} from './ontology.ts';
import {verifiedOrderStatus} from './evaluation.ts';
import {goodCapture} from './ontology-plan.ts';
import {parseRef,symbolPattern} from './semantic/refs.ts';
import type {EvaluationCapture} from './strategy.ts';

type Target={market:'KR'|'US';day:string;symbol:string|null;decision:string|null;candidate:string|null;order:string|null;
  observation?:string;observedAt?:string};
type Candidate={market:'KR'|'US';day:string;symbol:string;exchange:string;side:string;id:string;
  origin:string;source:string|null;order:string|null;conflict:boolean};
type Signal={market:'KR'|'US';day:string;symbol:string;side:string;candidate:string|null};

// The committed capture is authoritative even before the periodic graph index catches up.
async function original(c:Reader,marker:string,at:Date|string){
  const row=(await c.query<{event:EvaluationCapture}>(`SELECT e.event FROM evaluation_runs e
    JOIN worker_state w ON w.key=e.marker WHERE e.marker=$1 AND e.recorded_at<=$2 AND w.updated_at<=$2
      AND (e.captured_digest IS NULL OR e.captured_digest=encode(sha256(convert_to(e.event::text,'UTF8')),'hex'))
      AND e.marker='plan-'||e.market||'-'||e.trading_date::text`,[marker,at])).rows[0];
  return row && goodCapture(row.event,marker) && Date.parse(row.event.decidedAt)<=+new Date(at) ? row.event : null;
}

// The current order may already have a different status. Read only the specified
// observation's receipt and quantity, retaining sub-millisecond precision.
async function observationOrder(c:Reader,sequence:string,asOf:Date){
  const {rows:[r]}=await c.query(`SELECT o.id,o.quantity,h.status,h.filled::float8 AS filled,h.has_receipt,
      to_char(h.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed,
      o.created_at::text AS submitted,c.price::float8 AS price,c.reason,c.evidence,c.strategy_version
    FROM report_order_states h JOIN orders o ON o.id=h.order_id JOIN candidates c ON c.id=o.candidate_id
    WHERE h.sequence=$1 AND h.origin='app' AND h.observed_at BETWEEN o.created_at AND $2
      AND c.created_at<=o.created_at AND c.quantity=o.quantity AND c.price=o.price AND h.limit_price=o.price
      AND h.has_receipt IS NOT NULL AND h.filled=trunc(h.filled)
      AND ((c.origin='strategy' AND c.source IN ('preopen','adopted')) OR
           (c.origin IN ('owner_chat','signal') AND c.source IS NULL))`,[sequence,asOf]);
  if(!r||!verifiedOrderStatus(r.status,r.has_receipt,r.quantity,r.filled))return null;
  return {...r,observedAt:String(r.observed).replace(/(\.\d{3})000Z$/,'$1Z')};
}

export async function resolveAnchor(c:Reader,raw:string,asOf:Date):Promise<Target|null>{
  if(!ontologyEnabled()||!Number.isFinite(+asOf)||+asOf>Date.now()||typeof raw!=='string'||raw!==raw.trim())return null;
  const key=decisionKey(raw),ref=parseRef(raw);
  const observation=privateRef(raw);
  if(observation?.kind==='observation'){
    if(BigInt(observation.id)>9223372036854775807n)return null;
  }else if(!key&&(!ref||!['candidate','proposal','order','signal'].includes(ref.kind)))return null;
  await bindScope(c);
  const observed=observation?.kind==='observation'?await observationOrder(c,observation.id,asOf):null;
  if(observation?.kind==='observation'&&!observed)return null;
  let event:EvaluationCapture|null=null,signal:Signal|undefined;
  let id=observed?.id??ref?.id;
  if(key){
    event=await original(c,key.marker,asOf);
    if(!event)return null;
    const item=event.inputs.find(i=>i.ref===key.input);
    const side=key.input==='market-buy'?'buy':key.input==='market-sell'?'sell':null;
    if(!item&&!(side&&event.holdReasons[side].trim()))return null;
    if(!item?.candidateId)return {market:event.market,day:event.day,symbol:item?.symbol??null,
      decision:raw,candidate:null,order:null};
    id=item.candidateId;
  }else if(ref?.kind==='signal'){
    signal=(await c.query<Signal>(`SELECT s.market,s.trading_date::text AS day,s.symbol,s.side,d.candidate_id AS candidate
      FROM signals s LEFT JOIN signal_decisions d ON d.signal_id=s.id AND d.decision='adopt'
        AND d.decided_at BETWEEN s.created_at AND $2
      WHERE s.id=$1 AND s.created_at<=$2`,[id,asOf])).rows[0];
    if(!signal||!validDay(signal.day)||!symbolPattern.test(signal.symbol))return null;
    if(!signal.candidate)return {market:signal.market,day:signal.day,symbol:signal.symbol,decision:null,candidate:null,order:null};
    id=signal.candidate;
  }
  // Never look up a candidate by ticker: independent owner orders can share a side, symbol and day.
  const row=(await c.query<Candidate>(`SELECT c.id,c.origin,c.source,c.market,c.trading_date::text AS day,
      c.symbol,c.exchange,c.side,o.id AS "order",
      (o.id IS NOT NULL AND (o.created_at<c.created_at OR
       (o.market,o.trading_date,o.symbol,o.side,o.exchange) IS DISTINCT FROM
       (c.market,c.trading_date,c.symbol,c.side,c.exchange))) AS conflict
    FROM candidates c LEFT JOIN orders o ON o.candidate_id=c.id AND o.created_at<=$2
    WHERE `+(observed||ref?.kind==='order'?'o.id':'c.id')+`=$1 AND c.created_at<=$2
    AND ($3::boolean=false OR EXISTS (SELECT 1 FROM order_proposals p
      WHERE p.candidate_id=c.id AND p.created_at BETWEEN c.created_at AND $2))
    AND ($4::bigint IS NULL OR (c.origin='signal' AND c.signal_id=$4))`,
    [id,observed?.observedAt??asOf,ref?.kind==='proposal',signal?ref?.id:null])).rows[0];
  if(!row||row.conflict||!validDay(row.day)||!['KR','US'].includes(row.market)||
    !symbolPattern.test(row.symbol)||!['buy','sell'].includes(row.side))return null;
  if(signal&&(signal.market!==row.market||signal.symbol!==row.symbol||signal.side!==row.side))return null;
  const result={market:row.market,day:row.day,symbol:row.symbol,candidate:row.id,order:row.order,
    ...(observed?{observation:raw,observedAt:observed.observedAt}:{})};
  if(row.source!=='preopen')return key?null:{...result,decision:null};
  if(row.origin!=='strategy')return null;
  const marker='plan-'+row.market+'-'+row.day;
  event??=await original(c,marker,observed?.submitted??asOf);
  const match=event?.inputs.find(i=>i.candidateId===row.id);
  if(!event||event.marker!==marker||!match||match.symbol!==row.symbol||match.exchange!==row.exchange||
    match.side!==row.side||(key&&key.input!==match.ref))return null;
  if(observed&&(match.kind!==row.side||match.effectiveQuantity!==observed.quantity||match.price!==observed.price||
    match.blocked||match.gate==='stopped'||match.reason!==observed.reason||
    JSON.stringify(match.evidence)!==JSON.stringify(observed.evidence)||
    (observed.strategy_version!==null&&event.strategyVersion!==observed.strategy_version)))return null;
  return {...result,decision:'decision:'+marker+':'+match.ref};
}
