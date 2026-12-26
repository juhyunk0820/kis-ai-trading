import assert from 'node:assert/strict';
import {db,initDb} from '../../src/db.ts';
import {MarketFeed} from '../../src/feed.ts';
import {marketTape} from '../../src/market-tape.ts';
import {focusQuote} from '../../src/quote-plan.ts';

const start=Date.parse('2026-12-28T14:30:00Z');
let clock=start,send,stopped=false,updates=0;
const original=Date.now, requests=[];
const stamp=()=>new Date(clock).toISOString();
const tick=()=>send({symbol:'AAPL',market:'US',currency:'USD',kind:'trade',price:123.45,sourceTime:stamp(),receivedAt:stamp()});
const broker={
  http:{mode:'paper'},
  stream(items,onQuote,signal,status){
    assert.ok(items.some(i=>i.symbol==='AAPL'));
    send=onQuote;
    status({state:'connected'});
    status({state:'subscribed',trId:'HDFSCNT0',key:'DNASAAPL'});
    return new Promise(resolve=>signal.addEventListener('abort',()=>{stopped=true;resolve()}));
  },
  async quote(market,symbol){
    requests.push(symbol);
    if(symbol==='AAPL'&&clock>start)tick();
    return {market,symbol,currency:'USD',price:110,sourceTime:null,receivedAt:stamp(),kind:'snapshot'};
  },
  async index(symbol){
    requests.push(symbol);
    return {symbol,value:72,changePercent:2,tradingDate:'20261228',receivedAt:stamp()};
  }
};
const feed=new MarketFeed(broker,()=>updates++);
const pane=async()=> (await marketTape(db,[],new Date(clock))).items.find(i=>i.symbol==='AAPL');
const status=async()=> (await db.query("SELECT value FROM worker_state WHERE key='quote-feed'")).rows[0].value;
try{
  assert.match(process.argv[2],/^test_feed_[0-9a-f]{32}$/);
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,process.argv[2]);
  await initDb();
  Date.now=()=>clock;
  focusQuote({market:'US',symbol:'AAPL',exchange:'NASD',name:'Apple'},clock);
  await feed.collect(new Date(clock));
  assert.equal((await status()).receiving,0);
  assert.equal((await pane()).live,false);
  assert.equal((await pane()).price,110);
  clock+=1000;
  tick();
  await feed.flush();
  clock+=10_000;
  await feed.collect(new Date(clock));
  assert.equal((await status()).receiving,1);
  assert.equal((await pane()).live,true);
  assert.equal((await pane()).price,123.45);
  clock+=20_000;
  await feed.collect(new Date(clock));
  await feed.flush();
  assert.equal(requests.filter(s=>s==='AAPL').length,2);
  assert.equal((await pane()).price,123.45);
  assert.equal((await pane()).live,true);
  assert.equal((await db.query("SELECT count(*)::int n FROM quotes WHERE symbol='AAPL' AND price=110")).rows[0].n,1);
  clock=start+7*3600_000;
  await feed.collect(new Date(clock));
  assert.ok(stopped);
  assert.equal((await status()).phase,'closed');
  assert.equal((await pane()).live,false);
  assert.ok(updates>0);
}finally{
  Date.now=original;
  await feed.stop();
  await db.end();
}
