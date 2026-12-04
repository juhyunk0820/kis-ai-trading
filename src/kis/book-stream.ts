import {number, type KisHttp} from './http.ts';
import type {Instrument, Market} from './types.ts';

type Level = {level:number; price:number; quantity:number|null};
export type StreamBook = {asks:Level[]; bids:Level[]; asOf:string};
type Interest = {item:Instrument; expires:number; last?:StreamBook};
const perClient = new WeakMap<KisHttp,Map<string,Interest>>();
export const bookIds = {KR:'H0STASP0', US:'HDFSASP0'} as const;
const exchanges:Record<string,string> = {NASD:'NAS',NYSE:'NYS',AMEX:'AMS'};
function interests(http:KisHttp) {
  let map = perClient.get(http);
  if (!map) { map=new Map(); perClient.set(http,map); }
  return map;
}
export function demandedBooks(http:KisHttp, now=Date.now()) {
  const map=interests(http);
  for (const [key,value] of map) if (value.expires<=now) map.delete(key);
  return map;
}
export function requestStreamBook(http:KisHttp,item:Instrument,now=Date.now()) {
  if (item.market==='US' && (http.mode==='paper' || !exchanges[item.exchange])) return null;
  const key=item.market+':'+item.symbol, map=demandedBooks(http,now);
  let slot=map.get(key);
  if (!slot) {
    if (map.size>=4) return null;
    slot={item,expires:0}; map.set(key,slot);
  }
  slot.expires=now+20_000;
  return slot.last && now-Date.parse(slot.last.asOf)<10_000 ? slot.last : null;
}
export function bookSubscription(item:Instrument) {
  return {tr_id:bookIds[item.market],tr_key:item.market==='KR'?item.symbol:'D'+exchanges[item.exchange]+item.symbol};
}
// KRX sends 10 contiguous price blocks then their sizes. US prices and sizes repeat per level.
export function parseBooks(raw:string, asOf=new Date().toISOString()) {
  const [flag,id,countText,payload]=raw.split('|');
  if (flag!=='0'||!payload||(id!==bookIds.KR && id!==bookIds.US)||!/^\d{1,4}$/.test(countText)) return [];
  const count=Number(countText), fields=payload.split('^'),kr=id===bookIds.KR;
  if (!count) return [];
  if (fields.at(-1)==='' && fields.length%count) fields.pop();
  const width=fields.length/count;
  if (!Number.isInteger(width)||width<(kr?43:15)) return [];
  const results: {key:string;book:StreamBook}[]=[];
  for(let base=0; base<fields.length; base+=width) {
    const market:Market=kr?'KR':'US',symbol=fields[base+(kr?0:1)],asks:Level[]=[],bids:Level[]=[];
    const append=(list:Level[],level:number,p:number,q:number) => {
      if (q>=width) return;
      const price=number(fields[base+p]),qty=number(fields[base+q]);
      if(price!==null && price>0) list.push({level,price,quantity:qty!==null&&qty>=0?qty:null});
    };
    for(let i=0;i<10;i++){
      append(asks,i+1,kr?3+i:12+6*i,kr?23+i:14+6*i);
      append(bids,i+1,kr?13+i:11+6*i,kr?33+i:13+6*i);
    }
    if(symbol&&(asks.length||bids.length)) results.push({key:market+':'+symbol,book:{asks,bids,asOf}});
  }
  return results;
}
