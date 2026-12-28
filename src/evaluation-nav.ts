import type { PoolClient } from 'pg';
import type { PortfolioInput } from './evaluation-portfolio.ts';
import {applyReview,parseReview,type Review} from './nav-review.ts';

/** Only completed Seoul days. A later owner correction must not change an older
 * evaluation. The review log includes the original returns_ledger rows. */
export async function loadPortfolio(c: Pick<PoolClient, 'query'>, asOf: string,scope?:string,raw=false): Promise<PortfolioInput> {
  const { rows } = await c.query<PortfolioInput[number]>(`
    WITH daily AS (
      SELECT DISTINCT ON ((as_of AT TIME ZONE 'Asia/Seoul')::date)
        (as_of AT TIME ZONE 'Asia/Seoul')::date AS day, as_of, nav, fx, holdings, account_details AS details
      FROM valuations
      WHERE as_of < date_trunc('day', $1::timestamptz, 'Asia/Seoul')
      ${scope?'AND (recorded_at IS NULL OR recorded_at <= $1::timestamptz)':''}
      ORDER BY (as_of AT TIME ZONE 'Asia/Seoul')::date, as_of DESC
    )
    SELECT d.day::text AS day,to_char(d.as_of AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "valuationAt",
      d.nav::float8 AS "navKrw",f.external_krw::float8 AS "externalKrw",
      CASE WHEN holdings @> '[{"market":"US"}]' OR holdings @> '[{"currency":"USD"}]'
             OR (jsonb_typeof(details #> '{cash,USD}')='number' AND details #> '{cash,USD}' <> '0'::jsonb)
             OR (jsonb_typeof(details->'overseasSecuritiesKrw')='number' AND details->'overseasSecuritiesKrw' <> '0'::jsonb)
           THEN true
           WHEN details #> '{cash,USD}' = '0'::jsonb AND details->'overseasSecuritiesKrw' = '0'::jsonb THEN false
      END AS "usdExposure",
      d.fx::float8 AS fx,
      CASE WHEN details->>'mode' IN ('paper','live') AND details->'exchangeRateUsdKrw'=to_jsonb(fx)
           THEN 'KIS' END AS "fxSource",
      -- Legacy reviews only record a net amount. Never infer timing or costs.
      NULL::boolean AS "flowAtEnd", NULL::boolean AS "costsIncluded", NULL::float8 AS "riskFreeDaily"
    FROM daily d LEFT JOIN LATERAL (
      SELECT external_krw FROM report_cash_flow_reviews
      WHERE day=d.day AND reviewed_at <= $1::timestamptz
      ORDER BY reviewed_at DESC, sequence DESC LIMIT 1
    ) f ON true
    ORDER BY d.day`, [asOf]);
  if(!scope||!rows.length||raw)return rows;
  const reviews=await c.query<{day:string;at:string;start:string|null;review:Review}>(`
    SELECT DISTINCT ON (r.day) r.day::text AS day,
      to_char(valuation_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
      to_char(previous_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS start,
      statement || jsonb_build_object('revision',revision,'reviewedAt',reviewed_at) AS review
    FROM daily_nav_reviews r WHERE scope=$1 AND reviewed_at <= $2::timestamptz
    ORDER BY r.day,revision DESC`,[scope,asOf]);
  const byDay=new Map(reviews.rows.map(r=>[r.day,r]));
  return rows.map((row,index)=>{
    const latest=byDay.get(row.day);
    if(!latest||latest.at!==row.valuationAt||latest.start!==(rows[index-1]?.valuationAt??null))return row;
    const r=latest.review;
    const statement=parseReview({...r},row);
    return applyReview(row,{...statement,revision:r.revision,reviewedAt:new Date(r.reviewedAt).toISOString()});
  });
}
