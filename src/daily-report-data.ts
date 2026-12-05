import type { PoolClient } from 'pg';
import { marketClock, type Session } from './market-calendar.ts';
import type { Market } from './kis/types.ts';
import { portfolioHistory, type DayValue } from './performance.ts';

export type ReportDays = Record<Market, Session | null>;
type Client = Pick<PoolClient, 'query'>;

// A date whose special hours have not been announced cannot establish the most recent close.
export function completedSession(market: Market, cutoff: Date): Session | null {
  for (let at = cutoff.getTime(); ; at -= 86_400_000) {
    const session = marketClock(market, new Date(at));
    if (session.phase === 'unknown') return null;
    if (session.close && Date.parse(session.close) <= cutoff.getTime()) return session;
  }
}

export interface IndexPoint {
  market: Market;
  symbol: string;
  name: string;
  price: number;
  pct: number | null;
  day: string | null;
  at: Date;
  quality: string;
  comparedAt?: Date;
  comparedDay?: string;
}
export const indexIds = {
  KOSPI: '코스피',
  KOSDAQ: '코스닥',
  NASDAQ: '나스닥 종합',
  DOW: '다우 산업평균',
  SP500: 'S&P 500',
};
export interface Headline {
  id: string;
  title: string;
  url: string | null;
  at: Date;
  allowed: boolean;
}
async function indexObservations(c: Client, market: Market, session: Session, cutoff: Date) {
  const rows = await c.query<IndexPoint>(
    `WITH samples AS (
        SELECT q.* FROM quotes q WHERE market=$1 AND currency='POINT' AND symbol=ANY($5::text[])
          AND as_of BETWEEN $2::timestamptz AND $3::timestamptz AND (source_time IS NULL OR source_time<=$3)
        UNION ALL
        SELECT prior.* FROM unnest($5::text[]) AS wanted(id)
        CROSS JOIN LATERAL (SELECT q.* FROM quotes q WHERE q.market=$1 AND q.symbol=wanted.id AND q.currency='POINT'
          AND q.as_of<$2 AND (q.source_time IS NULL OR q.source_time<=$3) ORDER BY as_of DESC,tick_no DESC LIMIT 1) prior
      ), observations AS (
        SELECT market, CASE symbol WHEN 'COMP' THEN 'NASDAQ' WHEN 'DJI' THEN 'DOW' WHEN 'SPX' THEN 'SP500' ELSE symbol END symbol,
          name, price::float8, daily_change_pct::float8 pct, as_of AS at, quality, tick_no,
          coalesce(to_char(source_day, 'YYYYMMDD'), substring(quality FROM '^지수 조회 · ([0-9]{8})$'),
            to_char(source_time AT TIME ZONE $4, 'YYYYMMDD')) AS day
        FROM samples
      )
      SELECT DISTINCT ON(symbol) market,symbol,name,price,pct,day,at,quality
      FROM observations WHERE day IS NULL OR day<=$6
      ORDER BY symbol,(day=$6) DESC NULLS LAST,day DESC NULLS LAST,at DESC,tick_no DESC`,
    [
      market,
      session.open,
      cutoff,
      market === 'KR' ? 'Asia/Seoul' : 'America/New_York',
      market === 'KR' ? ['KOSPI', 'KOSDAQ'] : ['NASDAQ', 'DOW', 'SP500', 'COMP', 'DJI', 'SPX'],
      session.date.replaceAll('-', ''),
    ],
  );
  return rows.rows;
}

export async function marketInputs(c: Client, cutoff: Date, days: ReportDays) {
  const points: IndexPoint[] = [];
  for (const market of ['KR', 'US'] as const) {
    const session = days[market];
    if (!session?.open || !session.close) continue;
    const current = await indexObservations(c, market, session, cutoff);
    const missing = current.filter(
      (p) =>
        p.pct === null && p.day === session.date.replaceAll('-', '') && p.at.getTime() >= Date.parse(session.close!),
    );
    if (missing.length) {
      const beforeOpen = new Date(Date.parse(session.open) - 1);
      const prior = completedSession(market, beforeOpen);
      if (prior?.close) {
        const prices = await indexObservations(c, market, prior, beforeOpen);
        for (const point of missing) {
          const previous = prices.find(
            (p) =>
              p.symbol === point.symbol &&
              p.day === prior.date.replaceAll('-', '') &&
              p.at.getTime() >= Date.parse(prior.close!),
          );
          if (previous && previous.price > 0) {
            point.pct = (point.price / previous.price - 1) * 100;
            point.comparedAt = previous.at;
            point.comparedDay = prior.date;
          }
        }
      }
    }
    points.push(...current);
  }
  const headlines = (
    await c.query<Headline>(
      `SELECT id,title,source_url AS url,as_of AS at,model_allowed AS allowed
    FROM research WHERE id NOT LIKE 'SBH-%' AND as_of BETWEEN ($1::timestamptz - interval '7 days') AND $1 AND received_at<=$1
    ORDER BY as_of DESC,id LIMIT 12`,
      [cutoff],
    )
  ).rows;
  return { points, headlines };
}

