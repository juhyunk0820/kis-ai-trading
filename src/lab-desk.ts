import { transaction } from './db.ts';
import { mode } from './config.ts';
import { portfolioHistory } from './performance.ts';
import { assetAllocation } from './asset-allocation.ts';
import { statusLabels, type ScoreStatus } from './scorecards.ts';

// Public summary for the Lab 운용 데스크. Lab is reachable from the internet, so this projection is an allow-list:
// returns and weights in percent, no KRW/USD amounts, quantities, prices, broker ids or report bodies.
// Everything is as of the end of the previous Seoul day (one day delay), so today's orders cannot be read from weights.

const seoulDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' });
const round = (n: number | null | undefined, digits = 2) => n == null || !Number.isFinite(n) ? null : Number(n.toFixed(digits));

export type DeskInput = {
  mode: string;
  now: Date;
  running: boolean;
  valuation: { as_of: Date | string; holdings: unknown; account_details: unknown; fx: unknown; cash_krw: unknown } | null;
  series: { day: string; valueKrw: number | null }[];
  cashFlows: { day: string; cash: number }[];
  fills: { day: string; market: string; symbol: string; name: string | null; side: string; quantity: number; filled: number }[];
  scorecards: { name: string; market: string; version: number; running: boolean; status: ScoreStatus; horizon: number | null; scored: number | null; avgPct: number | null; hitPct: number | null }[];
  reports: { kind: string; title: string; scheduledFor: Date | string; periodDate: string | null }[];
};

export function deskSummary(input: DeskInput) {
  const today = seoulDay.format(input.now);
  const returns = portfolioHistory(input.series, new Map(input.cashFlows.map((r) => [r.day, r.cash])), input.mode === 'fixture');
  const history = input.series.map((r, i) => ({ day: r.day, returnPct: round(returns[i]) })).filter((r) => r.day < today).slice(-365);
  const allocation = assetAllocation(input.valuation as Parameters<typeof assetAllocation>[0]);
  // Only a single combined denominator gives comparable weights; per-currency rings would reveal relative sizes oddly.
  const weights = allocation.scope === 'combined'
    ? allocation.groups[0].items.filter((i) => i.weightPct !== null && i.weightPct > 0).map((i) => ({
        kind: i.kind, label: i.label, market: i.market, symbol: i.symbol, weightPct: round(i.weightPct, 1),
      }))
    : [];
  const trades = input.fills.filter((f) => f.day < today && f.filled > 0).slice(0, 30).map((f) => ({
    day: f.day, market: f.market, symbol: f.symbol, name: f.name ?? f.symbol, side: f.side === 'sell' ? 'sell' : 'buy',
    fill: f.filled >= f.quantity ? 'full' : 'partial',
  }));
  return {
    schema: 1,
    scope: 'percent' as const,
    tradeDelayDays: 1,
    mode: input.mode,
    generatedAt: input.now.toISOString(),
    asOf: input.valuation ? new Date(input.valuation.as_of).toISOString() : null,
    running: input.running,
    returnPct: history.at(-1)?.returnPct ?? null,
    history,
    allocation: { available: allocation.scope === 'combined', items: weights },
    trades,
    strategies: input.scorecards.map((s) => ({
      name: s.name, market: s.market, version: s.version, running: s.running, status: statusLabels[s.status],
      horizonDays: s.horizon, scored: s.scored, avgPct: round(s.avgPct), hitPct: round(s.hitPct, 1),
    })),
    reports: input.reports.filter((r) => new Date(r.scheduledFor) <= input.now).slice(0, 6).map((r) => ({
      kind: r.kind, title: r.title, periodDate: r.periodDate, scheduledFor: new Date(r.scheduledFor).toISOString(),
    })),
  };
}

export async function labDesk(now = new Date()) {
  return transaction(async (c) => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const q = async <T,>(sql: string) => (await c.query(sql)).rows as T[];
    const today = seoulDay.format(now);
    const [valuation] = (await c.query(`SELECT as_of,holdings,account_details,fx,cash_krw FROM valuations
      WHERE (as_of AT TIME ZONE 'Asia/Seoul')::date < $1::date ORDER BY as_of DESC LIMIT 1`, [today])).rows as NonNullable<DeskInput['valuation']>[];
    const [settings] = await q<{ running: boolean }>('SELECT running FROM settings');
    const series = await q<DeskInput['series'][number]>(`SELECT DISTINCT ON ((as_of AT TIME ZONE 'Asia/Seoul')::date)
      ((as_of AT TIME ZONE 'Asia/Seoul')::date)::text AS day,nav::float8 AS "valueKrw" FROM valuations
      ORDER BY (as_of AT TIME ZONE 'Asia/Seoul')::date,as_of DESC`);
    const cashFlows = await q<DeskInput['cashFlows'][number]>('SELECT day::text,external_krw::float8 AS cash FROM returns_ledger');
    const fills = await q<DeskInput['fills'][number]>(`SELECT o.trading_date::text AS day,o.market,o.symbol,
      (SELECT name FROM latest_quotes l WHERE l.market=o.market AND l.symbol=o.symbol LIMIT 1) AS name,
      o.side,o.quantity,o.filled FROM orders o WHERE o.filled>0 ORDER BY o.trading_date DESC,o.created_at DESC LIMIT 60`);
    const scorecards = await q<DeskInput['scorecards'][number]>(`SELECT DISTINCT ON (k.strategy_id) s.name,s.market,k.version,
      s.status='signal' AS running,k.status,(k.data->>'horizon')::int AS horizon,(k.data->'signals'->>'scored')::int AS scored,
      (k.data->'signals'->>'avgPct')::float8 AS "avgPct",(k.data->'signals'->>'hitPct')::float8 AS "hitPct"
      FROM strategy_scorecards k JOIN strategies s ON s.id=k.strategy_id
      WHERE s.status IN ('signal','paused') ORDER BY k.strategy_id,k.version DESC,k.day DESC`);
    const reports = await q<DeskInput['reports'][number]>(`SELECT kind,title,scheduled_for AS "scheduledFor",period_date::text AS "periodDate"
      FROM reports WHERE kind IN ('market_brief','trade_review','portfolio_review') ORDER BY scheduled_for DESC,kind LIMIT 6`);
    return deskSummary({ mode, now, running: !!settings?.running, valuation: valuation ?? null, series, cashFlows, fills, scorecards, reports });
  });
}
