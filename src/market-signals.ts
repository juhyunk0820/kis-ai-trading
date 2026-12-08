// 시장 신호: market-wide signals found on every stored daily bar, scored by what happened 1, 5 and 20 trading days
// later against the market index. Unlike rule-strategy 시그널 (signals.ts) these never place orders: they are the
// raw material that 신호 성적표 grades and that 추천 전략 later combines with exit rules.
import type { PoolClient } from 'pg';
import { atomic, db } from './db.ts';
import { indicator, type Bar } from './backtest.ts';
import { lastClosedSession, marketClock } from './market-calendar.ts';
import { recordEvent } from './events.ts';
import { registerTools, type AxTool } from './ax-registry.ts';
import type { Market } from './kis/types.ts';

type Client = Pick<PoolClient, 'query'>;
export type SignalKind = 'breakout20' | 'high52' | 'golden_cross' | 'volume_surge' | 'rsi_rebound' | 'breakdown20' | 'dead_cross' | 'rsi_overbought';
export type Side = 'buy' | 'sell';
export const signalKinds: Record<SignalKind, { label: string; side: Side; about: string }> = {
  breakout20: { label: '20일 신고가 돌파', side: 'buy', about: '종가가 직전 20거래일 최고가를 넘었습니다. 짧은 추세가 시작될 때 나오는 신호입니다.' },
  high52: { label: '52주 신고가', side: 'buy', about: '종가가 직전 250거래일(약 1년) 최고가를 넘었습니다. 강한 종목이 더 강해지는지 보는 신호입니다.' },
  golden_cross: { label: '골든크로스 (20·60일)', side: 'buy', about: '20일 이동평균이 60일 이동평균을 아래에서 위로 넘었습니다. 중기 추세가 위로 돌아설 때 나오는 신호입니다.' },
  volume_surge: { label: '거래량 급증 상승', side: 'buy', about: '거래량이 직전 20일 평균의 3배 이상이고 주가가 올랐습니다. 새 매수세가 들어왔다는 신호입니다.' },
  rsi_rebound: { label: 'RSI 과매도 반등', side: 'buy', about: 'RSI(14)가 30 아래에서 위로 올라왔습니다. 많이 빠진 뒤 반등을 노리는 신호입니다.' },
  breakdown20: { label: '20일 신저가 이탈', side: 'sell', about: '종가가 직전 20거래일 최저가 아래로 내려갔습니다. 보유 중이면 손절이나 비중 축소를 생각할 때입니다.' },
  dead_cross: { label: '데드크로스 (20·60일)', side: 'sell', about: '20일 이동평균이 60일 이동평균 아래로 내려갔습니다. 중기 추세가 꺾일 때 나오는 신호입니다.' },
  rsi_overbought: { label: 'RSI 과열 해소', side: 'sell', about: 'RSI(14)가 70 위에서 아래로 내려왔습니다. 과열 뒤 쉬어 갈 때 나오는 신호입니다.' },
};
const kindOrder = Object.keys(signalKinds) as SignalKind[];
export const horizons = [1, 5, 20] as const;

/** One condition of the checklist shown on a signal card, e.g. "종가 183,000 > 직전 20일 최고가 177,303". */
export type Check = { label: string; value: number; op: '>' | '<' | '≥' | '≤' | '↗' | '↘'; refLabel: string; ref: number; pass: boolean };
export type DayBar = { day: string; open: number | null; high: number | null; low: number | null; close: number; volume: number | null };
export type Found = { kind: SignalKind; i: number; checks: Check[] };

