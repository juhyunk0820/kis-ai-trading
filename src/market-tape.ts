// 시장 시세: the scrolling ticker strip and the verified-close table, from the app's own KIS data.
// Mirrors the lab dashboard's "시장 시세" (KS11, KQ11, IXIC, DJI, GSPC, 005930, 000660, AAPL, MSFT).
import type { PoolClient } from 'pg';
import { lastClosedSession, marketClock, type Session } from './market-calendar.ts';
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

const connectionLabels = {
  connecting: '구독 연결 중', connected: '구독 연결됨', disconnected: '구독 연결 끊김', error: '수집 오류',
};

/** Only current aggregate counters belong in the market panel. A socket ACK is not a trade. */
export function formatFeedStatus(row?: Record<string, unknown>, now = new Date()) {
  if (!row?.value || typeof row.value !== 'object') return null;
  const age = +now - +new Date(row.updatedAt as string | Date);
  if (!Number.isFinite(age) || age < 0 || age > 90_000) return '시세 수집 상태 갱신 대기';
  const v = row.value as Record<string, unknown>;
  if (v.phase === 'closed') return '장외 · 정규장 시세 구독 대기';
  if (typeof v.phase !== 'string' || !Object.hasOwn(connectionLabels, v.phase)) return null;
  const markets = Array.isArray(v.activeMarkets) ? v.activeMarkets : [];
  const market = [markets.includes('KR') && '국내', markets.includes('US') && '미국'].filter(Boolean).join('·');
  const parts = [market, connectionLabels[v.phase as keyof typeof connectionLabels]];
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (count(v.receiving) && count(v.requested)) parts.push('최근 30초 구독 수신 ' + v.receiving + '/' + v.requested);
  if (count(v.polling) && v.polling) parts.push('조회 대상 ' + v.polling);
  if (count(v.denied) && v.denied) parts.push('구독 거부 ' + v.denied);
  if (count(v.overflow) && v.overflow) parts.push('한도 초과 ' + v.overflow);
  const tick = typeof v.lastTickAt === 'string' ? Date.parse(v.lastTickAt) : NaN;
  if (Number.isFinite(tick) && tick <= +now) parts.push('마지막 구독 수신 ' +
    new Date(tick).toLocaleTimeString('en-GB', {timeZone: 'Asia/Seoul', hourCycle: 'h23'}) + ' KST');
  return parts.filter(Boolean).join(' · ');
}

export type TapeItem = {
  market: Market; symbol: string; kind: 'index' | 'stock'; name: string; held: boolean;
  price: number | null; currency: string | null; changePct: number | null; asOf: string | null; live: boolean;
  quality: string | null; sourceTime: string | null; sourceDay: string | null; receivedAt: string | null;
  statusLabel: string;
};
export type CloseRow = { market: Market; symbol: string; kind: 'index' | 'stock'; name: string; day: string; close: number; changePct: number | null };
type Row = {
  ord: number; market: Market; symbol: string; kind: 'index' | 'stock'; label: string; held: boolean; name: string | null;
  price: number | null; currency: string | null; quality: string | null; received_at: Date | null;
  source_time: Date | null; source_day: string | null; daily_change: number | null;
  prev_day: string | null; prev_close: number | null;
  ix_price: number | null; ix_change: number | null; ix_day: string | null; ix_at: Date | null;
  last_day: string | null; last_close: number | null; before_day: string | null; before_close: number | null;
};
const pct = (now: number | null, before: number | null) =>
  now !== null && before !== null && before > 0 ? Number(((now / before - 1) * 100).toFixed(2)) : null;

