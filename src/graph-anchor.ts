import {bindScope,decisionKey,ontologyEnabled,validDay,type Reader} from './ontology.ts';
import {goodCapture} from './ontology-plan.ts';
import {parseRef,symbolPattern} from './semantic/refs.ts';
import type {EvaluationCapture} from './strategy.ts';

type Target={market:'KR'|'US';day:string;symbol:string|null;decision:string|null;candidate:string|null;order:string|null};
type Candidate={market:'KR'|'US';day:string;symbol:string;exchange:string;side:string;id:string;
  origin:string;source:string|null;order:string|null;conflict:boolean};
type Signal={market:'KR'|'US';day:string;symbol:string;side:string;candidate:string|null};

// The committed capture is authoritative even before the periodic graph index catches up.
async function original(c:Reader,marker:string,at:Date){
  const row=(await c.query<{event:EvaluationCapture}>(`SELECT e.event FROM evaluation_runs e
    JOIN worker_state w ON w.key=e.marker WHERE e.marker=$1 AND e.recorded_at<=$2 AND w.updated_at<=$2
      AND e.marker='plan-'||e.market||'-'||e.trading_date::text`,[marker,at])).rows[0];
  return row && goodCapture(row.event,marker) && Date.parse(row.event.decidedAt)<=+at ? row.event : null;
}

export async function resolveAnchor(c:Reader,raw:string,asOf:Date):Promise<Target|null>{
  if(!ontologyEnabled()||!Number.isFinite(+asOf)||+asOf>Date.now()||typeof raw!=='string'||raw!==raw.trim())return null;
  const key=decisionKey(raw),ref=parseRef(raw);
  if(!key&&(!ref||!['candidate','proposal','order','signal'].includes(ref.kind)))return null;
  await bindScope(c);
  let event:EvaluationCapture|null=null,signal:Signal|undefined;
  let id=ref?.id;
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
    WHERE `+(ref?.kind==='order'?'o.id':'c.id')+`=$1 AND c.created_at<=$2
    AND ($3::boolean=false OR EXISTS (SELECT 1 FROM order_proposals p
      WHERE p.candidate_id=c.id AND p.created_at BETWEEN c.created_at AND $2))
    AND ($4::bigint IS NULL OR (c.origin='signal' AND c.signal_id=$4))`,
    [id,asOf,ref?.kind==='proposal',signal?ref?.id:null])).rows[0];
  if(!row||row.conflict||!validDay(row.day)||!['KR','US'].includes(row.market)||
    !symbolPattern.test(row.symbol)||!['buy','sell'].includes(row.side))return null;
  if(signal&&(signal.market!==row.market||signal.symbol!==row.symbol||signal.side!==row.side))return null;
  const result={market:row.market,day:row.day,symbol:row.symbol,candidate:row.id,order:row.order};
  if(row.source!=='preopen')return key?null:{...result,decision:null};
  if(row.origin!=='strategy')return null;
  const marker='plan-'+row.market+'-'+row.day;
  event??=await original(c,marker,asOf);
  const match=event?.inputs.find(i=>i.candidateId===row.id);
  if(!event||event.marker!==marker||!match||match.symbol!==row.symbol||match.exchange!==row.exchange||
    match.side!==row.side||(key&&key.input!==match.ref))return null;
  return {...result,decision:'decision:'+marker+':'+match.ref};
}