const round = (v: number, d = 2) => Number(v.toFixed(d));
/** Signals on every bar of one instrument's daily history (oldest first). Bars need 60 earlier bars of warm-up. */
export function detect(rows: DayBar[]): Found[] {
  // Close-only days stand in for their own high and low; the series stays continuous.
  const bars: Bar[] = rows.map((b) => ({ day: b.day, open: b.open ?? b.close, high: b.high ?? b.close, low: b.low ?? b.close, close: b.close, volume: b.volume }));
  const cache = new Map();
  const sma20 = indicator(bars, { ind: 'sma', period: 20 }, cache), sma60 = indicator(bars, { ind: 'sma', period: 60 }, cache);
  const rsi = indicator(bars, { ind: 'rsi', period: 14 }, cache);
  const out: Found[] = [];
  for (let i = 60; i < bars.length; i++) {
    const b = bars[i], prev = bars[i - 1];
    const window = bars.slice(i - 20, i);
    const vols = window.map((w) => w.volume).filter((v): v is number => v !== null && v > 0);
    const avgVol = vols.length >= 15 ? vols.reduce((a, v) => a + v, 0) / vols.length : null;
    // Untraded or halted names produce flat, meaningless crossings.
    if (!avgVol || !b.volume) continue;
    const ratio = b.volume / avgVol;
    const volumeCheck: Check = { label: '거래량', value: round(b.volume, 0), op: '≥', refLabel: '직전 20일 평균', ref: round(avgVol, 0), pass: ratio >= 1 };
    const high20 = Math.max(...window.map((w) => w.high)), low20 = Math.min(...window.map((w) => w.low));
    if (b.close > high20) out.push({ kind: 'breakout20', i, checks: [{ label: '종가', value: b.close, op: '>', refLabel: '직전 20일 최고가', ref: high20, pass: true }, volumeCheck] });
    if (b.close < low20) out.push({ kind: 'breakdown20', i, checks: [{ label: '종가', value: b.close, op: '<', refLabel: '직전 20일 최저가', ref: low20, pass: true }, volumeCheck] });
    if (i >= 250) {
      const high250 = Math.max(...bars.slice(i - 250, i).map((w) => w.high));
      if (b.close > high250) out.push({ kind: 'high52', i, checks: [{ label: '종가', value: b.close, op: '>', refLabel: '직전 250일 최고가', ref: high250, pass: true }, volumeCheck] });
    }
    const [a, p, s, q] = [sma20[i], sma20[i - 1], sma60[i], sma60[i - 1]];
    if (a != null && p != null && s != null && q != null) {
      const cross = (op: '↗' | '↘'): Check[] => [{ label: '20일 이동평균', value: round(a), op, refLabel: '60일 이동평균', ref: round(s), pass: true },
        { label: '전날 20일 이동평균', value: round(p), op: op === '↗' ? '<' : '>', refLabel: '전날 60일 이동평균', ref: round(q), pass: true }];
      if (p < q && a > s) out.push({ kind: 'golden_cross', i, checks: cross('↗') });
      if (p > q && a < s) out.push({ kind: 'dead_cross', i, checks: cross('↘') });
    }
    const [r, rp] = [rsi[i], rsi[i - 1]];
    if (r != null && rp != null) {
      if (rp < 30 && r >= 30) out.push({ kind: 'rsi_rebound', i, checks: [{ label: 'RSI(14)', value: round(r, 1), op: '≥', refLabel: '과매도선', ref: 30, pass: true },
        { label: '전날 RSI(14)', value: round(rp, 1), op: '<', refLabel: '과매도선', ref: 30, pass: true }] });
      if (rp > 70 && r <= 70) out.push({ kind: 'rsi_overbought', i, checks: [{ label: 'RSI(14)', value: round(r, 1), op: '≤', refLabel: '과열선', ref: 70, pass: true },
        { label: '전날 RSI(14)', value: round(rp, 1), op: '>', refLabel: '과열선', ref: 70, pass: true }] });
    }
    if (ratio >= 3 && b.close > prev.close) out.push({ kind: 'volume_surge', i, checks: [
      { label: '거래량 배수(20일)', value: round(ratio), op: '≥', refLabel: '기준', ref: 3, pass: true },
      { label: '종가', value: b.close, op: '>', refLabel: '전날 종가', ref: prev.close, pass: true }] });
  }
  return out;
}

/** Index used as the benchmark for an instrument: KOSDAQ names against KOSDAQ, other KR names against KOSPI, US against S&P 500. */
export const benchmarkOf = (market: Market, exchange: string | null) => (market === 'US' ? 'SP500' : exchange === 'KOSDAQ' ? 'KOSDAQ' : 'KOSPI');

