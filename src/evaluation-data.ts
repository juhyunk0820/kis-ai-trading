import type { PoolClient } from 'pg';
import type { Bar, EvaluationData, EvaluationRun, Execution, Market } from './evaluation-types.ts';
import type { EvaluationCapture } from './strategy.ts';

type Client = Pick<PoolClient,'query'>;
type Instrument = EvaluationRun['inputs'][number];
type Session = { market:Market; day:string; marker:string };

// Bound every query to the same exchange-local dates, even across a US daylight-saving transition.
const bounds = `bounds(market,today) AS (VALUES
  ('KR',($1::timestamptz AT TIME ZONE 'Asia/Seoul')::date),
  ('US',($1::timestamptz AT TIME ZONE 'America/New_York')::date))`;

function legacyRun({market, day, marker}: Session): EvaluationRun {
  return {market, day, marker, legacy:true, decidedAt:null, strategyVersion:null, strategyHash:null,
    call:null, holdReasons:{buy:'',sell:''}, invalidHolds:0, inputs:[]};
}

type Plan = Session & {
  recordedAt:Date|null;
  event: EvaluationCapture|null; strategyVersion:number|null;
  proposedBuys:number|null; proposedSells:number|null; buy:string|null; sell:string|null;
};

async function planningRuns(c: Client, asOf:string, captured:boolean) {
  const table = captured ? 'evaluation_runs' : '(SELECT NULL::text marker,NULL::jsonb event,NULL::timestamptz recorded_at WHERE false)';
  const {rows} = await c.query<Plan>(`WITH ${bounds}, days AS (
    SELECT market,(today-n)::text AS day,'plan-'||market||'-'||(today-n)::text AS marker
    FROM bounds CROSS JOIN generate_series(0,179) n)
    SELECT d.*,e.event,e.recorded_at AS "recordedAt",w.value->'strategyVersion' AS "strategyVersion",
      w.value->'proposedBuys' AS "proposedBuys", w.value->'proposedSells' AS "proposedSells",
      w.value#>>'{holdReasons,buy}' AS buy,w.value#>>'{holdReasons,sell}' AS sell
    FROM days d
    LEFT JOIN worker_state w ON w.key=d.marker AND w.updated_at<=$1
    LEFT JOIN ${table} e ON e.marker=d.marker AND e.recorded_at<=$1
    WHERE w.key IS NOT NULL OR e.marker IS NOT NULL`, [asOf]);
  const runs = new Map<string,EvaluationRun>();
  for (const plan of rows) {
    const {market,day,marker,event} = plan;
    if (event && event.marker === marker && event.market === market && event.day === day &&
        Array.isArray(event.inputs) && Date.parse(event.decidedAt) <= Date.parse(asOf)) {
      const {strategyVersion,strategyHash,decidedAt,call,holdReasons,invalidHolds,inputs} = event;
      const effectiveAt = new Date(Math.max(Date.parse(decidedAt),Number(plan.recordedAt))).toISOString();
      runs.set(marker, {market,day,marker,legacy:false,decidedAt:effectiveAt,strategyVersion,strategyHash,call,holdReasons,invalidHolds,inputs});
    } else {
      const run = legacyRun(plan);
      run.strategyVersion = Number.isSafeInteger(plan.strategyVersion) ? plan.strategyVersion : null;
      // A zero *accepted* count could also be the result of risk or buying-power checks.
      if (plan.proposedBuys === 0) run.holdReasons.buy = plan.buy?.trim().slice(0,250) ?? '';
      if (plan.proposedSells === 0) run.holdReasons.sell = plan.sell?.trim().slice(0,250) ?? '';
      runs.set(marker,run);
    }
  }
  return runs;
}

type Candidate = Execution & {
  name:string; exchange:string; reason:string; evidence:string[]; gate:string|null;
  plannedQty:number; price:number|null; strategyVersion:number|null;
};

