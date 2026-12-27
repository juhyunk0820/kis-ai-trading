import type { AccountBalances, DailyPrice, Instrument, Market, SectorCode } from './kis/types.ts';
import { db, transaction } from './db.ts';
import { lastClosedSession } from './market-calendar.ts';
import { appendPriceRevisions } from './price-revisions.ts';
import {writeQuoteBatch, type QueryClient, type QualityQuote} from './quote-store.ts';
export type {QualityQuote} from './quote-store.ts';
export async function recordQuoteBatch(orderedQuotes: readonly QualityQuote[], client:QueryClient=db) {
  await writeQuoteBatch(client,orderedQuotes);
}
export async function recordQuote(q:QualityQuote){
  await recordQuoteBatch([q]);
}
export function accountView(a:AccountBalances){
  const fx=a.exchangeRateUsdKrw;
  const cash=a.cash.KRW!==null&&a.cash.USD!==null&&(a.cash.USD===0||fx!==null)?a.cash.KRW+a.cash.USD*(fx??0):null;
  const nav=a.totalNavKrw;
  const holdings=a.holdings.map(h=>{
    const value=h.marketValue;
    const won=value===null?null:h.currency==='KRW'?value:fx===null?null:value*fx;
    return {...h,valueKrw:won,weightPct:won!==null&&nav!==null&&nav>0?won/nav*100:null};
  });
  const basis=a.mode==='paper'?'모의계좌 조회에 증권사 순자산이 포함되지 않습니다.':'증권사 순자산 확인 대기';
  return {cash,nav,holdings,note:nav===null?basis+(fx===null?' · 환율 확인 대기':''):'증권사 원화 계좌 평가 · 기준 시각 확인'};
}
export async function recordBalance(a:AccountBalances,client:QueryClient=db,balanceStartedAt?:string){
  const v=accountView(a);
  const details={mode:a.mode,cash:a.cash,exchangeRateUsdKrw:a.exchangeRateUsdKrw,totalNavKrw:a.totalNavKrw,
    overseasSecuritiesKrw:a.overseasSecuritiesKrw ?? null,balanceStartedAt};
  await client.query('INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,note,account_details) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',
    [a.receivedAt,v.nav,v.cash,a.exchangeRateUsdKrw,JSON.stringify(v.holdings),v.note,JSON.stringify(details)]);
}
export async function saveUniverse(instruments:Instrument[]){
  if(!instruments.length)throw Error('빈 종목 목록');
  const market=instruments[0].market;
  if(instruments.some(i=>i.market!==market))throw Error('종목 목록의 시장이 다릅니다.');
  await transaction(async c=>{
    await c.query('UPDATE instruments SET active=false WHERE market=$1',[market]);
    await c.query(`INSERT INTO instruments(market,exchange,symbol,name,english_name,active)
       SELECT DISTINCT ON (market,symbol) market,exchange,symbol,name,"englishName",true
       FROM jsonb_to_recordset($1) AS t(market text,exchange text,symbol text,name text,"englishName" text)
       ORDER BY market,symbol,exchange ON CONFLICT(market,symbol) DO UPDATE SET
         exchange=excluded.exchange,name=excluded.name,english_name=excluded.english_name,active=true`,[JSON.stringify(instruments)]);
    const meta=instruments.filter(i=>i.meta).map(i=>({symbol:i.symbol,...i.meta}));
    if(meta.length)await c.query(`INSERT INTO instrument_meta(market,symbol,sector_large,sector_medium,sector_small,industry_code,
         market_cap_krw,listed_shares,trading_halted,administrative,market_warning,updated_at)
       SELECT DISTINCT ON (symbol) $1,symbol,"sectorLarge","sectorMedium","sectorSmall","industryCode",
         "marketCapKrw","listedShares","tradingHalted",administrative,"marketWarning",now()
       FROM jsonb_to_recordset($2) AS t(symbol text,"sectorLarge" text,"sectorMedium" text,"sectorSmall" text,"industryCode" text,
         "marketCapKrw" numeric,"listedShares" numeric,"tradingHalted" boolean,administrative boolean,"marketWarning" text)
       ORDER BY symbol ON CONFLICT(market,symbol) DO UPDATE SET sector_large=excluded.sector_large,sector_medium=excluded.sector_medium,
         sector_small=excluded.sector_small,industry_code=excluded.industry_code,market_cap_krw=excluded.market_cap_krw,
         listed_shares=excluded.listed_shares,trading_halted=excluded.trading_halted,administrative=excluded.administrative,
         market_warning=excluded.market_warning,updated_at=excluded.updated_at`,[market,JSON.stringify(meta)]);
  });
}
export async function saveSectorCodes(codes:SectorCode[]){
  if(!codes.length)throw Error('빈 업종 코드 목록');
  await db.query(`INSERT INTO sector_codes(division,code,name,updated_at)
     SELECT DISTINCT ON (division,code) division,code,name,now() FROM jsonb_to_recordset($1) AS t(division text,code text,name text)
     ORDER BY division,code ON CONFLICT(division,code) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at`,[JSON.stringify(codes)]);
}
/** Upserts daily bars. touchScan=false for history backfill, which must not reset the daily rotating scan. */
export async function saveHistory(item:Pick<Instrument,'market'|'symbol'>&Partial<Instrument>,prices:DailyPrice[],asOf:Date,touchScan=true,
  { observedAt=asOf, source='kis.daily' }:{observedAt?:Date;source?:'kis.daily'|'kis.chart'}={}){
  await transaction(async c=>{
    // Only settled sessions: a candle of a session still trading would be read as a final close downstream.
    const last=lastClosedSession(item.market,asOf)?.date.replaceAll('-','');
    const valid=prices.filter(p=>/^(\d{8}|\d{4}-\d{2}-\d{2})$/.test(p.tradingDate)&&p.close>0&&(!last||p.tradingDate.replaceAll('-','')<=last));
    const positive=(v:number|null|undefined)=>typeof v==='number'&&v>0?v:null;
    const rows=valid.map(p=>({day:p.tradingDate,open:positive(p.open),high:positive(p.high),low:positive(p.low),close:p.close,volume:p.volume}));
    // A later fetch without extrema never erases ones already stored for that day.
    await c.query(`INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume,stored_at)
      SELECT $1,$2,day::date,open,high,low,close,volume,now()
      FROM jsonb_to_recordset($3) AS p(day text,open numeric,high numeric,low numeric,close numeric,volume numeric)
      ON CONFLICT(market,symbol,day) DO UPDATE SET close=excluded.close,
        volume=CASE WHEN $4 THEN coalesce(excluded.volume,daily_prices.volume) ELSE excluded.volume END,stored_at=excluded.stored_at,
        open=coalesce(excluded.open,daily_prices.open),high=coalesce(excluded.high,daily_prices.high),
        low=coalesce(excluded.low,daily_prices.low)`,[item.market,item.symbol,JSON.stringify(rows),source==='kis.chart']);
    await appendPriceRevisions(c,item.market,item.symbol,valid,source,asOf,observedAt);
    if(touchScan)await c.query('UPDATE instruments SET scanned_at=$3 WHERE market=$1 AND symbol=$2',[item.market,item.symbol,asOf]);
  });
}
export async function scanItems(market:Market,count:number):Promise<Instrument[]>{
  return (await db.query(`SELECT market,exchange,symbol,name FROM instruments WHERE market=$1 AND active=true AND (scanned_at IS NULL OR scanned_at<now()-interval '18 hours') ORDER BY EXISTS(SELECT 1 FROM watchlist w WHERE w.market=instruments.market AND w.symbol=instruments.symbol) DESC,scanned_at NULLS FIRST,symbol LIMIT $2`,[market,count])).rows;
}
export async function setState(key:string,value:unknown){
  await db.query('INSERT INTO worker_state(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=now()',[key,JSON.stringify(value)]);
}
