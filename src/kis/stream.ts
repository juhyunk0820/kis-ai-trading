import WebSocket from 'ws';
import {setTimeout as delay} from 'node:timers/promises';
import { type KisHttp, number } from './http.ts';
import type {Instrument,Quote} from './types.ts';
import {bookIds, bookSubscription, demandedBooks, exchanges, parseBooks, streamTimestamp, validUsKey} from './book-stream.ts';

const indexKeys: Record<string,string> = {KOSPI:'0001',KOSDAQ:'1001'};
export type StreamStatus = {
  state:'connecting'|'connected'|'disconnected'|'denied'|'subscribed';
  trId?:string; key?:string;
};
type Report = (event:StreamStatus)=>void;
const openSocket = (url:string) => new WebSocket(url, {handshakeTimeout:15000, maxPayload:2*1024*1024});
let receiveSequence = 0;
function indexChange(sign:string, value:string) {
  const pct=number(value);
  if (pct===null) return null;
  if (sign==='4'||sign==='5') return pct===0?0:-Math.abs(pct);
  if (sign==='1'||sign==='2') return pct<0?null:pct;
  if (sign==='3') return pct===0?0:null;
  return pct;
}
export function parseTrades(raw: string, receivedAt=new Date().toISOString(), allowed?:Set<string>): Quote[] {
  const [flag,id,count,input] = raw.split('|');
  const index = id === 'H0UPCNT0', kr = id === 'H0STCNT0' || index;
  if (flag !== '0' || (!kr && id !== 'HDFSCNT0') || !/^\d{1,4}$/.test(count) || !input) return [];
  const fields = input.split('^'), num = Number(count);
  if (fields.at(-1) === '' && fields.length % num !== 0) fields.pop();
  const width = fields.length / num;
  if (!num || !Number.isInteger(width) || width < (index ? 30 : kr ? 46 : 26)) return [];
  const quotes: Quote[] = [];
  for (let i = 0; i < fields.length; i += width) {
    if (allowed && !allowed.has(id+':'+fields[i])) continue;
    if (index) {
      const symbol = Object.keys(indexKeys).find(key=>indexKeys[key] === fields[i]), price = number(fields[i+2]);
      const sourceTime=streamTimestamp(null,fields[i+1],receivedAt,300_000);
      if (!symbol || price===null || price<=0 || !sourceTime) continue;
      quotes.push({market:'KR',symbol,currency:'POINT',price,receivedAt,sourceTime,kind:'index',
        changePercent:indexChange(fields[i+3],fields[i+9]),sequence:++receiveSequence});
      continue;
    }
    const symbol = fields[i + (kr ? 0 : 1)], price = number(fields[i + (kr ? 2 : 11)]);
    if (!kr && !validUsKey(fields[i],symbol)) continue;
    const sourceTime = streamTimestamp(fields[i+(kr ? 33 : 6)],fields[i+(kr ? 1 : 7)],receivedAt,300_000);
    if (!symbol || price === null || price <= 0 || !sourceTime) continue;
    quotes.push({market:kr ? 'KR':'US',symbol,currency:kr ? 'KRW':'USD',price,receivedAt,sourceTime,kind:'trade',sequence:++receiveSequence});
  }
  return quotes;
}
async function connection(http: KisHttp, items: Instrument[], onQuote:(q:Quote)=>void, signal:AbortSignal,
  report:Report, createSocket:typeof openSocket) {
  const key = await http.approval();
  if (signal.aborted) return;
  const url = http.mode === 'paper' ? 'ws://ops.koreainvestment.com:31000/tryitout' : 'ws://ops.koreainvestment.com:21000/tryitout';
  await new Promise<void>((resolve, reject) => {
    const ws = createSocket(url);
    const stop = () => ws.terminate();
    let last = Date.now(), next = 0;
    const activeBooks:ReturnType<typeof demandedBooks>=new Map();
    const allowed=new Set<string>();
    const send=(input:{tr_id:string;tr_key:string},tr_type:string) => {
      const id=input.tr_id+':'+input.tr_key;
      if(tr_type==='1') allowed.add(id);
      else allowed.delete(id);
      ws.send(JSON.stringify({
        header:{approval_key:key,custtype:'P',tr_type,'content-type':'utf-8'},body:{input},
      }));
    };
    const subscribe = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (next === items.length) {
        const wanted=demandedBooks(http);
        for (const [k,slot] of activeBooks) if (wanted.get(k)!==slot) {
          send(bookSubscription(slot.item),'2');activeBooks.delete(k);return;
        }
        if (items.length+activeBooks.size<41) for (const [k,slot] of wanted) {
          if (activeBooks.has(k) || slot.denied) continue;
          send(bookSubscription(slot.item),'1');activeBooks.set(k,slot);return;
        }
        return;
      }
      const item = items[next++], kr = item.market === 'KR';
      const isIndex = item.exchange === 'INDEX';
      send({tr_id:isIndex ? 'H0UPCNT0' : kr ? 'H0STCNT0':'HDFSCNT0',
          tr_key:isIndex ? indexKeys[item.symbol] : kr ? item.symbol:'D'+exchanges[item.exchange]+item.symbol},'1');
    },120);
    const watchdog = setInterval(() => { if (Date.now() - last > 120000) stop(); },15000);
    signal.addEventListener('abort', stop, {once:true});
    ws.on('open', () => report({state:'connected'}));
    ws.on('error', () => ws.terminate());
    ws.on('message', data => {
      if (signal.aborted) return;
      last = Date.now();
      const raw = data.toString();
      try {
        if (raw.startsWith('{')) {
          const msg = JSON.parse(raw);
          const trId=msg.header?.tr_id;
          let trKey=msg.header?.tr_key;
          if (trId === 'PINGPONG') {ws.pong(raw);return;}
          if (msg.body?.rt_cd==null) return;
          // A single subscription refusal must not tear down healthy sibling subscriptions.
          const denied=String(msg.body.rt_cd)!=='0';
          if (typeof trId!=='string' || !trId) {if (denied) stop();return;}
          if (typeof trKey!=='string' || !trKey) {
            if (!denied) return;
            const candidates=[...allowed].filter(id=>id.startsWith(trId+':'));
            if (candidates.length!==1) {
              if (candidates.length) report({state:'denied',trId});
              return;
            }
            trKey=candidates[0].slice(trId.length+1);
          }
          const id=trId+':'+trKey;
          if (!allowed.has(id)) return;
          if (denied) {
            allowed.delete(id);
            for (const [k,slot] of activeBooks) {
              if (bookIds[slot.item.market]!==trId || bookSubscription(slot.item).tr_key!==trKey) continue;
              slot.denied=true;delete slot.last;activeBooks.delete(k);
            }
          }
          report({state:denied?'denied':'subscribed',trId,key:trKey});
        } else {
          const arrived=new Date(last).toISOString();
          if (activeBooks.size) for (const {key:k,trKey,book} of parseBooks(raw,arrived)) {
            const slot=activeBooks.get(k);
            if (slot && bookSubscription(slot.item).tr_key===trKey && (!slot.last||book.asOf>=slot.last.asOf)) slot.last=book;
          }
          for (const q of parseTrades(raw,arrived,allowed)) onQuote(q);
        }
      } catch { stop(); }
    });
    ws.once('close', () => {
      clearInterval(subscribe); clearInterval(watchdog); signal.removeEventListener('abort',stop);
      for (const slot of activeBooks.values()) delete slot.last;
      if (signal.aborted) resolve(); else reject(new Error('KIS 시세 스트림 연결 종료'));
    });
  });
}
export async function streamTrades(http: KisHttp, requested: Instrument[], onQuote:(q:Quote)=>void,
  signal:AbortSignal, report:Report=()=>{}, createSocket:typeof openSocket=openSocket) {
  const supported = requested.filter(item => item.exchange === 'INDEX' ?
    item.market === 'KR' && Object.hasOwn(indexKeys,item.symbol) :
    item.market === 'KR' || Object.hasOwn(exchanges,item.exchange));
  const items = [...new Map(supported.map(item => [item.market+'|'+item.exchange+'|'+item.symbol,item])).values()];
  if (items.length > 41) throw new Error('KIS 실시간 동시 등록 한도 41개 초과');
  if (!items.length) return;
  let backoff = 1000;
  while (!signal.aborted) {
    const connected = Date.now();
    report({state:'connecting'});
    for (const slot of demandedBooks(http).values()) delete slot.denied;
    try { await connection(http,items,onQuote,signal,report,createSocket); }
    catch {
      if (!signal.aborted) report({state:'disconnected'});
      if (!signal.aborted) await delay(backoff,undefined,{signal}).catch(() => {});
      backoff = Date.now()-connected > 120000 ? 1000 : Math.min(30000,backoff*2);
    }
  }
}
