import { db } from './db.ts';
import { mode } from './config.ts';
import { currentBroker } from './worker.ts';
import type { Instrument, Market } from './kis/types.ts';
import { number } from './kis/http.ts';
import { issuerSources } from './market-detail-sources.ts';
import { marketClock } from './market-calendar.ts';
import { requestStreamBook } from './kis/book-stream.ts';

export async function searchInstruments(market: Market, query: string) {
  const term = query.trim().slice(0, 80);
  if (!term) return { items: [] };
  const result = await db.query<Instrument>(`SELECT market,symbol,name,exchange FROM instruments
    WHERE market=$1 AND active AND (strpos(lower(symbol),lower($2))>0 OR strpos(lower(name),lower($2))>0)
    ORDER BY (lower(symbol)=lower($2)) DESC,(lower(name)=lower($2)) DESC,
      (strpos(lower(symbol),lower($2))=1) DESC,symbol LIMIT 30`, [market, term]);
  return { items: result.rows };
}

export async function instrument(market: Market, symbol: string): Promise<Instrument | null> {
  if (!(market === 'KR' ? /^[A-Z0-9]{6}$/ : /^[A-Z0-9][A-Z0-9.-]{0,15}$/).test(symbol)) return null;
  const { rows } = await db.query<Instrument>(`
    SELECT $1::text AS market,$2::text AS symbol,name,exchange FROM (
      SELECT name,exchange,1 AS priority FROM instruments WHERE market=$1 AND symbol=$2
      UNION ALL SELECT name,exchange,2 FROM candidates WHERE market=$1 AND symbol=$2
      UNION ALL SELECT h->>'name',h->>'exchange',3 FROM
        (SELECT holdings FROM valuations ORDER BY as_of DESC LIMIT 1) v,
        LATERAL jsonb_array_elements(v.holdings) h WHERE h->>'market'=$1 AND h->>'symbol'=$2
      UNION ALL SELECT name,CASE WHEN market='KR' THEN 'KRX' END,4 FROM latest_quotes
        WHERE market=$1 AND symbol=$2 AND currency<>'POINT'
    ) i ORDER BY priority LIMIT 1`, [market,symbol]);
  return rows[0] ?? null;
}