// Cumulative order snapshots supersede one another. Never use the order's current fill or amount
// to populate an older snapshot. A later owner approval or receipt must not leak into an earlier run.
async function executions(c:Client, asOf:string, runs:Map<string,EvaluationRun>) {
  const {rows} = await c.query<Candidate>(`WITH ${bounds}
    SELECT c.id AS "candidateId",c.market,c.trading_date::text AS day,c.symbol,c.name,c.exchange,c.side,
      c.quantity AS "plannedQty",c.price::float8,c.reason,c.evidence,c.ai_gate AS gate,c.strategy_version AS "strategyVersion",
      coalesce(o.owner_approved_at<=$1 OR (p.status='accepted' AND p.decided_at<=$1)
        OR (o.id IS NULL AND a.approved_at<=$1),false) AS directed,
      CASE WHEN o.id IS NOT NULL THEN h.status
           WHEN p.candidate_id IS NOT NULL THEN CASE WHEN p.decided_at<=$1 THEN p.status ELSE 'pending' END END AS status,
      (o.broker_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM report_order_states s WHERE s.origin='app' AND s.order_id=o.id AND s.observed_at<=$1
           AND (s.status IN ('open','partial','filled','cancelled') OR s.filled>0))) AS receipt,
      o.quantity,coalesce(h.filled,0)::float8 AS filled,h.filled_amount::float8 AS amount,h.cost_basis::float8 AS basis,
      h.observed_at AS "observedAt"
    FROM candidates c JOIN bounds b ON b.market=c.market AND c.trading_date BETWEEN b.today-179 AND b.today
    LEFT JOIN orders o ON o.candidate_id=c.id AND o.market=c.market AND o.trading_date=c.trading_date
      AND o.symbol=c.symbol AND o.side=c.side AND o.exchange=c.exchange AND o.created_at<=$1
    LEFT JOIN order_proposals p ON p.candidate_id=c.id AND p.created_at<=$1
    LEFT JOIN live_approvals a ON a.candidate_id=c.id
    LEFT JOIN LATERAL (
      SELECT status,filled,filled_amount,cost_basis,observed_at FROM report_order_states
      WHERE origin='app' AND order_id=o.id AND observed_at<=$1
      ORDER BY observed_at DESC,sequence DESC LIMIT 1
    ) h ON true
    WHERE c.origin='strategy' AND c.source='preopen' AND c.created_at<=$1
    ORDER BY c.trading_date,c.market,c.id`,[asOf]);
  const orders:Execution[] = [];
  for (const row of rows) {
    const {candidateId,market,day,symbol,side,quantity,directed,status,receipt,filled,amount,basis,observedAt} = row;
    const marker = 'plan-' + market + '-' + day;
    let run = runs.get(marker);
    if (!run) {
      run = legacyRun({market,day,marker});
      run.strategyVersion = row.strategyVersion;
      runs.set(marker,run);
    }
    if (run.legacy) {
      if (row.strategyVersion !== null && run.strategyVersion !== row.strategyVersion) run.strategyVersion = null;
      const gate = row.gate === 'reduced' || row.gate === 'stopped' ? row.gate : null;
      // Legacy IDs identify saved candidates, not the ephemeral S1/S2 refs sent to the model.
      const item:Instrument = {ref:'legacy:' + candidateId, candidateId, symbol, name:row.name, exchange:row.exchange,
        kind:side, side, reason:row.reason, price:row.price, gate, blocked:null, quantity:null,
        effectiveQuantity:gate === 'stopped' ? 0 : row.plannedQty,
        evidence:Array.isArray(row.evidence) ? row.evidence.filter(s => typeof s === 'string') : []};
      run.inputs.push(item);
      run.holdReasons[side] = '';
    } else if (!run.inputs.some(i => i.candidateId === candidateId && i.symbol === symbol && i.side === side && i.exchange === row.exchange)) {
      continue;
    }
    if (quantity !== null || directed || status !== null) {
      orders.push({candidateId,market,day,symbol,side,quantity,directed,status,receipt,filled,amount,basis,
        observedAt:observedAt ? new Date(observedAt).toISOString() : null});
    }
  }
  return orders;
}

