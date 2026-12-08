import { transaction } from './db.ts';
import { mode } from './config.ts';
import { portfolioHistory } from './performance.ts';
import { assetAllocation } from './asset-allocation.ts';
import { statusLabels, type ScoreStatus } from './scorecards.ts';
import { signalKinds, signalScorecard, type Check, type SignalKind } from './market-signals.ts';
import { listRecommended } from './recommend.ts';
import { lastClosedSession } from './market-calendar.ts';
import type { Market } from './kis/types.ts';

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
  showcase?: ShowcaseInput;
};

// ---------- 시그널·전략 쇼케이스 ----------
// Market-wide signals, the signal scorecard and the recommended strategies are about the market, not the account, so Lab
// may show them to every visitor. Still an allow-list: no holdings flag (and no held-first ordering), no strategy ids.
type Part = { returnPct: number; maxDrawdownPct: number; trades: number; winRatePct: number | null };
type RecommendedRow = {
  name: string; basketLabel: string; entry: string; filter: string; exit: string; promotedAt: Date | string | null;
  demotedAt: Date | string | null; demoteReason: string | null;
  result: { from: string; split: string; to: string; symbols: number; trades: number; train: Part; validate: Part; hold: { train: Part; validate: Part };
    ratio: { strategy: number; hold: number }; checks: { label: string; pass: boolean; detail: string }[]; equity: { day: string; s: number; h: number }[] } | null;
  since: { since: string; trades: number; winRatePct: number | null; returnPct: number; holdPct: number } | null;
};
export type ShowcaseInput = {
  signals: { market: Market; day: string | null; counts: Record<string, number>; items: { symbol: string; name: string; kind: SignalKind; close: number; checks: Check[] }[] }[];
  scorecards: { market: Market; from: string; to: string; note: string; kinds: { kind: SignalKind; label: string; side: string; about: string; count: number; symbols: number;
    n: number[]; avg: (number | null)[]; hit5: number | null; bench5: number | null; excess5: number | null; verdict: string }[] }[];
  recommended: { market: Market; combos: number; note: string; lastRun: { day: string; summary: { baskets: { id: string; label: string; symbols: number; tested: number; passed: number }[] } } | null;
    waiting: { label: string; ready: number; need: number }[]; active: RecommendedRow[]; demoted: RecommendedRow[] }[];
};

const kindOrder = Object.keys(signalKinds) as SignalKind[];
const dayOf = (v: Date | string | null) => (v == null ? null : new Date(v).toISOString().slice(0, 10));
const part = (p: Part | undefined) => (p ? { returnPct: round(p.returnPct), maxDrawdownPct: round(p.maxDrawdownPct), trades: p.trades, winRatePct: round(p.winRatePct, 1) } : null);
/** At most `max` points, always keeping the last one. */
const thin = <T,>(list: T[], max: number) => { const step = Math.max(1, Math.ceil(list.length / max)); return list.filter((_, i) => i % step === 0 || i === list.length - 1); };