interface Decision {
  id: string;
  market: Market;
  symbol: string;
  name: string;
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
  reason: string;
  evidence: string[];
}
export interface OrderAt {
  id: string;
  origin: 'app' | 'broker';
  orderOrigin: string | null;
  market: Market;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  price: number | null;
  filled: number | null;
  amount: number | null;
  status: string | null;
  classification: string | null;
  cost: number | null;
  decision: string | null;
  eventReason: string | null;
  eventId: string | null;
}
export async function tradeInputs(c: Client, cutoff: Date, days: ReportDays) {
  const params = [days.KR?.date ?? null, days.US?.date ?? null, cutoff];
  const sessions = `(VALUES ('KR'::text,$1::date),('US'::text,$2::date)) AS sess(market,day)`;
  const decisions = (
    await c.query<Decision>(
      `SELECT c.id,c.market,c.symbol,c.name,c.side,c.quantity,c.price::float8,c.reason,c.evidence
    FROM candidates c JOIN ${sessions} ON c.market=sess.market AND c.trading_date=sess.day
    WHERE c.origin='strategy' AND c.created_at<=$3 ORDER BY c.market,c.created_at,c.id`,
      params,
    )
  ).rows;
  const plans = (
    await c.query<{ market: Market; value: { shortlist: number; picks: number } }>(
      `SELECT sess.market,w.value
    FROM worker_state w JOIN ${sessions} ON w.key='plan-'||sess.market||'-'||sess.day::text WHERE w.updated_at<=$3`,
      params,
    )
  ).rows;
  const orders = (
    await c.query<OrderAt>(
      `WITH subjects AS (
      SELECT 'app' AS origin,o.id,o.market,o.symbol,o.side,o.quantity,o.candidate_id AS decision
      FROM orders o JOIN ${sessions} ON o.market=sess.market AND o.trading_date=sess.day WHERE o.created_at<=$3
      UNION ALL
      SELECT 'broker',e.id,e.market,e.symbol,e.side,e.quantity,NULL
      FROM external_order_observations e JOIN ${sessions} ON e.market=sess.market AND e.trading_date=sess.day WHERE e.first_seen<=$3
        AND NOT EXISTS (
          SELECT 1 FROM orders a JOIN LATERAL (
            SELECT filled FROM report_order_states WHERE origin='app' AND order_id=a.id AND observed_at<=$3
            ORDER BY observed_at DESC,sequence DESC LIMIT 1
          ) state ON true
          WHERE a.market=e.market AND a.trading_date=e.trading_date AND a.created_at<=$3
            AND kis_broker_key(a.broker_id)=kis_broker_key(e.broker_id) AND a.symbol=e.symbol AND a.side=e.side AND a.quantity=e.quantity
            AND (a.branch IS NULL OR e.branch IS NULL OR kis_broker_key(a.branch)=kis_broker_key(e.branch))
            AND (e.limit_price IS NULL OR a.price=e.limit_price) AND state.filled>=e.filled
        )
    )
    SELECT x.origin,x.id,x.market,x.symbol,x.side,x.quantity::float8,x.decision,
      (SELECT origin FROM candidates c WHERE c.id=x.decision) AS "orderOrigin",
      h.limit_price::float8 AS price,h.filled::float8,h.filled_amount::float8 AS amount,h.cost_basis::float8 AS cost,h.status,h.classification,
      e.detail AS "eventReason",e.event_key AS "eventId"
    FROM subjects x LEFT JOIN LATERAL (
      SELECT * FROM report_order_states WHERE order_id=x.id AND origin=x.origin AND observed_at<=$3
      ORDER BY observed_at DESC,sequence DESC LIMIT 1
    ) h ON true LEFT JOIN LATERAL (
      SELECT event_key,detail FROM journal WHERE order_id=x.id AND x.origin='app' AND occurred_at<=$3
      AND ((event='거절' AND h.status='rejected') OR (event='미전송' AND h.status='not_sent'))
      ORDER BY occurred_at DESC,id DESC LIMIT 1
    ) e ON true ORDER BY x.market,x.origin,x.symbol,x.id`,
      params,
    )
  ).rows;
  return { decisions, plans, orders };
}

export interface Position {
  market: Market;
  symbol: string;
  name: string;
  quantity: number;
  weightPct: number | null;
  currency?: string;
  marketValue?: number | null;
  averagePrice?: number | null;
  valueKrw: number | null;
}
interface Valuation {
  id: string;
  at: Date;
  nav: number | null;
  cash: number | null;
  fx: number | null;
  holdings: Position[];
  details: { cash?: { KRW: number | null; USD: number | null }; overseasSecuritiesKrw?: number | null } | null;
}
export async function portfolioInputs(c: Client, cutoff: Date, fixture: boolean) {
  const account = (
    await c.query<Valuation>(
      `SELECT id::text,as_of AS at,nav::float8,cash_krw::float8 AS cash,
    fx::float8,holdings,account_details AS details FROM valuations WHERE as_of<=$1 ORDER BY as_of DESC LIMIT 1`,
      [cutoff],
    )
  ).rows[0];
  const series = (
    await c.query<DayValue>(
      `SELECT DISTINCT ON ((as_of AT TIME ZONE 'Asia/Seoul')::date)
    ((as_of AT TIME ZONE 'Asia/Seoul')::date)::text AS day,nav::float8 AS "valueKrw" FROM valuations
    WHERE as_of<=$1 ORDER BY (as_of AT TIME ZONE 'Asia/Seoul')::date,as_of DESC`,
      [cutoff],
    )
  ).rows;
  const flows = (
    await c.query<{ day: string; net: number }>(
      `SELECT DISTINCT ON (f.day) day::text,external_krw::float8 AS net
    FROM report_cash_flow_reviews f WHERE reviewed_at<=$1 AND day<=($1::timestamptz AT TIME ZONE 'Asia/Seoul')::date
    ORDER BY f.day,reviewed_at DESC,sequence DESC`,
      [cutoff],
    )
  ).rows;
  const returns = portfolioHistory(series, new Map(flows.map((f) => [f.day, f.net])), fixture);
  return {
    account,
    returnPct: returns.at(-1) ?? null,
    firstDay: series.find((v) => v.valueKrw !== null && v.valueKrw > 0)?.day ?? null,
  };
}
