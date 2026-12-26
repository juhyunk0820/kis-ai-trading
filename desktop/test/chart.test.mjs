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
test("rapid interval changes share in-flight reads and returning to a cached interval renders immediately",async()=>{
  const calls=[],resolvers=new Map(),updates=[];
  const pager=chart.createPager((unit,cursor)=>{
    calls.push([unit,cursor]);
    return new Promise(resolve=>resolvers.set(unit,resolve));
  },s=>updates.push(s));
  const first=pager.select("5m"), daily=pager.select("1d"), again=pager.select("5m");
  assert.equal(calls.length,2);
  const bars=[{at:"a",close:10}];
  resolvers.get("5m")({interval:"5m",bars,nextBefore:null});
  await Promise.all([first,again]);
  resolvers.get("1d")({interval:"1d",bars:[],nextBefore:null});
  await daily;
  const start=updates.length;
  await pager.select("1d");await pager.select("5m");
  assert.equal(calls.length,2);
  assert.ok(updates.slice(start).every(s=>s.page && !s.loading));
  assert.equal(pager.state().page.bars,bars);
  pager.dispose();
});
test("background backfill keeps the current bars visible and pauses when hidden",async()=>{
  let timer=null,reads=0,finish;
  const c=runInNewContext(script,{Intl,Date,Error,setTimeout:fn=>{timer=fn;return 1;},clearTimeout:()=>{timer=null;}});
  const pager=c.createPager(async interval=>{
    if(++reads===1)return {interval,bars:[{close:12}],refreshAfterMs:2000};
    return new Promise(resolve=>{finish=()=>resolve({interval,bars:[{close:11},{close:12}]});});
  },()=>{});
  await pager.select("5m");
  assert.ok(timer);
  pager.active(false);assert.equal(timer,null);
  pager.active(true);const refreshing=timer();
  assert.equal(pager.state().page.bars.length,1);assert.equal(pager.state().loading,false);
  finish();await refreshing;
  assert.equal(pager.state().page.bars.length,2);assert.equal(timer,null);pager.dispose();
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
  assert.equal(model.bookLabel(values.at(-1)[0]),"이전 호가");
  pushTimer();watcher.dispose();pending({asOf:"late",asks:[],bids:[]});await new Promise(setImmediate);assert.equal(values.length,2);
});
test("web and desktop drop a stale stream book during a prolonged outage and resume on the next snapshot",async()=>{
  let now=0,answer={asks:[{price:10}],bids:[],asOf:"first",source:"stream",refreshAfterMs:1000};
  const model=runInNewContext(script,{setTimeout(){return 1;},clearTimeout(){},Intl,Date:{now:()=>now},Error});
  let shown;
  const watcher=model.watchBook(async()=>{if(!answer)throw Error("offline");return answer;},book=>{shown=book;},()=>true);
  watcher.active(true);await new Promise(setImmediate);
  assert.match(model.bookLabel(shown),/구독/);
  answer=null;now=5000;await watcher.refresh();assert.equal(shown.source,"cached");
  now=30000;await watcher.refresh();assert.equal(shown,null);
  answer={asks:[],bids:[{price:9}],asOf:"second",source:"snapshot",refreshAfterMs:3000};
  await watcher.refresh();assert.match(model.bookLabel(shown),/조회/);
  watcher.dispose();
});

test("chart motion overrides the price range and reveals bars from the left", () => {
  const bars = [100, 104, 102, 108].map((close, i) => ({ at: "2026-12-0" + (i + 1) + "T00:00:00Z", open: null, high: null, low: null, close, volume: null }));
  const full = chart.plot(bars, 300, 120, null, "1d");
  assert.ok(full.top > 108 && full.bottom < 100);
  assert.doesNotMatch(full.svg, /chartReveal/);
  const half = chart.plot(bars, 300, 120, null, "1d", undefined, { top: 200, bottom: 0, reveal: 0.5 });
  const clipWidth = Number(/<clipPath id="chartReveal"><rect width="([\d.]+)"/.exec(half.svg)[1]);
  const span = [full.points[0].x - full.step / 2, full.points.at(-1).x + full.step / 2];
  assert.ok(Math.abs(clipWidth - (span[0] + (span[1] - span[0]) / 2)) < 0.01, "half of the occupied span is shown");
  assert.equal(half.points[0].y, 60, "close 100 sits mid-height on a 0..200 range");
  assert.deepEqual(half.guides.map((g) => g.label), full.guides.map((g) => g.label), "labels stay on the final scale");
});

test("chart animation ends on the exact final chart and stops when reduced motion is set", async () => {
  const bars = [{ at: "2026-12-01T00:00:00Z", open: null, high: null, low: null, close: 10, volume: null }];
  const next = chart.plot(bars, 100, 50, null, "1d");
  const frames = [];
  let reduced = false;
  const moving = runInNewContext(script, { setTimeout, clearTimeout, Intl, Date, Error,
    requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), 5), matchMedia: () => ({ matches: reduced }) });
  {
    await new Promise((done) => moving.animate({ top: 50, bottom: 0 }, next, "enter", (m) => { frames.push(m); if (!m) done(); }, 40));
    assert.ok(frames.length > 2);
    assert.equal(frames.at(-1), null);
    assert.ok(frames[0].reveal < 0.5 && frames[0].top > next.top);
    const calls = [];
    moving.animate(null, next, "update", (m) => calls.push(m));
    assert.deepEqual(calls, [null], "an update without a previous chart draws at once");
    reduced = true;
    const still = [];
    moving.animate({ top: 50, bottom: 0 }, next, "enter", (m) => still.push(m));
    assert.deepEqual(still, [null]);
  }
});
