import WebSocket from 'ws';
import {setTimeout as delay} from 'node:timers/promises';
import { type KisHttp, number } from './http.ts';
import type {Instrument,Quote} from './types.ts';
import {bookIds, bookSubscription, demandedBooks, parseBooks} from './book-stream.ts';

const usKeys: Record<string,string> = { NASD:'NAS', NYSE:'NYS', AMEX:'AMS' };
const indexKeys: Record<string,string> = {KOSPI:'0001',KOSDAQ:'1001'};
let receiveSequence = 0;
function timestamp(date: string, clock: string) {
  if (!/^\d{8}$/.test(date) || !/^\d{6}$/.test(clock)) return null;
  const epoch = Date.parse(date.slice(0,4)+'-'+date.slice(4,6)+'-'+date.slice(6)+'T'+clock.slice(0,2)+':'+clock.slice(2,4)+':'+clock.slice(4)+'+09:00');
  return Number.isFinite(epoch) ? new Date(epoch).toISOString() : null;
}
export function parseTrades(raw: string, receivedAt = new Date().toISOString()): Quote[] {
  const [flag,id,count,input] = raw.split('|');
  const index = id === 'H0UPCNT0', kr = id === 'H0STCNT0' || index;
  if (flag !== '0' || (!kr && id !== 'HDFSCNT0') || !/^\d{1,4}$/.test(count) || !input) return [];
  const fields = input.split('^'), num = Number(count);
  if (fields.at(-1) === '' && fields.length % num !== 0) fields.pop();
  const width = fields.length / num;
  if (!num || !Number.isInteger(width) || width < (index ? 30 : kr ? 46 : 26)) return [];
  const quotes: Quote[] = [];
  for (let i = 0; i < fields.length; i += width) {
    if (index) {
      const symbol = Object.keys(indexKeys).find(key=>indexKeys[key] === fields[i]), price = number(fields[i+2]);
      // The index feed supplies only a local trading time, without a business date.
      if (symbol && price !== null && price > 0) quotes.push({market:'KR',symbol,currency:'POINT',price,receivedAt,sourceTime:null,kind:'index',sequence:++receiveSequence});
      continue;
    }
    const symbol = fields[i + (kr ? 0 : 1)], price = number(fields[i + (kr ? 2 : 11)]);
    const sourceTime = timestamp(fields[i+(kr ? 33 : 6)],fields[i+(kr ? 1 : 7)]);
    if (!symbol || price === null || price <= 0 || !sourceTime) continue;
    quotes.push({market:kr ? 'KR':'US',symbol,currency:kr ? 'KRW':'USD',price,receivedAt,sourceTime,kind:'trade',sequence:++receiveSequence});
  }
  return quotes;
}
async function connection(http: KisHttp, items: Instrument[], onQuote:(q:Quote)=>void, signal:AbortSignal) {
  const key = await http.approval();
  if (signal.aborted) return;
  const url = http.mode === 'paper' ? 'ws://ops.koreainvestment.com:31000/tryitout' : 'ws://ops.koreainvestment.com:21000/tryitout';
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(url, {handshakeTimeout:15000, maxPayload:2*1024*1024});
    const stop = () => ws.terminate();
    let last = Date.now(), next = 0;
    const activeBooks=new Map<string,Instrument>();
    const denied=new Set<string>();
    const send=(input:{tr_id:string;tr_key:string},tr_type:string) => ws.send(JSON.stringify({
      header:{approval_key:key,custtype:'P',tr_type,'content-type':'utf-8'},body:{input},
    }));
    const subscribe = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (next === items.length) {
        const wanted=demandedBooks(http);
        for (const [k,item] of activeBooks) if (!wanted.has(k)) {
          send(bookSubscription(item),'2');activeBooks.delete(k);return;
        }
        if (items.length+activeBooks.size<41) for (const [k,slot] of wanted) {
          if (activeBooks.has(k) || denied.has(bookIds[slot.item.market])) continue;
          send(bookSubscription(slot.item),'1');activeBooks.set(k,slot.item);return;
        }
        return;
      }
      const item = items[next++], kr = item.market === 'KR';
      const isIndex = item.exchange === 'INDEX';
      send({tr_id:isIndex ? 'H0UPCNT0' : kr ? 'H0STCNT0':'HDFSCNT0',
          tr_key:isIndex ? indexKeys[item.symbol] : kr ? item.symbol:'D'+usKeys[item.exchange]+item.symbol},'1');
    },120);
    const watchdog = setInterval(() => { if (Date.now() - last > 120000) stop(); },15000);
    signal.addEventListener('abort', stop, {once:true});
    ws.on('error', () => ws.terminate());
    ws.on('message', data => {
      last = Date.now();
      const raw = data.toString();
      try {
        if (raw.startsWith('{')) {
          const msg = JSON.parse(raw);
          if (msg.header?.tr_id === 'PINGPONG') ws.pong(raw);
          else if (msg.body?.rt_cd && msg.body.rt_cd !== '0') {
            if (Object.values(bookIds).includes(msg.header?.tr_id)) denied.add(msg.header.tr_id);
            else stop();
          }
        } else {
          if (activeBooks.size) for (const {key:k,book} of parseBooks(raw)) {
            const slot=demandedBooks(http).get(k);
            if (slot && activeBooks.has(k)) slot.last=book;
          }
          for (const q of parseTrades(raw)) if (items.some(item => item.market === q.market && item.symbol === q.symbol)) onQuote(q);
        }
      } catch { stop(); }
    });
    ws.once('close', () => {
      clearInterval(subscribe); clearInterval(watchdog); signal.removeEventListener('abort',stop);
      if (signal.aborted) resolve(); else reject(new Error('KIS 시세 스트림 연결 종료'));
    });
  });
}
export async function streamTrades(http: KisHttp, requested: Instrument[], onQuote:(q:Quote)=>void, signal:AbortSignal) {
  const supported = requested.filter(item => item.exchange === 'INDEX' ?
    item.market === 'KR' && http.mode === 'live' && Object.hasOwn(indexKeys,item.symbol) :
    item.market === 'KR' || (http.mode === 'live' && usKeys[item.exchange]));
  const items = [...new Map(supported.map(item => [item.market+'|'+item.exchange+'|'+item.symbol,item])).values()];
  if (items.length > 41) throw new Error('KIS 실시간 동시 등록 한도 41개 초과');
  if (!items.length) return;
  let backoff = 1000;
  while (!signal.aborted) {
    const connected = Date.now();
    try { await connection(http,items,onQuote,signal); }
    catch {
      if (!signal.aborted) await delay(backoff,undefined,{signal}).catch(() => {});
      backoff = Date.now()-connected > 120000 ? 1000 : Math.min(30000,backoff*2);
    }
  }
}
