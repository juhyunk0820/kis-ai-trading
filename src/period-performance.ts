import type { PoolClient } from 'pg';
import { mode } from './config.ts';
import { bindScope } from './ontology.ts';
import { loadPortfolio } from './evaluation-nav.ts';
import { buildPeriods, type Balance, type IndexClose } from './period-performance-data.ts';
import { periodEvidence,type PrivateOrder } from './performance-evidence.ts';

/** Call in one read-only repeatable-read transaction. All dates are Seoul calendar
 * days. Select only the last balance per day, preserving exact review timestamps. */
export async function periodPerformance(c:PoolClient, asOf:Date) {
  const cutoff=asOf.toISOString();
  const scope=mode==='paper'?await bindScope(c):null;
  const reviews=scope?await loadPortfolio(c,cutoff,scope):[];
  const balances=(await c.query<Balance>(`
    SELECT DISTINCT ON ((as_of AT TIME ZONE 'Asia/Seoul')::date)
      (as_of AT TIME ZONE 'Asia/Seoul')::date::text AS day,
      to_char(as_of AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
      nav::float8, cash_krw::float8, fx::float8, holdings, account_details
    FROM valuations
    WHERE as_of <= $1::timestamptz AND (recorded_at IS NULL OR recorded_at <= $1::timestamptz)
    ORDER BY (as_of AT TIME ZONE 'Asia/Seoul')::date, as_of DESC`,[cutoff])).rows;
  if(!balances.length)return {asOf:cutoff,symbols:[],days:[]};
  // One terminal cumulative snapshot per app order. Broker-only observations
  // cannot establish a unique execution or a fill price and block that interval.
  // Never send broker IDs, costs, statement details or the scope to clients.
  const orders=(await c.query<PrivateOrder>(`
    WITH app AS (
      SELECT o.market,o.symbol,o.exchange,o.trading_date::text AS day,o.side,o.quantity::float8 AS qty,
             h.status,h.filled::float8,h.filled_amount::float8 AS amount,h.observed_at AS observed,
             o.created_at AS created,o.broker_id,o.branch,
             -- Keep a legacy unknown distinct from a missing or ambiguous ID.
             CASE WHEN nullif(btrim(o.broker_id),'') IS NOT NULL AND
                count(*) OVER (PARTITION BY o.market,o.trading_date,kis_broker_key(o.broker_id))=1
                THEN h.has_receipt ELSE false END AS receipt
      FROM orders o LEFT JOIN LATERAL (
        SELECT status,filled,filled_amount,observed_at,has_receipt FROM report_order_states
        WHERE origin='app' AND order_id=o.id AND observed_at <= $1
        ORDER BY observed_at DESC,sequence DESC LIMIT 1
      ) h ON true
      WHERE o.created_at <= $1 AND o.trading_date >= $2::date-2
    )
    SELECT *, false AS external FROM app
    WHERE status IS NULL OR filled<>0 OR status NOT IN ('not_sent','rejected','cancelled')
    UNION ALL
    SELECT market,symbol,NULL::text AS exchange,trading_date::text AS day,side,quantity::float8,status,filled::float8,
           filled_amount::float8 AS amount,last_seen AS observed,first_seen AS created,
           CASE WHEN last_seen<=$1 THEN broker_id END,branch,false,true
    FROM external_order_observations
    WHERE first_seen <= $1 AND trading_date >= $2::date-2`,[cutoff,balances[0].day])).rows;
  const indices=(await c.query<IndexClose>(`
    SELECT DISTINCT ON (symbol,day) symbol,day::text AS day,close::float8,session_close AS "sessionClose"
    FROM price_revisions WHERE kind='index' AND source='kis.indexDaily'
      AND ((market='KR' AND symbol='KOSPI') OR (market='US' AND symbol='SP500'))
      AND observed_at <= $1 AND day >= $2::date-14
    ORDER BY symbol,day,revision DESC`,[cutoff,balances[0].day])).rows;
  const evidence=scope?await periodEvidence(c,scope,balances[0].day,cutoff,orders):null;
  return buildPeriods({asOf,balances,orders:evidence?.orders??orders,evidence:evidence?.summary,indices,reviews});
}