// Receipt time alone proves neither a trade nor an exchange timestamp.
function describe(r: Row, now: Date, session: Session, closedDay?: string) {
  const received = r.received_at;
  const source = r.source_time;
  const sourceSession = source ? marketClock(r.market, source) : null;
  const sourceDay = r.source_day ?? sourceSession?.date ?? null;
  const subscribed = r.quality === '지수 구독' || r.quality === '체결 구독' || r.quality === '체결';
  const channel = subscribed ? '구독' : r.quality?.startsWith('모의 조회') ? '모의 조회' : '조회';
  const stale = (at: Date) => +now - +at >= 5 * 60_000;
  let statusLabel: string;
  let live = false;
  if (!received || r.price === null) statusLabel = '수신 대기';
  else if (+received > +now || (source && +source > +now) || (sourceDay && sourceDay > session.date) ||
    (sourceSession && sourceSession.date !== sourceDay)) statusLabel = '시각 확인 필요';
  else if (session.phase === 'unknown') statusLabel = '거래일 미확인';
  else if (session.phase !== 'open') {
    const day = sourceDay ?? marketClock(r.market, received).date;
    statusLabel = closedDay && day < closedDay ? '지난 시세' : '장외 · ' + channel;
  } else if ((sourceDay && sourceDay !== session.date) || +received < Date.parse(session.open!)) statusLabel = '이전 시세';
  else if (stale(received)) statusLabel = '수신 지연';
  else if (source && (stale(source) || sourceSession?.phase !== 'open')) statusLabel = '원본 지연';
  else if (!subscribed) statusLabel = channel + ' · 지연 가능';
  else if (!source) statusLabel = '구독 · 시각 미확인';
  else { statusLabel = '장중 구독'; live = true; }
  return {
    live, statusLabel, quality: r.quality, sourceDay, sourceTime: source?.toISOString() ?? null,
    receivedAt: received?.toISOString() ?? null, asOf: (source ?? received)?.toISOString() ?? null,
  };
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
  const sessions = { KR: marketClock('KR', now), US: marketClock('US', now) };
  const closed = { KR: lastClosedSession('KR', now), US: lastClosedSession('US', now) };
  const { rows } = await client.query<Row>(
    `SELECT t.ord,t.market,t.symbol,t.kind,t.label,t.held,i.name,lq.price::float8 AS price,lq.currency,lq.quality,
       lq.as_of AS received_at,lq.source_time,q.source_day::text,q.daily_change_pct::float8 AS daily_change,
       prev.close::float8 AS prev_close,prev.day::text AS prev_day,
       ix.price::float8 AS ix_price,ix.daily_change_pct::float8 AS ix_change,ix.source_day::text AS ix_day,ix.as_of AS ix_at,
       d.days[1]::text AS last_day,d.closes[1]::float8 AS last_close,d.days[2]::text AS before_day,d.closes[2]::float8 AS before_close
     FROM jsonb_to_recordset($1) AS t(ord int,market text,symbol text,kind text,label text,held boolean,closed_day date,closed_at timestamptz)
     LEFT JOIN instruments i ON i.market=t.market AND i.symbol=t.symbol
     LEFT JOIN latest_quotes lq ON lq.market=t.market AND lq.symbol=t.symbol AND lq.price>0
     LEFT JOIN quotes q ON (q.market,q.symbol,q.as_of,q.tick_no)=(lq.market,lq.symbol,lq.as_of,lq.tick_no)
     LEFT JOIN LATERAL (SELECT day,close FROM daily_prices p WHERE p.market=t.market AND p.symbol=t.symbol
       AND p.day<coalesce(q.source_day,(coalesce(lq.source_time,lq.as_of) AT TIME ZONE CASE t.market WHEN 'KR' THEN 'Asia/Seoul' ELSE 'America/New_York' END)::date)
       ORDER BY p.day DESC LIMIT 1) prev ON t.kind='stock'
     LEFT JOIN LATERAL (SELECT price,daily_change_pct,source_day,as_of FROM quotes z WHERE t.kind='index'
       AND z.market=t.market AND z.symbol=t.symbol AND z.currency='POINT' AND z.price>0 AND z.quality LIKE '지수 조회%'
       AND z.as_of<=$2 AND (z.source_day<t.closed_day OR (z.source_day=t.closed_day AND z.as_of>=t.closed_at))
       ORDER BY z.as_of DESC,z.tick_no DESC LIMIT 1) ix ON true
     LEFT JOIN LATERAL (SELECT array_agg(day ORDER BY day DESC) AS days,array_agg(close ORDER BY day DESC) AS closes FROM (
       SELECT day,close FROM daily_prices p WHERE p.market=t.market AND p.symbol=t.symbol AND p.day<=t.closed_day ORDER BY day DESC LIMIT 2) x) d ON t.kind='stock'
     ORDER BY t.ord`,
    [JSON.stringify(specs.map((s, ord) => ({ ...s, ord, closed_day: closed[s.market]?.date, closed_at: closed[s.market]?.close }))), now],
  );
  const items: TapeItem[] = [];
  const closes: CloseRow[] = [];
  // A gap in the daily history must not turn a multi-day move into a one-day percentage.
  const previous = new Map<string, string | undefined>();
  const priorClose = (market: Market, day: string | null, prevDay: string | null, value: number | null) => {
    if (!day || !prevDay) return null;
    const key = market + day;
    const beforeOpen = market === 'KR' ? 'T00:00:00+09:00' : 'T05:00:00Z';
    if (!previous.has(key)) previous.set(key, lastClosedSession(market, new Date(day + beforeOpen))?.date);
    return previous.get(key) === prevDay ? value : null;
  };
  for (const r of rows) {
    const name = r.kind === 'index' ? r.label : r.name ?? r.label;
    const timing = describe(r, now, sessions[r.market], closed[r.market]?.date);
    const day = timing.sourceDay ?? (r.received_at ? marketClock(r.market, r.received_at).date : null);
    const changePct = r.kind === 'stock' ? pct(r.price, priorClose(r.market, day, r.prev_day, r.prev_close)) : r.daily_change;
    items.push({
      market: r.market, symbol: r.symbol, kind: r.kind, name, held: r.held, price: r.price, changePct, ...timing,
      currency: r.kind === 'index' ? 'POINT' : r.currency ?? (r.market === 'KR' ? 'KRW' : 'USD'),
    });
    if (r.kind === 'index' && r.ix_price !== null && isClosingSnapshot(r.market, r.ix_day, r.ix_at))
      closes.push({ market: r.market, symbol: r.symbol, kind: r.kind, name, day: r.ix_day!, close: r.ix_price, changePct: r.ix_change });
    if (r.kind === 'stock' && r.last_day && r.last_close !== null)
      closes.push({ market: r.market, symbol: r.symbol, kind: r.kind, name, day: r.last_day, close: r.last_close,
        changePct: pct(r.last_close, priorClose(r.market, r.last_day, r.before_day, r.before_close)) });
  }
  const group = (market: Market) => {
    const list = closes.filter((c) => c.market === market);
    const day = list.map((c) => c.day).sort().at(-1) ?? null;
    // Only closes of the newest session; an older row would read as today's.
    return { day, rows: list.filter((c) => c.day === day) };
  };
  return { items, closes: { KR: group('KR'), US: group('US') }, source: 'KIS 시세·일봉' };
}
