import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type WebSocket from 'ws';
import {KisHttp} from '../src/kis/http.ts';
import {parseTrades, streamTrades, type StreamStatus} from '../src/kis/stream.ts';
import {parseBooks, requestStreamBook, demandedBooks} from '../src/kis/book-stream.ts';
import type {Instrument, Quote} from '../src/kis/types.ts';

const us:Instrument={market:'US',symbol:'AAPL',name:'애플',exchange:'NASD'};
const kospi:Instrument={market:'KR',symbol:'KOSPI',name:'코스피',exchange:'INDEX'};
const kosdaq:Instrument={...kospi,symbol:'KOSDAQ',name:'코스닥'};
const at='2026-12-28T00:05:00.950Z';

function frame(tr:string,size:number,values:Record<number,string>) {
  const fields=Object.assign(new Array<string>(size).fill(''), values);
  return '0|'+tr+'|001|'+fields.join('^');
}
const usQuote=(fields:Record<number,string>={})=>frame('HDFSCNT0',26,
  {0:'DNASAAPL',1:'AAPL',6:'20261228',7:'090500',11:'201.5',...fields});
const usBook=(fields:Record<number,string>={})=>frame('HDFSASP0',71,
  {0:'DNASAAPL',1:'AAPL',5:'20261228',6:'090500',11:'201.1',12:'202',13:'12',14:'1',...fields});
const krIndex=(fields:Record<number,string>={})=>frame('H0UPCNT0',30,
  {0:'0001',1:'090500',2:'3100',3:'5',9:'1.5',...fields});

test('KIS 지수 동일 틱 등락률과 영업 시각 및 국내·미국 원천 시각 검증',()=>{
  const [index]=parseTrades(krIndex(),at);
  assert.equal(index.sourceTime,'2026-12-28T00:05:00.000Z');
  assert.equal(index.changePercent,-1.5);
  assert.equal(parseTrades(krIndex({0:'1001',3:'2',9:'+0.8'}),at)[0].changePercent,0.8);
  assert.equal(parseTrades(krIndex({3:'2',9:'-0.8'}),at)[0].changePercent,null);
  assert.equal(parseTrades(krIndex({9:''}),at)[0].changePercent,null);
  assert.equal(parseTrades(krIndex({1:'250001'}),at).length,0);
  assert.equal(parseTrades(krIndex({1:'090501'}),at).length,0);
  assert.equal(parseTrades(krIndex({1:'090000'}),at).length,0);
  assert.equal(parseTrades(usQuote({6:'20260230'}),'2026-03-02T00:05:00.000Z').length,0);
  assert.equal(parseTrades(usQuote({1:'MSFT'}),at).length,0);
  assert.equal(parseBooks(usBook({1:'MSFT'}),at).length,0);
  assert.equal(parseBooks(usBook({6:'090450'}),at).length,0);
  assert.equal(parseBooks(usBook({6:'090501'}),at).length,0);
});

class FakeSocket extends EventEmitter {
  readyState=1;
  inputs:string[]=[];
  send(raw:string){
    const {header,body}=JSON.parse(raw);
    this.inputs.push([header.tr_type,body.input.tr_id,body.input.tr_key].join(':'));
  }
  terminate(){this.readyState=3;this.emit('close');}
  reply(trId:string,trKey:string,code='0'){
    this.emit('message',JSON.stringify({header:{tr_id:trId,tr_key:trKey},body:{rt_cd:code}}));
  }
}
function broker(){
  const h=new KisHttp('paper',{appKey:'x',appSecret:'x',account:'12345678',product:'01'});
  h.approval=async()=>'fixture';
  return h;
}
test('모의 WebSocket 등록, 호가·지수별 거절 격리, 수신 종목 검증, 재연결 재구독',
  {timeout:8000},async t=>{
  t.mock.timers.enable({apis:['Date','setInterval'],now:new Date(at)});
  const h=broker(), stop=new AbortController(), events:StreamStatus[]=[], quotes:Quote[]=[];
  const wires:FakeSocket[]=[];
  const retries=Promise.withResolvers<void>();
  const books=requestStreamBook(h,us);
  assert.equal(books,null);
  const run=streamTrades(h,[us,kospi,kosdaq,us],q=>quotes.push(q),stop.signal,e=>events.push(e),url=>{
    assert.match(url,/:31000\//);
    const socket=new FakeSocket();
    wires.push(socket);
    if(wires.length===2)retries.resolve();
    return socket as unknown as WebSocket;
  });
  try {
    await Promise.resolve();
    const a=wires[0];
    a.emit('open');
    t.mock.timers.tick(600);
    assert.deepEqual(a.inputs,['1:HDFSCNT0:DNASAAPL','1:H0UPCNT0:0001','1:H0UPCNT0:1001','1:HDFSASP0:DNASAAPL']);
    a.reply('HDFSCNT0','DNASAAPL');
    a.reply('H0UPCNT0','0001','1');
    a.reply('HDFSASP0','','1');
    assert.equal(events.filter(e=>e.state==='denied').length,2);
    assert.equal(demandedBooks(h).get('US:AAPL')?.denied,true);
    assert.equal(a.readyState,1);
    assert.equal(quotes.length,0);
    a.emit('message',krIndex());
    a.emit('message',krIndex({0:'1001'}));
    a.emit('message',usQuote({0:'DNYSAAPL'}));
    a.emit('message',usQuote());
    a.emit('message',usBook());
    assert.deepEqual(quotes.map(q=>q.symbol),['KOSDAQ','AAPL']);
    assert.equal(requestStreamBook(h,us),null);
    a.terminate();
    await retries.promise;
    const b=wires[1];
    b.emit('open');
    t.mock.timers.tick(600);
    assert.deepEqual(b.inputs,a.inputs);
    assert.ok(events.some(e=>e.state==='disconnected'));
    b.emit('message',usBook({0:'DNYSAAPL'}));
    assert.equal(requestStreamBook(h,us),null);
    b.emit('message',usBook());
    const first=requestStreamBook(h,us);
    assert.equal(first?.asOf,'2026-12-28T00:05:00.000Z');
    assert.equal(first?.asks[0].price,202);
    b.emit('message',usBook({6:'090459',12:'199'}));
    assert.equal(requestStreamBook(h,us),first);
    assert.equal(requestStreamBook(h,us,Date.parse(at)+10_000),null);
    t.mock.timers.tick(31_000);
    assert.equal(b.inputs.at(-1),'2:HDFSASP0:DNASAAPL');
  } finally {
    stop.abort();
    await run;
  }
});

test('미국 지수는 WebSocket으로 보내지 않고 41건을 넘으면 연결 전에 차단',async()=>{
  const h=broker(), stop=new AbortController();
  let keyRequests=0;
  h.approval=async()=>{keyRequests++;throw Error('unexpected approval');};
  const never=()=>{throw Error('unexpected socket');};
  await streamTrades(h,[{...us,exchange:'INDEX',symbol:'NASDAQ'}],never,stop.signal,never,never);
  const many=Array.from({length:42},(_,i)=>({...us,symbol:'S'+i}));
  await assert.rejects(streamTrades(h,many,never,stop.signal,never,never),/41/);
  assert.equal(keyRequests,0);
});
