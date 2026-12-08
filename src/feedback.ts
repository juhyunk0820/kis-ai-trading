// Feedback v0: how the AI's earlier pre-open decisions turned out, summarised for the next decision.
// The numbers come from stored orders and daily closes. The model only reads them.
import type { PoolClient } from 'pg';
import type { Market } from './kis/types.ts';

export const feedbackWindowDays = 90;
export const horizons = [1, 5, 20] as const;

export type DecisionOutcome = {
  tradingDate: string;
  symbol: string;
  company: string;
  side: 'buy' | 'sell';
  strategyVersion: number | null;
  quantity: number;
  filled: number;
  limitPrice: number;
  fillPrice: number | null;
  /** Closes of the decision session (1st) and the following sessions, oldest first, at most 20. */
  closes: number[];
};

const round = (v: number) => Number(v.toFixed(2));
/**
 * Return in the decision's direction, in percent, at the close of the Nth session counting the decision day as 1.
 * The entry is the average fill price; an unfilled decision is measured from its limit price.
 */
export function directionalReturn(o: DecisionOutcome, sessions: number): number | null {
  const close = o.closes[sessions - 1];
  const entry = o.fillPrice ?? o.limitPrice;
  if (close === undefined || !(close > 0) || !(entry > 0)) return null;
  const move = (close / entry - 1) * 100;
  return round(o.side === 'buy' ? move : -move);
}
type Stats = { count: number; fillRate: number | null; [key: string]: number | null };
function stats(rows: DecisionOutcome[]): Stats {
  const out: Stats = { count: rows.length, fillRate: null };
  const filled = rows.filter((r) => r.filled > 0).length;
  out.fillRate = rows.length ? round((filled / rows.length) * 100) : null;
  for (const n of horizons) {
    const values = rows.map((r) => directionalReturn(r, n)).filter((v): v is number => v !== null);
    out['measured' + n + 'd'] = values.length;
    out['avg' + n + 'dPct'] = values.length ? round(values.reduce((a, b) => a + b, 0) / values.length) : null;
    out['hit' + n + 'dPct'] = values.length ? round((values.filter((v) => v > 0).length / values.length) * 100) : null;
  }
  return out;
}
export function summarizeFeedback(rows: DecisionOutcome[], currentVersion: number | null) {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => b.tradingDate.localeCompare(a.tradingDate) || a.symbol.localeCompare(b.symbol));
  return {
    windowDays: feedbackWindowDays,
    note: '판단 방향 기준 수익률(%). 매수는 상승, 매도는 하락 회피가 양수. 기준가는 평균 체결가, 미체결은 지정가. 1d는 판단일 종가, 5d·20d는 판단일 포함 거래일 수.',
    all: stats(rows),
    buy: stats(rows.filter((r) => r.side === 'buy')),
    sell: stats(rows.filter((r) => r.side === 'sell')),
    currentStrategy: currentVersion === null ? null :
      { version: currentVersion, ...stats(rows.filter((r) => r.strategyVersion === currentVersion)) },
    recent: sorted.slice(0, 15).map((r) => ({
      date: r.tradingDate, symbol: r.symbol, company: r.company, side: r.side,
      fill: r.filled <= 0 ? 'none' : r.filled >= r.quantity ? 'all' : 'partial',
      r1dPct: directionalReturn(r, 1), r5dPct: directionalReturn(r, 5), r20dPct: directionalReturn(r, 20),
    })),
  };
}
export type Feedback = NonNullable<ReturnType<typeof summarizeFeedback>>;

/** Strategy decisions of the last 90 days before `day`, with their fills and later closes. */
export async function decisionOutcomes(client: Pick<PoolClient, 'query'>, market: Market, day: string) {
  const { rows } = await client.query(
    `SELECT c.trading_date::text AS "tradingDate",c.symbol,c.name AS company,c.side,c.strategy_version AS "strategyVersion",
       c.quantity,coalesce(o.filled,0) AS filled,c.price::float8 AS "limitPrice",
       CASE WHEN o.filled>0 AND o.filled_amount>0 THEN (o.filled_amount/o.filled)::float8 END AS "fillPrice",
       coalesce(p.closes,'{}') AS closes
     FROM candidates c LEFT JOIN orders o ON o.candidate_id=c.id
     CROSS JOIN LATERAL (SELECT array_agg(close::float8 ORDER BY day) AS closes FROM (
       SELECT day,close FROM daily_prices d WHERE d.market=c.market AND d.symbol=c.symbol
         AND d.day>=c.trading_date AND d.day<$2::date ORDER BY day LIMIT 20) s) p
     WHERE c.market=$1 AND c.origin='strategy' AND c.source IS DISTINCT FROM 'adopted' AND c.trading_date<$2::date
       AND c.trading_date>=$2::date-$3::int AND c.price>0
     ORDER BY c.trading_date,c.symbol`,
    [market, day, feedbackWindowDays],
  );
  return rows as DecisionOutcome[];
}