async function otherOrders(c:Client, asOf:string) {
  const {rows:[other]} = await c.query<EvaluationData['other']>(`WITH ${bounds},
    app AS (
      SELECT o.*,c.origin,c.source FROM orders o
      JOIN bounds b ON b.market=o.market AND o.trading_date BETWEEN b.today-179 AND b.today
      LEFT JOIN candidates c ON c.id=o.candidate_id AND c.created_at<=$1 WHERE o.created_at<=$1)
    SELECT count(*) FILTER (WHERE origin='owner_chat')::int AS owner,
      count(*) FILTER (WHERE origin='signal' OR source='adopted')::int AS rule,
      (SELECT count(*)::int FROM external_order_observations e
       JOIN bounds b ON b.market=e.market AND e.trading_date BETWEEN b.today-179 AND b.today
       JOIN LATERAL (SELECT classification FROM report_order_states
         WHERE origin='broker' AND order_id=e.id AND observed_at<=$1
         ORDER BY observed_at DESC,sequence DESC LIMIT 1) h ON true
       WHERE e.first_seen<=$1 AND h.classification='external' AND NOT EXISTS (
         SELECT 1 FROM app x WHERE x.market=e.market AND x.trading_date=e.trading_date
           AND x.symbol=e.symbol AND x.side=e.side AND x.quantity=e.quantity
           AND kis_broker_key(x.broker_id)=kis_broker_key(e.broker_id)
           AND (x.branch IS NULL OR e.branch IS NULL OR kis_broker_key(x.branch)=kis_broker_key(e.branch))
           AND EXISTS (SELECT 1 FROM report_order_states s WHERE s.origin='app' AND s.order_id=x.id
             AND s.observed_at<=$1 AND (s.status IN ('open','partial','filled','cancelled') OR s.filled>0))
       )) AS external FROM app`,[asOf]);
  return other;
}

async function pricesFor(c:Client, asOf:string, runs:EvaluationRun[]) {
  const wanted = new Map<string,{market:Market;kind:Bar['kind'];symbol:string;since:string}>();
  for (const {market,day,inputs} of runs) {
    const add = (kind:Bar['kind'], symbol:string) => {
      const key = [market,kind,symbol].join(':');
      if (!wanted.has(key) || wanted.get(key)!.since > day) wanted.set(key,{market,kind,symbol,since:day});
    };
    for (const symbol of market === 'KR' ? ['KOSPI','KOSDAQ'] : ['SP500']) add('index',symbol);
    for (const i of inputs) if (i.kind === 'buy' || i.kind === 'sell' || i.kind === 'hold') add('stock',i.symbol);
  }
  if (!wanted.size) return [];
  const {rows} = await c.query<Bar>(`WITH ${bounds}
    SELECT DISTINCT ON (p.market,p.kind,p.symbol,p.day)
      p.market,p.kind,p.symbol,p.day::text,p.revision,p.observed_at AS "observedAt",p.session_close AS "sessionClose",
      p.open::float8,p.close::float8,p.adjustment,p.source
    FROM jsonb_to_recordset($2) AS w(market text,kind text,symbol text,since date)
    JOIN price_revisions p USING(market,kind,symbol)
    JOIN bounds b ON b.market=p.market
    WHERE p.day BETWEEN w.since AND b.today AND p.observed_at<=$1 AND p.session_close<=p.observed_at
    ORDER BY p.market,p.kind,p.symbol,p.day,p.observed_at DESC,p.revision DESC`,[asOf,JSON.stringify([...wanted.values()])]);
  return rows.map(p => ({...p, observedAt:new Date(p.observedAt).toISOString(),sessionClose:new Date(p.sessionClose).toISOString()}));
}

/** The caller owns a single READ ONLY REPEATABLE READ transaction. No live credential, model or KIS access. */
export async function loadEvaluationData(c:Client, asOf:string):Promise<EvaluationData> {
  const {rows:[schema]} = await c.query(`SELECT to_regclass('evaluation_runs') IS NOT NULL AS captured,
    to_regclass('price_revisions') IS NOT NULL AS revised`);
  const byMarker = await planningRuns(c,asOf,schema.captured);
  const orders = await executions(c,asOf,byMarker);
  const runs = [...byMarker.values()].sort((a,b) => a.day.localeCompare(b.day) || a.market.localeCompare(b.market));
  const other = await otherOrders(c,asOf);
  const prices = schema.revised ? await pricesFor(c,asOf,runs) : [];
  return {runs, orders, other, prices};
}
