// 과거 일봉 채우기와 지수 일봉 수집.
// Daily history is kept in the database (daily_prices, index_daily) and grows backwards one KIS page at a time
// until each instrument reaches the target depth or its listing date. Everything that reads prices (charts,
// backtests, signals) reads these tables first, so KIS is only asked for what is still missing.
import type { PoolClient } from 'pg';
import { atomic, db } from './db.ts';
import { appendPriceRevisions } from './price-revisions.ts';
import { marketClock } from './market-calendar.ts';
import { saveHistory } from './market-data.ts';
import { tapeSymbols } from './market-tape.ts';
import { recordEvent } from './events.ts';
import { registerTools, type AxTool } from './ax-registry.ts';
import type { IndexDay, IndexSymbol } from './kis/client.ts';
import type { DailyPrice, Market } from './kis/types.ts';

type Client = Pick<PoolClient, 'query'>;
export type HistorySource = {
  daily(market: Market, symbol: string, exchange?: string, asOf?: string): Promise<DailyPrice[]>;
  indexDaily(symbol: IndexSymbol, asOf: string): Promise<IndexDay[]>;
};

/** How far back history is filled: enough for a training and a validation period of a few years each. */
export const historyYears = 5;
export const indexNames: Record<IndexSymbol, string> = { KOSPI: '코스피', KOSDAQ: '코스닥', NASDAQ: '나스닥 종합', DOW: '다우존스', SP500: 'S&P 500' };
const indexSymbols = Object.keys(indexNames) as IndexSymbol[];
const indexMarket = (s: IndexSymbol): Market => (s === 'KOSPI' || s === 'KOSDAQ' ? 'KR' : 'US');
const INDEX = 'INDEX';