type IndexSeries = { days: string[]; close: number[] };
async function indexSeries(c: Client, symbol: string): Promise<IndexSeries> {
  const { rows } = await c.query<{ day: string; close: number }>('SELECT day::text,close::float8 FROM index_daily WHERE symbol=$1 ORDER BY day', [symbol]);
  return { days: rows.map((r) => r.day), close: rows.map((r) => r.close) };
}
/** Index close on `day`, or on the last index day before it (holidays differ between a stock and its index rarely). */
function indexOn(s: IndexSeries, day: string) {
  let lo = 0, hi = s.days.length - 1, found = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (s.days[mid] <= day) { found = mid; lo = mid + 1; } else hi = mid - 1; }
  return found >= 0 && Date.parse(day) - Date.parse(s.days[found]) <= 7 * 86_400_000 ? s.close[found] : null;
}

export type SignalRow = { kind: SignalKind; side: Side; day: string; close: number; checks: Check[]; ret: (number | null)[]; bench: (number | null)[] };
/** Signals with their forward returns (signal-day close to the close h trading days later) and the index over the same days. */
export function scoreFound(rows: DayBar[], found: Found[], index: IndexSeries | null): SignalRow[] {
  const pct = (a: number | null, b: number | null) => (a && b ? round((b / a - 1) * 100, 4) : null);
  return found.map((f) => {
    const b = rows[f.i];
    const later = horizons.map((h) => rows[f.i + h] ?? null);
    return {
      kind: f.kind, side: signalKinds[f.kind].side, day: b.day, close: b.close, checks: f.checks,
      ret: later.map((l) => (l ? pct(b.close, l.close) : null)),
      bench: later.map((l) => (l && index ? pct(indexOn(index, b.day), indexOn(index, l.day)) : null)),
    };
  });
}

/**
 * Recomputes the signals of instruments whose stored daily history changed since their last scan (new day, older
 * days filled by the backfill, or a corrected bar). Only days up to the last closed session count.
 */
export async function scanSignals(market: Market, now: Date, c: Client = db, limit = 300) {
  const last = lastClosedSession(market, now);
  if (!last) return { scanned: 0, fresh: [] as { symbol: string; kind: SignalKind }[] };
  const { rows: todo } = await c.query<{ symbol: string; exchange: string; first: string; last: string; stored: string | null }>(
    `WITH s AS (SELECT symbol,min(day) AS first,max(day) AS last,max(stored_at) AS stored FROM daily_prices
       WHERE market=$1 AND day<=$2::date GROUP BY symbol HAVING count(*)>60)
     SELECT s.symbol,i.exchange,s.first::text AS first,s.last::text AS last,s.stored::text AS stored FROM s
     JOIN instruments i ON i.market=$1 AND i.symbol=s.symbol
     LEFT JOIN signal_scan x ON x.market=$1 AND x.symbol=s.symbol
     WHERE x.symbol IS NULL OR s.first<x.first_day OR s.last>x.through OR coalesce(s.stored,'-infinity')>coalesce(x.stored,'-infinity')
     ORDER BY s.last DESC,x.symbol IS NULL DESC,s.symbol LIMIT $3`, [market, last.date, limit]);
  const indices = new Map<string, IndexSeries>();
  const fresh: { symbol: string; kind: SignalKind }[] = [];
  for (const item of todo) {
    const bench = benchmarkOf(market, item.exchange);
    if (!indices.has(bench)) indices.set(bench, await indexSeries(c, bench));
    const { rows } = await c.query<DayBar>(
      `SELECT day::text,open::float8,high::float8,low::float8,close::float8,volume::float8 FROM daily_prices
       WHERE market=$1 AND symbol=$2 AND day<=$3::date ORDER BY day`, [market, item.symbol, last.date]);
    const found = scoreFound(rows, detect(rows), indices.get(bench)!.days.length ? indices.get(bench)! : null);
    const known = (await c.query<{ kind: SignalKind }>('SELECT kind FROM market_signals WHERE market=$1 AND symbol=$2 AND day=$3::date', [market, item.symbol, last.date])).rows;
    const mine = found.filter((f) => f.day === last.date && !known.some((k) => k.kind === f.kind)).map((f) => ({ symbol: item.symbol, kind: f.kind }));
    fresh.push(...mine);
    const payload = JSON.stringify(found.map((f) => ({ kind: f.kind, side: f.side, day: f.day, close: f.close, checks: f.checks,
      ret1: f.ret[0], ret5: f.ret[1], ret20: f.ret[2], bench1: f.bench[0], bench5: f.bench[1], bench20: f.bench[2] })));
    // Signals, the holding alert and the scan checkpoint commit together, so a failure later in the scan cannot lose an alert.
    await atomic(c, async (c) => {
      await c.query(`DELETE FROM market_signals m WHERE market=$1 AND symbol=$2 AND NOT EXISTS
        (SELECT 1 FROM jsonb_to_recordset($3) AS f(kind text,day date) WHERE f.kind=m.kind AND f.day=m.day)`, [market, item.symbol, payload]);
      await c.query(`INSERT INTO market_signals(market,symbol,kind,side,day,close,checks,ret1,ret5,ret20,bench1,bench5,bench20)
        SELECT $1,$2,kind,side,day,close,checks,ret1,ret5,ret20,bench1,bench5,bench20 FROM jsonb_to_recordset($3)
          AS f(kind text,side text,day date,close numeric,checks jsonb,ret1 numeric,ret5 numeric,ret20 numeric,bench1 numeric,bench5 numeric,bench20 numeric)
        ON CONFLICT(market,symbol,kind,day) DO UPDATE SET close=excluded.close,checks=excluded.checks,ret1=excluded.ret1,ret5=excluded.ret5,
          ret20=excluded.ret20,bench1=excluded.bench1,bench5=excluded.bench5,bench20=excluded.bench20`, [market, item.symbol, payload]);
      await c.query(`INSERT INTO signal_scan(market,symbol,first_day,through,stored,scanned_at) VALUES($1,$2,$3::date,$4::date,$5::timestamptz,now())
        ON CONFLICT(market,symbol) DO UPDATE SET first_day=excluded.first_day,through=excluded.through,stored=excluded.stored,scanned_at=now()`,
        [market, item.symbol, item.first, item.last, item.stored]);
      await alertHoldings(c, market, last.date, mine);
    });
  }
  return { scanned: todo.length, fresh };
}

