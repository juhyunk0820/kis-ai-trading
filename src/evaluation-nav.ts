import type { PoolClient } from 'pg';
import type { PortfolioInput } from './evaluation-portfolio.ts';

/** Only completed Seoul days. A later owner correction must not change an older
 * evaluation. The review log includes the original returns_ledger rows. */
export async function loadPortfolio(c: Pick<PoolClient, 'query'>, asOf: string): Promise<PortfolioInput> {
  const { rows } = await c.query<PortfolioInput[number]>(`
    WITH daily AS (
      SELECT DISTINCT ON ((as_of AT TIME ZONE 'Asia/Seoul')::date)
        (as_of AT TIME ZONE 'Asia/Seoul')::date AS day, nav, fx, holdings, account_details AS details
      FROM valuations
      WHERE as_of < date_trunc('day', $1::timestamptz, 'Asia/Seoul')
      ORDER BY (as_of AT TIME ZONE 'Asia/Seoul')::date, as_of DESC
    )
    SELECT d.day::text AS day,d.nav::float8 AS "navKrw",f.external_krw::float8 AS "externalKrw",
      CASE WHEN holdings @> '[{"market":"US"}]' OR holdings @> '[{"currency":"USD"}]'
             OR (jsonb_typeof(details #> '{cash,USD}')='number' AND details #> '{cash,USD}' <> '0'::jsonb)
             OR (jsonb_typeof(details->'overseasSecuritiesKrw')='number' AND details->'overseasSecuritiesKrw' <> '0'::jsonb)
           THEN true
           WHEN details #> '{cash,USD}' = '0'::jsonb AND details->'overseasSecuritiesKrw' = '0'::jsonb THEN false
      END AS "usdExposure",
      d.fx::float8 AS fx,
      CASE WHEN details->>'mode' IN ('paper','live') AND details->'exchangeRateUsdKrw'=to_jsonb(fx)
           THEN 'KIS' END AS "fxSource",
      -- A review records the amount, not the instant of transfer. Valuations
      -- also lack a fee/tax reconciliation and a matched daily risk-free series.
      NULL::boolean AS "flowAtEnd", NULL::boolean AS "costsIncluded", NULL::float8 AS "riskFreeDaily"
    FROM daily d LEFT JOIN LATERAL (
      SELECT external_krw FROM report_cash_flow_reviews
      WHERE day=d.day AND reviewed_at <= $1::timestamptz
      ORDER BY reviewed_at DESC, sequence DESC LIMIT 1
    ) f ON true
    ORDER BY d.day`, [asOf]);
  return rows;
}