export function showcaseSummary(input: ShowcaseInput) {
  return {
    signals: input.signals.map((m) => ({
      market: m.market, day: m.day,
      counts: kindOrder.map((kind) => ({ kind, label: signalKinds[kind].label, side: signalKinds[kind].side, n: m.counts[kind] ?? 0 })),
      items: m.items.slice(0, 24).map((i) => ({
        symbol: i.symbol, name: i.name, kind: i.kind, label: signalKinds[i.kind].label, side: signalKinds[i.kind].side, close: round(i.close),
        checks: i.checks.slice(0, 3).map((c) => ({ label: c.label, op: c.op, value: round(c.value), refLabel: c.refLabel, ref: round(c.ref) })),
      })),
    })),
    scorecards: input.scorecards.map((m) => ({
      market: m.market, from: m.from, to: m.to, note: m.note,
      kinds: m.kinds.map((k) => ({ kind: k.kind, label: k.label, side: k.side, about: k.about, count: k.count, symbols: k.symbols,
        n5: k.n[1] ?? 0, avg: k.avg.slice(0, 3).map((v) => round(v)), hit5: round(k.hit5, 1), excess5: round(k.excess5), verdict: k.verdict })),
    })),
    recommended: input.recommended.map((m) => ({
      market: m.market, combos: m.combos, note: m.note, lastRun: m.lastRun?.day ?? null,
      baskets: (m.lastRun?.summary.baskets ?? []).map((b) => ({ label: b.label, symbols: b.symbols, tested: b.tested, passed: b.passed })),
      waiting: m.waiting.map((w) => ({ label: w.label, ready: w.ready, need: w.need })),
      active: m.active.slice(0, 12).map((r) => ({
        name: r.name, basket: r.basketLabel, entry: r.entry, filter: r.filter, exit: r.exit, promotedAt: dayOf(r.promotedAt),
        test: r.result ? { from: r.result.from, split: r.result.split, to: r.result.to, symbols: r.result.symbols, trades: r.result.trades,
          train: part(r.result.train), validate: part(r.result.validate), holdTrain: part(r.result.hold?.train), holdValidate: part(r.result.hold?.validate),
          ratio: { strategy: round(r.result.ratio.strategy), hold: round(r.result.ratio.hold) },
          checks: r.result.checks.map((c) => ({ label: c.label, pass: c.pass, detail: c.detail })),
          curve: thin(r.result.equity, 80).map((e) => ({ day: e.day, s: round(e.s), h: round(e.h) })) } : null,
        since: r.since ? { since: r.since.since, trades: r.since.trades, winRatePct: round(r.since.winRatePct, 1), returnPct: round(r.since.returnPct), holdPct: round(r.since.holdPct) } : null,
      })),
      demoted: m.demoted.slice(0, 12).map((r) => ({ name: r.name, basket: r.basketLabel, entry: r.entry, filter: r.filter, exit: r.exit,
        demotedAt: dayOf(r.demotedAt), reason: r.demoteReason })),
    })),
  };
}

const markets: Market[] = ['KR', 'US'];
/** The newest closed day's signals, kind order then largest companies first. Unlike marketSignalDay, holdings never reorder it. */
async function signalDay(c: Parameters<Parameters<typeof transaction>[0]>[0], market: Market, now: Date): Promise<ShowcaseInput['signals'][number]> {
  const last = lastClosedSession(market, now);
  const day = (await c.query<{ d: string | null }>('SELECT max(day)::text AS d FROM market_signals WHERE market=$1 AND day<=$2::date',
    [market, last?.date ?? '9999-12-31'])).rows[0]?.d ?? null;
  if (!day) return { market, day: null, counts: {}, items: [] };
  const counts = Object.fromEntries((await c.query<{ kind: string; n: number }>(
    'SELECT kind,count(*)::int AS n FROM market_signals WHERE market=$1 AND day=$2::date GROUP BY kind', [market, day])).rows.map((r) => [r.kind, r.n]));
  const { rows } = await c.query<ShowcaseInput['signals'][number]['items'][number]>(
    `SELECT m.symbol,i.name,m.kind,m.close::float8 AS close,m.checks FROM market_signals m JOIN instruments i ON i.market=m.market AND i.symbol=m.symbol
     LEFT JOIN instrument_meta meta ON meta.market=m.market AND meta.symbol=m.symbol
     WHERE m.market=$1 AND m.day=$2::date ORDER BY array_position($3::text[],m.kind),meta.market_cap_krw DESC NULLS LAST,m.symbol LIMIT 24`,
    [market, day, kindOrder]);
  return { market, day, counts, items: rows };
}

export async function showcaseInput(c: Parameters<Parameters<typeof transaction>[0]>[0], now: Date): Promise<ShowcaseInput> {
  const out: ShowcaseInput = { signals: [], scorecards: [], recommended: [] };
  for (const market of markets) {
    out.signals.push(await signalDay(c, market, now));
    out.scorecards.push(await signalScorecard(market, '1y', now, c));
    out.recommended.push(await listRecommended(market, c) as unknown as ShowcaseInput['recommended'][number]);
  }
  return out;
}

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
    showcase: input.showcase ? showcaseSummary(input.showcase) : null,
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
    const showcase = await showcaseInput(c, now);
    return deskSummary({ mode, now, running: !!settings?.running, valuation: valuation ?? null, series, cashFlows, fills, scorecards, reports, showcase });
  });
}
