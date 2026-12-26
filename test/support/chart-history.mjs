import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {chartPage} from '../../src/chart.ts';
import {db,initDb} from '../../src/db.ts';

assert.equal(process.env.APP_MODE,'paper');
assert.ok(process.env.TEST_EXTERNAL_DATABASE_URL);
assert.match(process.argv[2],/^test_chart_[0-9a-f]{32}$/);
assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,process.argv[2]);
globalThis.fetch=async()=>{throw Error('Chart history test requires an offline data feed');};
const firstMinute=9*60, lastMinute=15*60+30;
const two=n=>String(n).padStart(2,'0');
const records=Array.from({length:lastMinute-firstMinute+1},(_,i)=>{
  const m=firstMinute+i,price=120000+i*10;
  return {stck_bsop_date:'20261204',stck_cntg_hour:two(Math.floor(m/60))+two(m%60)+'00',
    stck_prpr:String(price+2),stck_oprc:String(price),stck_lwpr:String(price-3),stck_hgpr:String(price+5),cntg_vol:'7'};
});
const calls=[], gate=Promise.withResolvers();
const feed={mode:'paper',async request(path,id,params){
  assert.equal(id,'FHKST03010200');
  const end=params.FID_INPUT_HOUR_1;
  calls.push(end);
  if(end<'153000')await gate.promise;
  return {body:{output2:records.filter(r=>r.stck_cntg_hour<=end).slice(-30).reverse()},more:false};
}};
const page=(interval,before)=>chartPage('KR','000660',new URLSearchParams(before?{interval,before}:{interval}),feed);
try {
  await initDb();
  await db.query("INSERT INTO instruments(market,symbol,name,exchange) VALUES('KR','000660','SK하이닉스','KOSPI')");
  mock.timers.enable({apis:['Date'],now:new Date('2026-12-04T16:00:00+09:00')});
  const initial=await page('5m');
  assert.ok(initial.bars.length>0 && initial.bars.length<79);
  assert.ok(initial.refreshAfterMs);
  // The delayed historical source cannot block rendering, including on interval change.
  const partial=await page('15m');
  assert.ok(partial.bars.length>0);
  assert.deepEqual(calls,['153000','150000']);
  gate.resolve();
  let full=initial;
  for(let i=0;i<30 && full.refreshAfterMs;i++){await delay(10);full=await page('5m');}
  assert.equal(full.refreshAfterMs,undefined);
  assert.equal(full.bars.length,79);
  assert.equal(full.nextBefore,null);
  assert.deepEqual(full.bars[0],{at:'2026-12-04T00:00:00.000Z',open:120000,high:120045,low:119997,close:120042,volume:35});
  assert.equal(full.bars.at(-1).volume,7);
  assert.equal(calls.length,14);
  assert.equal(new Set(calls).size,14);
  const hourly=await page('1h');
  assert.equal(hourly.bars.length,7);assert.equal(hourly.bars.at(-1).volume,31*7);
  assert.equal(calls.length,14);
  const latest=await page('1m');
  const previous=await page('1m',latest.nextBefore);
  assert.equal(previous.bars.length,80);
  assert.ok(previous.bars.at(-1).at<latest.bars[0].at);
  assert.equal(calls.length,14);

  await db.query("INSERT INTO instruments(market,symbol,name,exchange) VALUES('KR','005930','삼성전자','KOSPI')");
  const stalled=Promise.withResolvers();
  let attempts=0;
  const lateFeed={mode:'paper',async request(){attempts++;return stalled.promise;}};
  const cold=()=>chartPage('KR','005930',new URLSearchParams({interval:'5m'}),lateFeed);
  try {
    const first=await cold();
    assert.equal(first.bars.length,0);assert.ok(first.refreshAfterMs);
  } finally {stalled.reject(Error('simulated KIS network error'));}
  await delay(0);
  const failed=await cold();
  assert.equal(failed.refreshAfterMs,undefined);assert.match(failed.notice,/재조회 대기/);
  assert.equal(attempts,1);

  // December 24 closes early in New York. Do not drop the entire most recent
  // KIS page because all of its minutes were recorded after that close.
  mock.timers.setTime(Date.parse('2026-12-26T09:00:00Z'));
  await db.query("INSERT INTO instruments(market,symbol,name,exchange) VALUES('US','AAPL','Apple','NASD')");
  const usRows=Array.from({length:120},(_,n)=>{
    const m=16*60+59-n, h=Math.floor(m/60), mm=two(m%60);
    return {xymd:'20261224',xhms:two(h)+mm+'00',kymd:'20261225',khms:two(h-10)+mm+'00',
      open:'99',high:'102',low:'98',last:'101',evol:'10'};
  });
  const cursors=[];
  const usFeed={mode:'paper',async request(path,id,params){
    assert.equal(id,'HHDFS76950200');
    cursors.push(params.KEYB);
    const output2=params.KEYB ? usRows.filter(b=>b.xymd+b.xhms<=params.KEYB) : usRows;
    return {body:{output1:{rsym:'DNASAAPL'},output2},more:false};
  }};
  async function usPage(before) {
    const params=new URLSearchParams({interval:'1m'});
    if(before)params.set('before',before);
    for(let i=0;i<30;i++) {
      const result=await chartPage('US','AAPL',params,usFeed);
      if(!result.refreshAfterMs)return result;
      await delay(10);
    }
    throw Error('US chart stalled');
  }
  const latestUs=await usPage();
  assert.equal(latestUs.bars.length,80);
  assert.equal(latestUs.bars.at(-1).at,'2026-12-24T21:59:00.000Z');
  assert.match(latestUs.notice,/정규장 외 포함/);
  assert.match(latestUs.notice,/지연 가능/);
  const olderUs=await usPage(latestUs.nextBefore);
  assert.equal(olderUs.bars.length,40);
  assert.ok(olderUs.bars.at(-1).at<latestUs.bars[0].at);
  assert.deepEqual(cursors,['','20261224153900']);
  const exhausted=await usPage(olderUs.nextBefore);
  assert.equal(exhausted.nextBefore,null);
  assert.equal(exhausted.bars.length,0);
} finally {gate.resolve();mock.timers.reset();await db.end();}
