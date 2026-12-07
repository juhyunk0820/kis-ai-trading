import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const script=readFileSync(new URL("../../web/chart.js",import.meta.url),"utf8")+"\nstockChart;";
const chart=runInNewContext(script,{setTimeout,clearTimeout,Intl,Date,Error,Math});
const day=i=>new Date(Date.UTC(2026,0,1)+i*86400000).toISOString();
const bar=(i,close=100+i)=>({at:day(i),open:close-1,high:close+2,low:close-3,close,volume:1000+i});

test("older pages are prepended without moving the bars already on screen", async()=>{
  const pages={null:[...Array(80)].map((_,k)=>bar(100+k)),[day(100)]:[...Array(80)].map((_,k)=>bar(20+k))};
  const series=chart.createSeries(async(interval,before)=>({interval,bars:pages[String(before)]??[],nextBefore:before===null?day(100):null}),()=>{});
  await series.select("1d");
  const view={spacing:10,offset:-5}, width=600;
  const before=series.state().bars, xBefore=chart.barX(view,before.length,width,before.length-10);
  await series.loadOlder();
  const after=series.state().bars;
  assert.equal(after.length,160);assert.equal(series.state().hasOlder,false);
  assert.equal(after[after.length-10].at,before[before.length-10].at);
  assert.equal(chart.barX(view,after.length,width,after.length-10),xBefore);
  assert.ok(after.every((b,i)=>!i||after[i-1].at<b.at));
  series.dispose();
});

test("a refresh replaces the newest bars it covers and keeps loaded history", async()=>{
  let latest=[...Array(5)].map((_,k)=>bar(10+k));
  const series=chart.createSeries(async(interval,before)=>before?{interval,bars:[...Array(5)].map((_,k)=>bar(k+3)),nextBefore:null}:{interval,bars:latest,nextBefore:day(10)},()=>{});
  await series.select("1d");await series.loadOlder();
  latest=[bar(13,500),bar(14,501),bar(15,502)];
  await series.refresh();
  const bars=series.state().bars;
  assert.deepEqual(bars.map(b=>b.close).slice(-4),[112,500,501,502]);
  assert.equal(bars[0].at,day(3));
  series.dispose();
});

test("switching intervals ignores a late answer for the previous interval", async()=>{
  let slow;
  const series=chart.createSeries((interval)=>interval==="1w"?new Promise(r=>{slow=r;}):Promise.resolve({interval,bars:[bar(1)],nextBefore:null}),()=>{});
  const first=series.select("1w");await series.select("1h");
  slow({interval:"1w",bars:[bar(1),bar(2)],nextBefore:null});await first;
  assert.equal(series.state().interval,"1h");assert.equal(series.state().bars.length,1);
  series.dispose();
});

test("panning and zooming move continuously and zoom keeps the bar under the cursor", ()=>{
  const n=500,width=800;
  let view=chart.initialView(n,width,"1d");
  const a=chart.panView(view,n,width,37), b=chart.panView(a,n,width,0.4);
  assert.ok(b.offset<a.offset && a.offset<view.offset);
  assert.ok(Math.abs((view.offset-b.offset)*view.spacing-37.4)<1e-9);
  const anchor=300, under=(v)=>n-1-((width-anchor)/v.spacing-v.offset-0.5);
  const zoomed=chart.zoomView(view,n,width,1.7,anchor);
  assert.ok(Math.abs(under(zoomed)-under(view))<1e-9);
  assert.equal(chart.indexAtX(view,n,width,chart.barX(view,n,width,420)),420);
  const far=chart.panView(view,n,width,1e7);
  assert.equal(far.offset,-(n-3));
  const future=chart.panView(view,n,width,-1e7);
  assert.ok(future.offset<=width/view.spacing*0.5+1e-9);
  const tight=chart.zoomView(view,n,width,1e6);assert.equal(tight.spacing,chart.spacingLimits.max);
});

test("visible range, price range, ticks and date ticks", ()=>{
  const bars=[...Array(300)].map((_,i)=>bar(i));
  const view={spacing:10,offset:0}, width=400;
  const vis=chart.visibleRange(view,bars.length,width);
  assert.equal(vis.to,299);assert.ok(vis.from>=258&&vis.from<=260);
  const r=chart.priceRange(bars,vis.from,vis.to);
  assert.ok(r.top>bars[299].high && r.bottom<bars[vis.from].low && r.volume===bars[299].volume);
  const ticks=chart.priceTicks(r.top,r.bottom,200);
  assert.ok(ticks.length>=2 && ticks.every(t=>t>=r.bottom&&t<=r.top));
  const dates=chart.timeTicks(view,bars.length,width);
  assert.ok(dates.includes(299));
  for(let i=1;i<dates.length;i++)assert.ok((dates[i]-dates[i-1])*view.spacing>=96);
  const moved=chart.timeTicks({spacing:10,offset:-3},bars.length,width);
  assert.ok(moved.every(i=>(299-i)%10===0));
});

test("glide decays to the full inertial distance and easing settles exactly", async()=>{
  let total=0;
  const ctx=runInNewContext(script,{setTimeout,clearTimeout,Intl,Date,Error,Math});
  await new Promise(done=>ctx.glide(1,dx=>{total+=dx;},done,100));
  assert.ok(Math.abs(total-100)<1e-6);
  let v={top:10,bottom:0,volume:5};
  for(let i=0;i<80;i++)v=chart.ease(v,{top:20,bottom:5,volume:0});
  assert.deepEqual({...v},{top:20,bottom:5,volume:0});
});