export async function heldSymbols(c: Client, market: Market) {
  const v = (await c.query<{ holdings: { market: string; symbol: string; quantity: number }[] }>(
    `SELECT holdings FROM valuations WHERE as_of > now() - interval '3 days' ORDER BY as_of DESC LIMIT 1`)).rows[0];
  return new Set((v?.holdings ?? []).filter((h) => h.market === market && h.quantity > 0).map((h) => h.symbol));
}
/** A sell-side signal on a holding goes to the AX alert feed once. */
async function alertHoldings(c: Client, market: Market, day: string, fresh: { symbol: string; kind: SignalKind }[]) {
  const sells = fresh.filter((f) => signalKinds[f.kind].side === 'sell');
  if (!sells.length) return;
  const held = await heldSymbols(c, market);
  for (const f of sells.filter((s) => held.has(s.symbol))) {
    const name = (await c.query<{ name: string }>('SELECT name FROM instruments WHERE market=$1 AND symbol=$2', [market, f.symbol])).rows[0]?.name ?? f.symbol;
    await recordEvent({ kind: 'signal.holding', severity: 'notice', market, subject: 'stock:' + market + ':' + f.symbol,
      title: '보유 종목 ' + name + ': ' + signalKinds[f.kind].label, body: day + ' 마감 기준. ' + signalKinds[f.kind].about,
      data: { symbol: f.symbol, kind: f.kind, day }, dedupe: 'msig:' + market + ':' + f.symbol + ':' + f.kind + ':' + day }, c);
  }
}