const ymd = (day: string) => day.replaceAll('-', '');
const iso = (d: string) => (d.includes('-') ? d : d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8));
function dayBefore(day: string) {
  const d = new Date(iso(day) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
export function historyTarget(now: Date) {
  const d = new Date(now);
  d.setUTCFullYear(d.getUTCFullYear() - historyYears);
  return d.toISOString().slice(0, 10);
}
/** The exchange's calendar day at `now`, as the newest day a first request may ask for. */
function exchangeDay(market: Market, now: Date) {
  return marketClock(market, now).date;
}

/** US has no market cap in the masters, so holdings, the ticker strip and symbols strategies use go first. */
async function prioritySymbols(c: Client, market: Market) {
  const held = ((await c.query<{ holdings: { market: string; symbol: string }[] }>('SELECT holdings FROM valuations ORDER BY as_of DESC LIMIT 1')).rows[0]?.holdings ?? [])
    .filter((h) => h.market === market).map((h) => h.symbol);
  const tape = tapeSymbols.filter((t) => t.market === market && t.kind === 'stock').map((t) => t.symbol);
  const used = (await c.query<{ symbol: string }>(
    `SELECT DISTINCT unnest(signal_symbols) AS symbol FROM strategies WHERE market=$1
     UNION SELECT DISTINCT r.symbol FROM backtest_runs r JOIN strategies s ON s.id=r.strategy_id WHERE s.market=$1`, [market])).rows.map((r) => r.symbol);
  const watched = (await c.query<{ symbol: string }>('SELECT symbol FROM watchlist WHERE market=$1', [market])).rows.map((r) => r.symbol);
  return [...new Set([...held, ...watched, ...tape, ...used])];
}

/** Longest calendar gap between two stored days that still counts as continuous (holidays, long breaks). */
const continuousGapDays = 12;
/**
 * Oldest day of the newest run of stored days without a gap longer than continuousGapDays, if that run ends
 * within continuousGapDays of `today`. Null means nothing usable is stored and the backfill starts from today.
 */
export async function contiguousStart(c: Client, market: Market, symbol: string, today: string) {
  const { rows: [r] } = await c.query<{ start: string | null }>(
    `WITH d AS (SELECT day, day - lag(day) OVER (ORDER BY day) AS gap FROM daily_prices WHERE market=$1 AND symbol=$2),
          head AS (SELECT max(day) AS latest FROM d)
     SELECT CASE WHEN head.latest >= $3::date - $4::int
       THEN coalesce((SELECT max(day) FROM d WHERE gap > $4::int), (SELECT min(day) FROM d)) END::text AS start
     FROM head`, [market, symbol, today, continuousGapDays]);
  return r?.start ?? null;
}

/** The next instrument of a market whose stored history does not reach the target yet. */
export async function nextBackfill(c: Client, market: Market, target: string, now: Date) {
  const first = await prioritySymbols(c, market);
  const { rows } = await c.query<{ exchange: string; symbol: string; name: string; earliest: string | null; known: boolean }>(
    `SELECT i.exchange,i.symbol,i.name,h.earliest::text AS earliest,h.symbol IS NOT NULL AS known
     FROM instruments i
     LEFT JOIN history_coverage h ON h.market=i.market AND h.symbol=i.symbol
     LEFT JOIN instrument_meta m ON m.market=i.market AND m.symbol=i.symbol
     WHERE i.market=$1 AND i.active AND NOT coalesce(h.complete,false) AND (h.next_try IS NULL OR h.next_try<=now())
       AND (h.earliest IS NULL OR h.earliest>$2::date)
     ORDER BY i.symbol=ANY($3::text[]) DESC, m.market_cap_krw DESC NULLS LAST, i.symbol LIMIT 1`, [market, target, first]);
  const item = rows[0];
  if (!item) return null;
  // First visit: start below the newest gap-free run of stored days, and only when that run reaches the present.
  // Older isolated pages (a chart scrolled far back) are not proof of the days between them and today.
  if (!item.known) item.earliest = await contiguousStart(c, market, item.symbol, exchangeDay(market, now));
  return { market, exchange: item.exchange, symbol: item.symbol, name: item.name, earliest: item.earliest };
}

async function putCoverage(c: Client, market: string, symbol: string, v: { earliest: string | null; latest: string | null; complete: boolean; failed?: boolean }) {
  await c.query(
    `INSERT INTO history_coverage(market,symbol,earliest,latest,complete,attempts,next_try,updated_at)
     VALUES($1,$2,$3::date,$4::date,$5,CASE WHEN $6 THEN 1 ELSE 0 END,CASE WHEN $6 THEN now()+interval '6 hours' END,now())
     ON CONFLICT(market,symbol) DO UPDATE SET
       earliest=coalesce(least(excluded.earliest,history_coverage.earliest),excluded.earliest,history_coverage.earliest),
       latest=coalesce(greatest(excluded.latest,history_coverage.latest),excluded.latest,history_coverage.latest),
       complete=excluded.complete, next_try=excluded.next_try,
       attempts=CASE WHEN $6 THEN history_coverage.attempts+1 ELSE 0 END, updated_at=now()`,
    [market, symbol, v.earliest, v.latest, v.complete, v.failed ?? false]);
}

/**
 * One KIS call that extends one instrument's history backwards. A page that adds nothing older means the
 * listing date was reached. A failed call is retried six hours later so one bad symbol cannot stall the rest.
 */
export async function backfillStep(source: HistorySource, market: Market, now: Date, c: Client = db) {
  const target = historyTarget(now);
  const item = await nextBackfill(c, market, target, now);
  if (!item) return null;
  const asOf = item.earliest ? dayBefore(item.earliest) : exchangeDay(market, now);
  let prices: DailyPrice[];
  try {
    prices = await source.daily(market, item.symbol, item.exchange, ymd(asOf));
  } catch {
    await putCoverage(c, market, item.symbol, { earliest: item.earliest, latest: null, complete: false, failed: true });
    return { symbol: item.symbol, added: 0, failed: true };
  }
  if (prices.length) await saveHistory(item, prices, now, false, { observedAt: new Date() });
  const oldest = prices.length ? iso(prices[0].tradingDate) : null;
  const newest = prices.length ? iso(prices.at(-1)!.tradingDate) : null;
  const earliest = oldest && (!item.earliest || oldest < item.earliest) ? oldest : item.earliest;
  const progressed = !!oldest && (!item.earliest || oldest < item.earliest);
  const complete = !progressed || (earliest !== null && earliest <= target);
  await putCoverage(c, market, item.symbol, { earliest, latest: newest, complete });
  return { symbol: item.symbol, added: prices.length, failed: false };
}

export async function saveIndexDays(c: Client, symbol: IndexSymbol, days: IndexDay[], asOf: Date, observedAt = asOf) {
  if (!days.length) return;
  await atomic(c, async client => {
    await client.query(
      `INSERT INTO index_daily(symbol,day,open,high,low,close,volume)
       SELECT $1,day::date,open,high,low,close,volume FROM jsonb_to_recordset($2) AS d(day text,open numeric,high numeric,low numeric,close numeric,volume numeric)
       ON CONFLICT(symbol,day) DO UPDATE SET close=excluded.close,volume=coalesce(excluded.volume,index_daily.volume),
         open=coalesce(excluded.open,index_daily.open),high=coalesce(excluded.high,index_daily.high),low=coalesce(excluded.low,index_daily.low)`,
      [symbol, JSON.stringify(days.map((d) => ({ day: iso(d.tradingDate), open: d.open, high: d.high, low: d.low, close: d.close, volume: d.volume })))]);
    await appendPriceRevisions(client, indexMarket(symbol), symbol, days, 'kis.indexDaily', asOf, observedAt);
  });
}

/** Index history: the newest page keeps it current; older pages extend it to the target depth. */
export async function indexStep(source: HistorySource, now: Date, c: Client = db) {
  const target = historyTarget(now);
  const { rows } = await c.query<{ symbol: IndexSymbol; earliest: string | null; complete: boolean | null }>(
    `SELECT s AS symbol,(SELECT min(day)::text FROM index_daily WHERE symbol=s) AS earliest,h.complete
     FROM unnest($1::text[]) s LEFT JOIN history_coverage h ON h.market='${INDEX}' AND h.symbol=s
     WHERE (h.next_try IS NULL OR h.next_try<=now())`, [indexSymbols]);
  const todo = rows.find((r) => !r.complete && (!r.earliest || r.earliest > target));
  if (!todo) return null;
  const asOf = todo.earliest ? dayBefore(todo.earliest) : exchangeDay(indexMarket(todo.symbol), now);
  let days: IndexDay[];
  try {
    days = await source.indexDaily(todo.symbol, ymd(asOf));
  } catch {
    await putCoverage(c, INDEX, todo.symbol, { earliest: todo.earliest, latest: null, complete: false, failed: true });
    return { symbol: todo.symbol, added: 0, failed: true };
  }
  await saveIndexDays(c, todo.symbol, days, now, new Date());
  const oldest = days.length ? iso(days[0].tradingDate) : null;
  const progressed = !!oldest && (!todo.earliest || oldest < todo.earliest);
  const earliest = progressed ? oldest : todo.earliest;
  await putCoverage(c, INDEX, todo.symbol, { earliest, latest: days.length ? iso(days.at(-1)!.tradingDate) : null,
    complete: !progressed || (earliest !== null && earliest <= target) });
  return { symbol: todo.symbol, added: days.length, failed: false };
}

/** After each session close, append the newest index bars. */
export async function refreshIndices(source: HistorySource, now: Date, c: Client = db) {
  for (const symbol of indexSymbols) {
    const s = marketClock(indexMarket(symbol), now);
    if (s.phase === 'open' || s.phase === 'unknown') continue;
    await saveIndexDays(c, symbol, await source.indexDaily(symbol, ymd(s.date)), now, new Date());
  }
}

export type Coverage = {
  targetYears: number; target: string;
  markets: { market: Market; instruments: number; covered: number; pct: number; failing: number }[];
  indices: { symbol: IndexSymbol; name: string; earliest: string | null; latest: string | null; days: number; complete: boolean }[];
  note: string;
};
/** 데이터 수집 범위: the share of active instruments whose stored history reaches the target or their listing date. */
export async function coverage(market?: Market | null, now = new Date(), c: Client = db): Promise<Coverage> {
  const target = historyTarget(now);
  const markets = (await c.query<{ market: Market; instruments: number; covered: number; failing: number }>(
    `SELECT i.market,count(*)::int AS instruments,
       count(*) FILTER (WHERE h.complete OR h.earliest<=$1::date)::int AS covered,
       count(*) FILTER (WHERE h.attempts>0)::int AS failing
     FROM instruments i LEFT JOIN history_coverage h ON h.market=i.market AND h.symbol=i.symbol
     WHERE i.active AND ($2::text IS NULL OR i.market=$2) GROUP BY i.market ORDER BY i.market`, [target, market ?? null])).rows
    .map((r) => ({ ...r, pct: r.instruments ? Math.floor((r.covered / r.instruments) * 1000) / 10 : 0 }));
  const indices = (await c.query<{ symbol: IndexSymbol; earliest: string | null; latest: string | null; days: number; complete: boolean | null }>(
    `SELECT s AS symbol,min(d.day)::text AS earliest,max(d.day)::text AS latest,count(d.day)::int AS days,bool_or(h.complete) AS complete
     FROM unnest($1::text[]) s LEFT JOIN index_daily d ON d.symbol=s LEFT JOIN history_coverage h ON h.market='${INDEX}' AND h.symbol=s
     GROUP BY s`, [indexSymbols.filter((s) => !market || indexMarket(s) === market)])).rows
    .map((r) => ({ ...r, name: indexNames[r.symbol], complete: !!r.complete || (!!r.earliest && r.earliest <= target) }));
  return { targetYears: historyYears, target, markets, indices,
    note: '일봉은 한 번 받으면 저장해 두고 다시 받지 않습니다. 과거 일봉은 장이 열리지 않은 시간에 KIS 호출 한도 안에서 조금씩 채웁니다.' };
}

const milestones = [10, 25, 50, 75, 90];
/** Progress events at a few milestones and once at completion; dedupe keeps each to a single entry. */
export async function reportProgress(now: Date, c: Client = db) {
  const cov = await coverage(null, now, c);
  for (const m of cov.markets) {
    const label = m.market === 'KR' ? '국내' : '미국';
    const year = cov.target.slice(0, 4);
    if (m.instruments && m.covered === m.instruments) {
      await recordEvent({ kind: 'data.backfill.done', severity: 'notice', market: m.market, subject: 'data:' + m.market,
        title: label + ' 과거 일봉 채우기 완료', body: m.instruments + '종목, ' + historyYears + '년치(상장일 이후) 저장',
        data: { ...m, target: cov.target }, dedupe: 'backfill:' + m.market + ':done:' + year }, c);
      continue;
    }
    const reached = milestones.filter((p) => m.pct >= p).at(-1);
    if (reached) await recordEvent({ kind: 'data.backfill.progress', market: m.market, subject: 'data:' + m.market,
      title: label + ' 과거 일봉 ' + reached + '% 채움', body: m.covered + ' / ' + m.instruments + '종목',
      data: { ...m, target: cov.target }, dedupe: 'backfill:' + m.market + ':' + reached + ':' + year }, c);
  }
}

let turn = 0;
/**
 * One backfill call per worker turn, never for a market whose session is open (live quotes and orders come
 * first then). Indices go first because every benchmark and market-regime check needs them.
 */
export async function backfillTick(source: HistorySource, now: Date, c: Client = db) {
  const idle = (m: Market) => { const p = marketClock(m, now).phase; return p !== 'open' && p !== 'unknown'; };
  if ((idle('KR') || idle('US')) && await indexStep(source, now, c)) return 'index';
  const order: Market[] = turn++ % 2 ? ['US', 'KR'] : ['KR', 'US'];
  for (const m of order) if (idle(m) && await backfillStep(source, m, now, c)) return m;
  return null;
}

const dataCoverage: AxTool<{ market?: 'KR' | 'US' }> = {
  name: 'data_coverage',
  description: '시장별 일봉 저장 범위(목표 ' + historyYears + '년)와 과거 일봉 채우기 진행률, 주요 지수(코스피·코스닥·나스닥·다우·S&P 500) 일봉 저장 범위를 돌려줍니다. 추천 전략이나 백테스트가 "데이터 수집 중"인 이유를 답할 때 씁니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'], description: '시장. 생략하면 둘 다' } }, additionalProperties: false },
  run: async (i) => await coverage(i.market ?? null),
};
registerTools(dataCoverage);