function cache<T>(ttl: number, task: (item: Instrument) => Promise<T>) {
  const entries = new Map<string, { until: number; value: T }>();
  const pending = new Map<string, Promise<T>>();
  return async (item: Instrument) => {
    const key = item.market + '/' + item.symbol;
    const cached = entries.get(key);
    if (cached && cached.until > Date.now()) return cached.value;
    const inflight = pending.get(key);
    if (inflight) return inflight;
    // A fast sweep of search results must not flood KIS's shared rate limiter.
    if (pending.size >= 3) throw Error('다른 종목 자료를 조회 중입니다. 잠시 후 다시 조회하세요.');
    const request = task(item).then(value => {
      if (entries.size >= 128) entries.delete(entries.keys().next().value!);
      entries.set(key, { value, until: Date.now() + ttl });
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}

const fetchHistory = cache(15 * 60_000, async (item) => {
  const broker = currentBroker();
  if (!broker) return [];
  const prices = await broker.daily(item.market, item.symbol, item.exchange);
  return prices.map(p => ({ day: p.tradingDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'), close:p.close, volume:p.volume }));
});

export async function marketDetail(market: Market, symbol: string, includeHistory = true) {
  const item = await instrument(market,symbol);
  if (!item) return null;
  const [series, quote] = await Promise.all([
    includeHistory ? db.query<{day:string;close:number;volume:number|null}>(`SELECT day::text,close::float8,volume::float8 FROM daily_prices
      WHERE market=$1 AND symbol=$2 ORDER BY day DESC LIMIT 90`,[market,symbol]) : {rows:[]},
    db.query(`SELECT price::float8,as_of AS "asOf",source_time AS "sourceTime",quality FROM latest_quotes
      WHERE market=$1 AND symbol=$2 AND currency<>'POINT'`,[market,symbol]),
  ]);
  let history = series.rows.reverse(), historyNote = null;
  const lastDay = history.at(-1)?.day;
  const stale = !lastDay || Date.parse(lastDay+'T00:00:00Z') < Date.now()-7*86_400_000;
  if (includeHistory && (history.length < 2 || stale) && mode !== 'fixture') {
    try {
      const fresh = await fetchHistory(item);
      const days = new Map([...history,...fresh].map(p => [p.day,p]));
      history = [...days.values()].sort((a,b) => a.day.localeCompare(b.day)).slice(-90);
    } catch { historyNote = '한국투자증권 일봉 조회 대기'; }
  }
  return { ...item, fixture: mode === 'fixture', quote: quote.rows[0] ?? null, history, historyNote };
}

type Raw = Record<string,unknown>;
export function readBook(market: Market, body: Raw) {
  const sections = [body.output1,body.output2,body.output3].flat().filter(
    (v): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v));
  const fields = Object.assign({}, ...sections) as Raw;
  function levels(side: 'ask'|'bid') {
    const out: {level:number;price:number;quantity:number|null}[] = [];
    for (let level=1; level <= (market==='KR' ? 10 : 1); level++) {
      const price = number(fields[(market==='KR' ? side+'p' : 'p'+side) + level]);
      const qty = number(fields[(market==='KR' ? side+'p_rsqn' : 'v'+side) + level]);
      if (price !== null && price > 0) out.push({ level, price, quantity:qty !== null && qty >= 0 ? qty : null });
    }
    return out;
  }
  return { asks: levels('ask'), bids: levels('bid') };
}

const fetchBook = cache(2800, async (item) => {
  const broker = currentBroker();
  const kr = item.market === 'KR';
  const empty = { asks: [], bids: [], asOf:null, notice:null as string|null };
  if (mode === 'fixture') return { ...empty, notice:'합성 계좌에는 호가 원장이 없습니다.' };
  if (!kr && mode === 'paper') return { ...empty, notice:'KIS 모의계좌는 미국 주식 호가 조회를 지원하지 않습니다.' };
  if (!broker) return { ...empty, notice:'한국투자증권 연결 대기' };
  const codes: Record<string,string> = {NASD:'NAS',NYSE:'NYS',AMEX:'AMS'};
  if (!kr && !codes[item.exchange]) return {...empty, notice:'호가를 조회할 미국 거래소 확인 대기'};
  try {
    const { body } = kr ? await broker.http.request('/uapi/domestic-stock/v1/quotations/inquire-asking-price-exp-ccn',
      'FHKST01010200',{FID_COND_MRKT_DIV_CODE:'J',FID_INPUT_ISCD:item.symbol}) :
      await broker.http.request('/uapi/overseas-price/v1/quotations/inquire-asking-price','HHDFS76200100',
        {AUTH:'',EXCD:codes[item.exchange],SYMB:item.symbol});
    const book = readBook(item.market,body);
    return { ...book, asOf:new Date().toISOString(), notice:book.asks.length || book.bids.length ? null : '현재 수신된 호가가 없습니다.' };
  } catch { return {...empty, notice:'한국투자증권 호가 조회에 실패했습니다. 다시 조회할 수 있습니다.'}; }
});
export async function orderBook(market: Market, symbol: string) {
  const item = await instrument(market,symbol);
  if (!item) return null;
  const open=marketClock(market,new Date()).phase==='open';
  const broker=currentBroker();
  if (open && broker && mode!=='fixture') {
    const book=requestStreamBook(broker.http,item);
    if (book) return {...book, notice:null, source:'stream',refreshAfterMs:1000};
  }
  const book=await fetchBook(item);
  const supported=mode!=='fixture' && !(market==='US' && mode==='paper');
  return {...book, source:book.asOf?'snapshot':'unavailable', refreshAfterMs:supported?(open?3000:30_000):0};
}

const sourceCache = cache(20 * 60_000, (item) => issuerSources(item,mode === 'fixture'));
export async function marketSources(market: Market, symbol: string) {
  const item = await instrument(market,symbol);
  return item ? sourceCache(item) : null;
}