export type Period = '3m' | '1y' | '3y' | '5y';
const periodMonths: Record<Period, number> = { '3m': 3, '1y': 12, '3y': 36, '5y': 60 };
export type ScoreRow = {
  kind: SignalKind; label: string; side: Side; about: string; count: number; symbols: number;
  n: [number, number, number]; avg: [number | null, number | null, number | null]; hit5: number | null;
  bench5: number | null; excess5: number | null; verdict: string;
};
/** Plain-language verdict on a signal kind's 5-day record. Sell signals count a fall as a hit. */
export function verdict(side: Side, n5: number, hit5: number | null, excess5: number | null) {
  if (n5 < 30 || hit5 === null) return '표본이 ' + n5 + '건이라 아직 판단하기 이릅니다.';
  const e = excess5 === null ? '' : (excess5 >= 0 ? '+' : '') + excess5.toFixed(2) + '%p';
  if (side === 'buy') {
    if (excess5 !== null && excess5 >= 0.3 && hit5 >= 52) return '5일 뒤 지수보다 평균 ' + e + ' 앞섰고 오른 비율 ' + hit5.toFixed(0) + '%입니다. 전략으로 만들어 볼 만합니다.';
    if (excess5 !== null && excess5 <= -0.3) return '5일 뒤 지수보다 평균 ' + e + ' 뒤처졌습니다. 이 신호만 보고 사는 것은 피하세요.';
    return '5일 뒤 성과가 지수와 비슷했습니다(' + (e || '지수 자료 없음') + '). 다른 조건과 묶어야 의미가 생깁니다.';
  }
  if (excess5 !== null && excess5 >= 0.3 && hit5 >= 52) return '신호 뒤 5일 동안 지수보다 평균 ' + e + ' 더 약했습니다. 보유 종목에 뜨면 줄일 근거가 됩니다.';
  if (excess5 !== null && excess5 <= -0.3) return '신호 뒤 오히려 지수보다 강했습니다(' + e + '). 이 신호로 파는 것은 손해였습니다.';
  return '신호 뒤 성과가 지수와 비슷했습니다(' + (e || '지수 자료 없음') + '). 매도 근거로는 약합니다.';
}
const num = (v: unknown) => (v === null || v === undefined ? null : round(Number(v), 2));
/** 신호 성적표: every signal kind's forward returns over a period, direction-adjusted for sell signals. */
export async function signalScorecard(market: Market, period: Period = '1y', now = new Date(), c: Client = db) {
  const last = lastClosedSession(market, now);
  const to = last?.date ?? now.toISOString().slice(0, 10);
  const from = new Date(to + 'T00:00:00Z');
  from.setUTCMonth(from.getUTCMonth() - periodMonths[period]);
  const { rows } = await c.query(
    `SELECT kind,count(*)::int AS count,count(DISTINCT symbol)::int AS symbols,
       count(ret1)::int AS n1,count(ret5)::int AS n5,count(ret20)::int AS n20,
       avg(ret1) AS avg1,avg(ret5) AS avg5,avg(ret20) AS avg20,
       avg(CASE WHEN ret5 IS NULL THEN NULL WHEN side='buy' THEN (ret5>0)::int ELSE (ret5<0)::int END)*100 AS hit5,
       avg(bench5) FILTER (WHERE ret5 IS NOT NULL) AS bench5,
       avg(CASE WHEN side='buy' THEN ret5-bench5 ELSE bench5-ret5 END) AS excess5
     FROM market_signals WHERE market=$1 AND day>$2::date AND day<=$3::date GROUP BY kind`, [market, from.toISOString().slice(0, 10), to]);
  const byKind = new Map(rows.map((r) => [r.kind as SignalKind, r]));
  const out: ScoreRow[] = kindOrder.map((kind) => {
    const r = byKind.get(kind), k = signalKinds[kind];
    const n: [number, number, number] = [r?.n1 ?? 0, r?.n5 ?? 0, r?.n20 ?? 0];
    const hit5 = num(r?.hit5), excess5 = num(r?.excess5);
    return { kind, label: k.label, side: k.side, about: k.about, count: r?.count ?? 0, symbols: r?.symbols ?? 0, n,
      avg: [num(r?.avg1), num(r?.avg5), num(r?.avg20)], hit5, bench5: num(r?.bench5), excess5, verdict: verdict(k.side, n[1], hit5, excess5) };
  });
  return { market, period, from: from.toISOString().slice(0, 10), to, kinds: out,
    note: '신호일 종가에서 1·5·20거래일 뒤 종가까지의 수익입니다(수수료 제외). 매도 신호는 내린 것을 적중으로 셉니다. 지수는 국내 코스피·코스닥, 미국 S&P 500.' };
}

