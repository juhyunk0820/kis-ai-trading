// 시장 시세: the scrolling ticker strip and the verified-close table, from the app's own KIS data.
// Mirrors the lab dashboard's "시장 시세" (KS11, KQ11, IXIC, DJI, GSPC, 005930, 000660, AAPL, MSFT).
import type { PoolClient } from 'pg';
import { marketClock } from './market-calendar.ts';
import type { Market } from './kis/types.ts';

type TapeSpec = { market: Market; symbol: string; kind: 'index' | 'stock'; label: string; exchange?: string };
export const tapeSymbols: TapeSpec[] = [
  { market: 'KR', symbol: 'KOSPI', kind: 'index', label: '코스피' },
  { market: 'KR', symbol: 'KOSDAQ', kind: 'index', label: '코스닥' },
  { market: 'US', symbol: 'NASDAQ', kind: 'index', label: '나스닥 종합' },
  { market: 'US', symbol: 'DOW', kind: 'index', label: '다우존스' },
  { market: 'US', symbol: 'SP500', kind: 'index', label: 'S&P 500' },
  { market: 'KR', symbol: '005930', kind: 'stock', label: '삼성전자', exchange: 'KOSPI' },
  { market: 'KR', symbol: '000660', kind: 'stock', label: 'SK하이닉스', exchange: 'KOSPI' },
  { market: 'US', symbol: 'AAPL', kind: 'stock', label: 'Apple', exchange: 'NASD' },
  { market: 'US', symbol: 'MSFT', kind: 'stock', label: 'Microsoft', exchange: 'NASD' },
];
const maxItems = 16;

export type TapeItem = {
  market: Market; symbol: string; kind: 'index' | 'stock'; name: string; held: boolean;
  price: number | null; currency: string | null; changePct: number | null; asOf: string | null; live: boolean;
};
export type CloseRow = { market: Market; symbol: string; kind: 'index' | 'stock'; name: string; day: string; close: number; changePct: number | null };
type Row = {
  ord: number; market: Market; symbol: string; kind: 'index' | 'stock'; label: string; held: boolean; name: string | null;
  price: number | null; currency: string | null; quality: string | null; at: Date | null;
  prev_close: number | null;
  ix_price: number | null; ix_change: number | null; ix_day: string | null; ix_at: Date | null; ix_current: boolean;
  last_day: string | null; last_close: number | null; before_close: number | null;
};
const pct = (now: number | null, before: number | null) =>
  now !== null && before !== null && before > 0 ? Number(((now / before - 1) * 100).toFixed(2)) : null;

/** Exchange-local date of an observation. */
function localDay(market: Market, at: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: market === 'KR' ? 'Asia/Seoul' : 'America/New_York' }).format(at);
}
/** An index snapshot is a close when it was taken after that day's regular session ended. */
export function isClosingSnapshot(market: Market, day: string | null, at: Date | null) {
  if (!day || !at) return false;
  const session = marketClock(market, at);
  if (session.phase === 'unknown') return false;
  return session.date > day || (session.date === day && session.phase === 'post');
}

