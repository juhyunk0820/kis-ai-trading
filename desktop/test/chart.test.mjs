import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const script=readFileSync(new URL("../../web/chart.js",import.meta.url),"utf8")+"\nstockChart;";
const chart=runInNewContext(script,{setTimeout,clearTimeout,Intl,Date,Error});
test("historical cursors navigate back and forward without losing the oldest reachable page", async()=>{
  const pager=chart.createPager(async(interval,before)=>({interval,bars:[],nextBefore:before===null?"a":before==="a"?"b":null}),()=>{});
  await pager.select("1m");await pager.older();await pager.older();
  assert.equal(pager.state().older,false);
  await pager.newer();await pager.older();assert.equal(pager.state().older,false);
  await pager.latest();assert.equal(pager.state().newer,false);assert.equal(pager.state().page.nextBefore,"a");
});
test("a response from the previously selected interval cannot overwrite the current one",async()=>{
  let finishSlow;
  const pager=chart.createPager((interval)=>interval==="1w"?new Promise(resolve=>{finishSlow=resolve;}):Promise.resolve({interval,nextBefore:null,bars:[]}),()=>{});
  const old=pager.select("1w");await pager.select("1h");finishSlow({interval:"1w",bars:[]});await old;
  assert.equal(pager.state().page.interval,"1h");
});
test("the plot uses actual high/low ranges, a connected close-only path, and a visible flat bar",()=>{
  const bars=[{open:11,close:11,high:16,low:8},{close:10},{close:12},{open:12,close:15,high:15,low:9}];
  const result=chart.plot(bars,500,200,1);
  assert.equal(result.high,16);assert.equal(result.low,8);
  assert.equal(result.hasCloses,true);assert.equal(result.hasCandles,true);
  assert.equal((result.svg.match(/<rect /g)||[]).length,2);
  assert.match(result.svg,/<path d="M[\d.]+ [\d.]+ L[\d.]+ [\d.]+ /);
  assert.doesNotMatch(chart.plot([{close:100},{close:100}],100,80,null).svg,/NaN|Infinity/);
});
test("the book resumes after a transient empty read and ignores inflight data after disposal",async()=>{
  let pending, pushTimer;const values=[],delays=[];
  const model=runInNewContext(script,{setTimeout:(fn,ms)=>{pushTimer=fn;delays.push(ms);return 1;},clearTimeout(){},Intl,Date,Error});
  const watcher=model.watchBook(()=>new Promise(resolve=>{pending=resolve;}),(b,e)=>values.push([b,e]),()=>true);
  watcher.active(true);pending({asks:[{price:10}],bids:[],asOf:"a",source:"stream",refreshAfterMs:1000});
  await new Promise(setImmediate);
  assert.equal(delays.at(-1),1000);pushTimer();pending({asks:[],bids:[],asOf:null,notice:"대기",refreshAfterMs:3000});
  await new Promise(setImmediate);
  assert.equal(values.at(-1)[0].asks[0].price,10);assert.ok(values.at(-1)[1]);assert.equal(delays.at(-1),3000);
  pushTimer();watcher.dispose();pending({asOf:"late",asks:[],bids:[]});await new Promise(setImmediate);assert.equal(values.length,2);
});
