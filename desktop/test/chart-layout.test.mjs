import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
const chart=runInNewContext(readFileSync(new URL("../../web/chart.js",import.meta.url),"utf8")+"\nstockChart;",{Intl});

const bar = {open:100,close:110,high:112,low:98,volume:12};
test("a sparse five-minute chart stays compact and ignores cursor movement in missing history",()=>{
  const bars=Array.from({length:6},()=>bar);
  const result=chart.plot(bars,1460,230,null,"5m");
  const left=result.points[0].x, right=result.points[5].x;
  assert.ok(right-left<=85 && right>1400);
  assert.equal(result.indexAt(left-result.step),null);
  assert.equal(result.indexAt(right+result.step),null);
  for(const [index,point] of result.points.entries()){
    assert.equal(result.indexAt(point.x),index);
    assert.equal(result.indexAt(point.x+result.step*.35),index);
  }
  assert.equal(result.ticks.length,1);
  assert.equal(result.ticks[0],5);
});

test("the native sparse plot paints an opaque layer across the entire image",()=>{
  const {svg}=chart.plot([bar],1460,230,null,"15m","#172638");
  assert.match(svg,/^<svg[^>]+><rect width="1460" height="230" fill="#172638"\/><path/);
  const browser=chart.plot([bar],1460,230,null,"15m");
  assert.match(browser.svg,/^<svg[^>]+><path/);
});

test("daily charts fit the entire page on narrow screens and keep keyboard selection aligned with pointer hit testing",()=>{
  const bars=Array.from({length:80},(_,i)=>({...bar,open:bar.open+i,close:bar.close+i,high:bar.high+i,low:bar.low+i}));
  const plot=chart.plot(bars,253,174,null,"1d");
  assert.ok(plot.step>=2 && plot.points[0].x>0 && plot.points[79].x<253);
  for(const i of [0,1,39,79])assert.equal(plot.indexAt(plot.points[i].x),i);
  const ticks=plot.ticks;
  assert.equal(ticks[0],0);assert.equal(ticks.at(-1),79);
  for(let i=1;i<ticks.length;i++)assert.ok(plot.points[ticks[i]].x-plot.points[ticks[i-1]].x>100);
  assert.equal(chart.plot([bar],300,174,null,"1y").indexAt(0),null);
  assert.match(chart.timeLabel("2026-12-04T05:35:00Z","5m","KR",true),/14:35/);
  assert.match(chart.timeLabel("2026-12-04T15:35:00Z","5m","US",true),/10:35/);
});

test("date labels never overlap at the chart edges and the newest label is kept",()=>{
  const points=[0,100,205,300,395].map(x=>({x}));
  const placed=chart.placeTicks([0,1,2,3,4],points,400,()=>80);
  assert.equal(placed.at(-1).index,4);assert.equal(placed.at(-1).align,"end");
  for(let i=1;i<placed.length;i++)assert.ok(placed[i].left>=placed[i-1].left+placed[i-1].width+8);
  assert.equal(placed.map(t=>t.index).join(","),"1,2,4");
  assert.equal(chart.placeTicks([0,1],[{x:5},{x:200}],400,()=>80)[0].align,"start");
  assert.equal(chart.placeTicks([0],[{x:50}],30,()=>80)[0].width,30);
});