export async function marketTape(client: Pick<PoolClient, 'query'>, holdings: Array<{ market: string; symbol: string; name?: string }> = [], now = new Date()) {
  const specs: Array<TapeSpec & { held: boolean }> = tapeSymbols.map((s) => ({ ...s, held: false }));
  for (const h of holdings) {
    if (h.market !== 'KR' && h.market !== 'US') continue;
    const found = specs.find((s) => s.market === h.market && s.symbol === h.symbol);
    if (found) found.held = true;
    else if (specs.length < maxItems) specs.push({ market: h.market, symbol: h.symbol, kind: 'stock', label: h.name ?? h.symbol, held: true });
  }
  const { rows } = await client.query<Row>(
    `SELECT t.ord,t.market,t.symbol,t.kind,t.label,t.held,i.name,lq.price::float8 AS price,lq.currency,lq.quality,
       coalesce(lq.source_time,lq.as_of) AS at,prev.close::float8 AS prev_close,
       ix.price::float8 AS ix_price,ix.daily_change_pct::float8 AS ix_change,ix.source_day::text AS ix_day,ix.as_of AS ix_at,
       (lq.as_of,lq.tick_no)=(ix.as_of,ix.tick_no) AS ix_current,
       d.days[1]::text AS last_day,d.closes[1]::float8 AS last_close,d.closes[2]::float8 AS before_close
     FROM jsonb_to_recordset($1) AS t(ord int,market text,symbol text,kind text,label text,held boolean)
     LEFT JOIN instruments i ON i.market=t.market AND i.symbol=t.symbol
     LEFT JOIN latest_quotes lq ON lq.market=t.market AND lq.symbol=t.symbol AND lq.price>0
     LEFT JOIN LATERAL (SELECT close FROM daily_prices p WHERE p.market=t.market AND p.symbol=t.symbol
       AND p.day<(coalesce(lq.source_time,lq.as_of) AT TIME ZONE CASE t.market WHEN 'KR' THEN 'Asia/Seoul' ELSE 'America/New_York' END)::date
       ORDER BY p.day DESC LIMIT 1) prev ON t.kind='stock'
     LEFT JOIN LATERAL (SELECT price,daily_change_pct,source_day,as_of,tick_no FROM quotes q WHERE q.market=t.market AND q.symbol=t.symbol
       AND q.currency='POINT' AND q.price>0 AND (q.source_day IS NOT NULL OR q.daily_change_pct IS NOT NULL)
       ORDER BY q.as_of DESC,q.tick_no DESC LIMIT 1) ix ON t.kind='index'
     LEFT JOIN LATERAL (SELECT array_agg(day ORDER BY day DESC) AS days,array_agg(close ORDER BY day DESC) AS closes FROM (
       SELECT day,close FROM daily_prices p WHERE p.market=t.market AND p.symbol=t.symbol ORDER BY day DESC LIMIT 2) x) d ON t.kind='stock'
     ORDER BY t.ord`,
    [JSON.stringify(specs.map((s, ord) => ({ ord, market: s.market, symbol: s.symbol, kind: s.kind, label: s.label, held: s.held })))],
  );
  const items: TapeItem[] = [];
  const closes: CloseRow[] = [];
  for (const r of rows) {
    const name = r.kind === 'index' ? r.label : r.name ?? r.label;
    const at = r.at ?? r.ix_at;
    const session = marketClock(r.market, now);
    const subscribed = r.quality === '지수 구독' || r.quality === '체결 구독' || r.quality === '체결';
    const price = r.price ?? r.ix_price;
    // A later index tick must never inherit the percentage of a different snapshot.
    const changePct = r.kind === 'stock' ? pct(r.price, r.prev_close) :
      (r.ix_current || r.price === null) ? r.ix_change : null;
    items.push({
      market: r.market, symbol: r.symbol, kind: r.kind, name, held: r.held, price, changePct,
      currency: r.kind === 'index' ? 'POINT' : r.currency ?? (r.market === 'KR' ? 'KRW' : 'USD'),
      asOf: at ? new Date(at).toISOString() : null,
      live: subscribed && session.phase === 'open' && !!at && +at <= +now && +now - +at < 5 * 60_000 &&
        localDay(r.market, at) === session.date,
    });
    if (r.kind === 'index' && r.ix_price !== null && isClosingSnapshot(r.market, r.ix_day, r.ix_at))
      closes.push({ market: r.market, symbol: r.symbol, kind: r.kind, name, day: r.ix_day!, close: r.ix_price, changePct: r.ix_change });
    if (r.kind === 'stock' && r.last_day && r.last_close !== null)
      closes.push({ market: r.market, symbol: r.symbol, kind: r.kind, name, day: r.last_day, close: r.last_close, changePct: pct(r.last_close, r.before_close) });
  }
  const group = (market: Market) => {
    const list = closes.filter((c) => c.market === market);
    const day = list.map((c) => c.day).sort().at(-1) ?? null;
    // Only closes of the newest session; an older row would read as today's.
    return { day, rows: list.filter((c) => c.day === day) };
  };
  return { items, closes: { KR: group('KR'), US: group('US') }, source: 'KIS 시세·일봉' };
}
