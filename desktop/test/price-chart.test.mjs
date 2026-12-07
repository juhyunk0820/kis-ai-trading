import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {chartFrameUrl, parseFrameMessage} from "../src/chart-frame-text.ts";

const chart=runInNewContext(readFileSync(new URL("../../web/price-chart.js",import.meta.url),"utf8")+"\npriceChart;",{Intl,Date,Math,Number,Map,Object,Array,String,JSON});
const bar=(at,close,extra={})=>({at,open:close,high:close+1,low:close-1,close,volume:10,...extra});

test("daily bars use the trading date and intraday bars the exchange wall clock", ()=>{
  assert.equal(chart.timeOf("2026-12-07T00:00:00.000Z","1d","KR"),"2026-12-07");
  // 09:00 KST is 00:00 UTC; the chart shows the Seoul clock.
  assert.equal(chart.timeOf("2026-12-07T00:00:00.000Z","1m","KR"),Date.UTC(2026,11,7,9,0)/1000);
  // 09:30 New York in December (EST, UTC-5) is 14:30 UTC.
  assert.equal(chart.timeOf("2026-12-07T14:30:00.000Z","5m","US"),Date.UTC(2026,11,7,9,30)/1000);
  assert.equal(chart.timeOf("2026-07-07T13:30:00.000Z","5m","US"),Date.UTC(2026,6,7,9,30)/1000);
});

test("older pages merge in time order and a refreshed bar replaces the old one", ()=>{
  const merged=chart.merge([bar("2026-01-03",3),bar("2026-01-04",4)],[bar("2026-01-01",1),bar("2026-01-02",2),bar("2026-01-04",40)]);
  assert.deepEqual([...merged.map(b=>b.at)],["2026-01-01","2026-01-02","2026-01-03","2026-01-04"]);
  assert.equal(merged[3].close,40);
});

test("moving averages start once the window is full", ()=>{
  const a=chart.average([1,2,3,4].map((c,i)=>bar("d"+i,c)),3);
  assert.deepEqual([...a],[null,null,2,3]);
});

test("the price window covers highs and lows of complete bars and closes of the rest, with a margin", ()=>{
  const bars=[bar("a",100),{at:"b",open:null,high:null,low:null,close:120,volume:null},bar("c",90)];
  const w=chart.window(bars,0,2);
  assert.ok(w.from<89 && w.from>80);
  assert.ok(w.to>120 && w.to<130);
  assert.equal(chart.window([],0,5),null);
});

test("the Windows app opens the frame next to the API and accepts only known messages", ()=>{
  assert.equal(chartFrameUrl("http://127.0.0.1:18776/"),"http://127.0.0.1:18776/chart-frame.html");
  assert.deepEqual(parseFrameMessage('{"type":"ready"}'),{type:"ready"});
  assert.equal(parseFrameMessage("{bad"),null);
  assert.equal(parseFrameMessage('{"type":"navigate","url":"x"}'),null);
  const m=parseFrameMessage('{"type":"status","loading":true,"error":"x","count":3}');
  assert.equal(m.type,"status");assert.equal(m.status.loading,true);assert.equal(m.status.count,3);
});
