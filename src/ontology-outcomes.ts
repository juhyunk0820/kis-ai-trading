import {join} from 'node:path';
import {dataDir,mode} from './config.ts';
import {db} from './db.ts';
import {bindScope,ontologyEnabled,type Reader} from './ontology.ts';
import {publicationReader} from './evaluation-store.ts';
import {formula} from './evaluation.ts';

const published=publicationReader(join(dataDir,'evaluations',mode),mode);

// Never start an evaluation job on a read. A newer-only publication is unavailable at an earlier cutoff.
export async function decisionOutcomesForView(evaluationId:string,asOf:Date,c:Reader=db){
  if(!ontologyEnabled()||!Number.isFinite(+asOf))return null;
  await bindScope(c);
  const publication=await published().catch(()=>null);
  if(!publication)return null;
  const {result,revision,stale}=publication;
  if(result.mode!==mode||result.formula!==formula||!(Date.parse(result.asOf)<=Math.min(+asOf,Date.now())))return null;
  const matches=result.records.filter(d=>d.id===evaluationId&&!d.legacy);
  if(matches.length!==1)return null;
  const record=matches[0];
  // The ref and model alone can be reused after a correction. Bind the whole frozen
  // event and the latest cumulative observation to this database before joining.
  if(mode!=='fixture'||record.eventHash){
    if(!record.eventHash||record.executionState==='unlinked')return null;
    // evaluation-data.ts uses the later of the application decision and the DB capture time.
    const {rowCount}=await c.query(`SELECT 1 FROM evaluation_runs e JOIN worker_state w ON w.key=e.marker
      WHERE e.market=$1 AND e.trading_date=$2
      AND date_trunc('milliseconds',greatest(e.recorded_at,(e.event->>'decidedAt')::timestamptz))=$3::timestamptz
      AND encode(sha256(convert_to(e.event::text,'UTF8')),'hex')=$4
      AND w.updated_at<=$5 AND e.recorded_at<=$5`,
      [record.market,record.day,record.decidedAt,record.eventHash,result.asOf]);
    if(rowCount!==1)return null;
    const o=record.order;
    if(o?.quantity){
      const latest=await c.query(`SELECT 'observation:'||h.sequence AS ref,h.status,h.filled::float8 AS filled,
          coalesce(h.has_receipt AND (h.status IN ('open','partial','filled','cancelled','unknown') OR h.filled>0),false) AS receipt,
          h.filled_amount::float8 AS amount,h.cost_basis::float8 AS basis
        FROM orders o JOIN candidates c ON c.id=o.candidate_id
        JOIN report_order_states h ON h.origin='app' AND h.order_id=o.id
        WHERE c.id=$1 AND c.origin='strategy' AND c.source='preopen'
          AND (c.market,c.trading_date,c.symbol,c.side,c.quantity) = ($2,$3,$4,$5,$6)
          AND (o.market,o.trading_date,o.symbol,o.exchange,o.side,o.quantity,o.price)
            = (c.market,c.trading_date,c.symbol,c.exchange,c.side,c.quantity,c.price)
          AND h.observed_at BETWEEN o.created_at AND $7 ORDER BY h.observed_at DESC,h.sequence DESC LIMIT 1`,
        [o.candidateId,record.market,record.day,record.symbol,record.side,o.quantity,asOf]);
      const row=latest.rows[0];
      if(!row||row.ref!==o.observationRef||row.status!==o.status||row.receipt!==o.receipt||row.filled!==o.filled||
        row.amount!==o.amount||row.basis!==o.basis)return null;
    }
  }
  return {asOf:result.asOf,revision,stale,rows:record.levels.map(l=>({
    horizon:l.h,benchmark:record.benchmark,day:l.day,state:l.state,
    stockPct:l.stockPct,indexPct:l.indexPct,relative:l.relative,mark:l.mark
  }))};
}

type Origin={
  source:'owner_chat'|'adopted'|'signal'|'external'|'unresolved';
  ref:string|null;side:string;status:string|null;filled:number|null;observedAt:Date|null;reports:string[];
};

// Independent paths on the same ticker are context, not a fill attributed to the preopen decision.
export async function orderSources(c:Reader,market:'KR'|'US',day:string,symbol:string,asOf:Date):Promise<Origin[]>{
  if(!ontologyEnabled()||!Number.isFinite(+asOf))return [];
  await bindScope(c);
  const result=await c.query<Origin>(`WITH paths AS (
    SELECT CASE WHEN c.origin='strategy' THEN 'adopted' ELSE c.origin END AS source,
      'candidate:'||c.id AS ref,c.side,h.status,h.filled::float8,h.observed_at AS "observedAt",
      ARRAY(
        SELECT 'report:'||r.id
        FROM chat_actions a JOIN chat_action_items i USING(message_id)
        JOIN chat_action_items b ON b.message_id=i.message_id AND b.seq<>i.seq
        JOIN reports r ON r.id='R-AX-'||b.message_id||'-'||b.seq
        WHERE c.origin='owner_chat' AND a.account_mode=$5 AND a.payload->>'kind'='batch'
          AND c.id='AXB-'||i.message_id||'-'||i.seq AND i.payload->>'kind'='order'
          AND i.payload->>'market'=c.market AND i.payload->>'symbol'=c.symbol
          AND i.payload->>'side'=c.side AND i.payload->>'day'=c.trading_date::text
          AND i.state='done' AND b.state='done' AND b.payload->>'kind'='report'
          AND (b.payload->>'market' IS NULL OR b.payload->>'market'=c.market)
          AND r.analysis_status='ready' AND r.as_of<=$4 AND a.updated_at<=$4
        ORDER BY b.seq
      ) AS reports
    FROM candidates c LEFT JOIN orders o ON o.candidate_id=c.id AND o.market=c.market
      AND o.trading_date=c.trading_date AND o.symbol=c.symbol AND o.side=c.side
      AND o.exchange=c.exchange AND o.created_at<=$4
    LEFT JOIN LATERAL (
      SELECT status,filled,observed_at FROM report_order_states
      WHERE origin='app' AND order_id=o.id AND observed_at<=$4
      ORDER BY observed_at DESC,sequence DESC LIMIT 1
    ) h ON true
    WHERE c.market=$1 AND c.trading_date=$2 AND c.symbol=$3 AND c.created_at<=$4
      AND (c.origin IN ('owner_chat','signal') OR (c.origin='strategy' AND c.source='adopted'))
    UNION ALL
    SELECT h.classification,'observation:'||h.sequence,x.side,h.status,h.filled::float8,h.observed_at,ARRAY[]::text[]
    FROM external_order_observations x JOIN LATERAL (
      SELECT sequence,classification,status,filled,observed_at FROM report_order_states
      WHERE origin='broker' AND order_id=x.id AND observed_at<=$4
      ORDER BY observed_at DESC,sequence DESC LIMIT 1
    ) h ON true
    WHERE x.market=$1 AND x.trading_date=$2 AND x.symbol=$3 AND x.first_seen<=$4
      AND h.classification IN ('external','unresolved')
  ) SELECT * FROM paths ORDER BY "observedAt" DESC NULLS LAST,ref`,
    [market,day,symbol,new Date(Math.min(+asOf,Date.now())),mode]);
  return result.rows;
}
