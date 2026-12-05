import type { AccountBalances, DailyPrice, Instrument, Market } from './kis/types.ts';
import { db, transaction } from './db.ts';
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
  return {cash,nav,holdings,note:nav===null?'잠정 · 전체 순자산 또는 환율 대사 자료 대기':'증권사 원화 계좌 평가 · 기준 시각 확인'};
}
export async function recordBalance(a:AccountBalances,client:QueryClient=db){
  const v=accountView(a);
  const details={mode:a.mode,cash:a.cash,exchangeRateUsdKrw:a.exchangeRateUsdKrw,totalNavKrw:a.totalNavKrw,
    overseasSecuritiesKrw:a.overseasSecuritiesKrw ?? null};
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
  });
}
export async function saveHistory(item:Instrument,prices:DailyPrice[],asOf:Date){
  await transaction(async c=>{
    const valid=prices.filter(p=>/^(\d{8}|\d{4}-\d{2}-\d{2})$/.test(p.tradingDate)&&p.close>0);
    const rows=valid.map(p=>({day:p.tradingDate,close:p.close,volume:p.volume}));
    await c.query(`INSERT INTO daily_prices(market,symbol,day,close,volume)
      SELECT $1,$2,day::date,close,volume FROM jsonb_to_recordset($3) AS p(day text,close numeric,volume numeric)
      ON CONFLICT(market,symbol,day) DO UPDATE SET close=excluded.close,volume=excluded.volume`,[item.market,item.symbol,JSON.stringify(rows)]);
    await c.query('UPDATE instruments SET scanned_at=$3 WHERE market=$1 AND symbol=$2',[item.market,item.symbol,asOf]);
  });
}
export async function scanItems(market:Market,count:number):Promise<Instrument[]>{
  return (await db.query(`SELECT market,exchange,symbol,name FROM instruments WHERE market=$1 AND active=true AND (scanned_at IS NULL OR scanned_at<now()-interval '18 hours') ORDER BY scanned_at NULLS FIRST,symbol LIMIT $2`,[market,count])).rows;
}
export async function setState(key:string,value:unknown){
  await db.query('INSERT INTO worker_state(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=now()',[key,JSON.stringify(value)]);
}