/** 오늘의 시장 신호: the newest closed day's signals, biggest companies first within each kind. */
export async function marketSignalDay(market: Market, opts: { day?: string | null; kind?: SignalKind | null; limit?: number } = {}, now = new Date(), c: Client = db) {
  const last = lastClosedSession(market, now);
  const day = opts.day ?? (await c.query<{ d: string | null }>('SELECT max(day)::text AS d FROM market_signals WHERE market=$1 AND day<=$2::date',
    [market, last?.date ?? '9999-12-31'])).rows[0].d;
  const clock = marketClock(market, now);
  const timing = clock.phase === 'open' ? '오늘 신호는 장 마감 뒤 계산합니다.' : clock.phase === 'pre' ? '오늘 장 마감 뒤 새 신호를 계산합니다.' : '다음 거래일 장 마감 뒤 새 신호를 계산합니다.';
  if (!day) return { market, day: null, counts: {}, items: [], timing, note: '아직 계산한 신호가 없습니다. 일봉이 60거래일 넘게 쌓인 종목부터 계산합니다.' };
  const counts = Object.fromEntries((await c.query<{ kind: string; n: number }>(
    'SELECT kind,count(*)::int AS n FROM market_signals WHERE market=$1 AND day=$2::date GROUP BY kind', [market, day])).rows.map((r) => [r.kind, r.n]));
  const held = await heldSymbols(c, market);
  const { rows } = await c.query<{ symbol: string; name: string; kind: SignalKind; side: Side; close: number; checks: Check[]; cap: number | null }>(
    `SELECT m.symbol,i.name,m.kind,m.side,m.close::float8,m.checks,meta.market_cap_krw::float8 AS cap
     FROM market_signals m JOIN instruments i ON i.market=m.market AND i.symbol=m.symbol
     LEFT JOIN instrument_meta meta ON meta.market=m.market AND meta.symbol=m.symbol
     WHERE m.market=$1 AND m.day=$2::date AND ($3::text IS NULL OR m.kind=$3)
     ORDER BY m.symbol=ANY($4::text[]) DESC,array_position($5::text[],m.kind),meta.market_cap_krw DESC NULLS LAST,m.symbol LIMIT $6`,
    [market, day, opts.kind ?? null, [...held], kindOrder, Math.min(Math.max(opts.limit ?? 300, 1), 1000)]);
  return { market, day, counts, timing,
    items: rows.map((r) => ({ ...r, label: signalKinds[r.kind].label, held: held.has(r.symbol) })),
    note: day + ' 마감 기준 · 신호는 주문이 아닙니다. 성적이 좋은 신호는 추천 전략의 재료가 됩니다.' };
}

const marketSignalTool: AxTool<{ market: 'KR' | 'US'; kind?: SignalKind }> = {
  name: 'market_signals',
  description: '가장 최근 마감일의 시장 전체 신호(20일 신고가 돌파, 52주 신고가, 골든·데드크로스, 거래량 급증, RSI 과매도 반등·과열 해소, 20일 신저가 이탈) 목록과 종류별 개수. 보유 종목이 먼저 나옵니다. 주문 신호가 아니라 관찰용입니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'] }, kind: { type: 'string', enum: kindOrder } }, required: ['market'], additionalProperties: false },
  run: async (i) => {
    const d = await marketSignalDay(i.market, { kind: i.kind ?? null, limit: 40 });
    return { ...d, items: d.items.map((x) => ({ symbol: x.symbol, name: x.name, signal: x.label, side: x.side, close: x.close, held: x.held,
      evidence: x.checks.map((k) => k.label + ' ' + k.value + ' ' + k.op + ' ' + k.refLabel + ' ' + k.ref).join(', ') })) };
  },
};
const scorecardTool: AxTool<{ market: 'KR' | 'US'; period?: Period }> = {
  name: 'signal_scorecard',
  description: '신호 성적표: 시장 신호 종류별로 신호 뒤 1·5·20거래일 평균 수익, 5일 적중률, 같은 기간 지수 대비 초과 수익과 한 줄 판정. "어떤 신호가 잘 맞나" 같은 질문에 씁니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'] }, period: { type: 'string', enum: ['3m', '1y', '3y', '5y'] } }, required: ['market'], additionalProperties: false },
  run: async (i) => await signalScorecard(i.market, i.period ?? '1y'),
};
registerTools(marketSignalTool, scorecardTool);
