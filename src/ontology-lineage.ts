import type {Reader} from './ontology.ts';
import {readDecision} from './ontology-plan.ts';
import {readChecks} from './ontology-checks.ts';
import {decisionOutcomesForView,orderSources} from './ontology-outcomes.ts';

type Decision=NonNullable<Awaited<ReturnType<typeof readDecision>>>;
export type Target=Pick<Decision,'market'|'day'|'exchange'|'symbol'|'side'|'candidateId'|'blocked'>;

export async function executionFor(c:Reader,d:Target,asOf:Date){
  const blank={order:null,quantity:null,filled:null,observedAt:null,directed:false,
    checks:[] as Awaited<ReturnType<typeof readChecks>>,observations:[] as Observation[],journal:[] as string[]};
  if(!d.candidateId)return {...blank,status:d.blocked?'blocked':'no_candidate'};
  const record=(await c.query(`SELECT c.id,o.id AS oid,o.quantity,
    coalesce(o.owner_approved_at BETWEEN c.created_at AND $7 OR
      (p.status='accepted' AND p.decided_at BETWEEN p.created_at AND $7),false) AS directed,
    CASE WHEN p.decided_at BETWEEN p.created_at AND $7 THEN p.status WHEN p.candidate_id IS NOT NULL THEN 'pending' END AS approval,
    (o.id IS NOT NULL AND (o.created_at<c.created_at OR (o.market,o.trading_date,o.symbol,o.exchange,o.side)
      IS DISTINCT FROM (c.market,c.trading_date,c.symbol,c.exchange,c.side))) AS conflict
    FROM candidates c LEFT JOIN orders o ON o.candidate_id=c.id AND o.created_at<=$7
    LEFT JOIN order_proposals p ON p.candidate_id=c.id AND p.created_at BETWEEN c.created_at AND $7
    WHERE c.id=$1 AND c.market=$2 AND c.trading_date=$3 AND c.symbol=$4 AND c.exchange=$5 AND c.side=$6
      AND c.created_at<=$7 AND c.origin='strategy' AND c.source='preopen'`,
    [d.candidateId,d.market,d.day,d.symbol,d.exchange,d.side,asOf])).rows[0];
  if(!record||record.conflict)return {...blank,status:'unlinked'};
  const checks=await readChecks(c,d.candidateId,asOf);
  const latest=checks[0];
  const base={...blank,checks,directed:record.directed};
  if(!record.oid){
    const status=record.approval==='pending'?'pending':record.approval==='dismissed'?'dismissed':
      latest?.sent===false?'not_submitted':latest?'uncertain':d.blocked?'blocked':'not_observed';
    return {...base,status};
  }
  const observations=(await c.query<Observation>(`SELECT 'observation:'||sequence AS ref,status,
    filled::float8 AS filled,observed_at AS at FROM report_order_states
    WHERE origin='app' AND order_id=$1 AND observed_at BETWEEN (SELECT created_at FROM orders WHERE id=$1) AND $2
    ORDER BY observed_at DESC,sequence DESC LIMIT 100`,[record.oid,asOf])).rows;
  const journal=(await c.query(`SELECT 'journal:'||id AS ref FROM journal WHERE order_id=$1
    AND occurred_at BETWEEN (SELECT created_at FROM orders WHERE id=$1) AND $2
    ORDER BY occurred_at DESC,id DESC LIMIT 30`,[record.oid,asOf])).rows.map(x=>String(x.ref));
  const last=observations[0];
  if(last&&!(last.filled>=0&&last.filled<=record.quantity))return {...base,status:'unlinked'};
  return {...base,order:'order:'+record.oid,quantity:Number(record.quantity),
    status:last?.status??'uncertain',observedAt:last?.at??null,filled:last?.filled??null,observations,journal};
}
type Observation={ref:string;status:string;filled:number;at:Date};

export async function decisionLineage(c:Reader,ref:string,asOf:Date){
  if(!Number.isFinite(+asOf)||+asOf>Date.now())return null;
  const d=await readDecision(c,ref);
  if(!d || !(Date.parse(d.decidedAt)<=+asOf))return null;
  const execution=await executionFor(c,d,asOf);
  const otherSources=d.symbol?await orderSources(c,d.market,d.day,d.symbol,asOf):[];
  const outcome=await decisionOutcomesForView(d.evaluationId,asOf,c);
  return {...d,execution,otherSources,outcome,outcomeAsOf:asOf.toISOString()};
}
