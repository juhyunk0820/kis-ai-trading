import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { traceQuery, traceClaims } from "../src/comparison-trace.ts";
import { graphEndpoint } from "../src/graph-text.ts";
import { request } from "../src/connection.ts";

const id = "1b685aa8-20f2-4346-9009-9ff118951e7e";
const asOf = "2026-12-14T09:12:32.128Z", digest = "b".repeat(64);
const row = {day:"2026-12-11",marker:"plan-US-2026-12-11",ref:"S12"};
const market = {day:row.day,marker:row.marker,side:"sell"};
const detail = {cohort:{id,market:"US",digest:"a".repeat(64)},
  sessions:[{day:row.day,marker:row.marker,eligible:true}],performance:{asOf,digest}};
const reference = "decision:" + row.marker + ":" + row.ref;
const path = [reference,"cohort:" + id,"result:" + digest];
const ready = {status:"ready",market:"US",day:row.day,asOf,preview:false,model:null,proof:"verified",
  facts:[{id:"F1",path,knownAt:asOf},{id:"F2",path:[row.marker,reference],knownAt:asOf}],
  claims:[{id:"S1",group:"outcome",text:"고정판 성과",factIds:["F1"]},{id:"S2",group:"then",text:"당시 사유",factIds:["F2"]}]};

test("owner traces one stock or market hold at the displayed result cutoff without any paid option", async t => {
  const calls = [];
  t.mock.method(globalThis,"fetch",async (url,init) => {
    assert.equal(init.headers.Authorization,"Bearer owner");
    assert.equal(url,"https://example.invalid/api/ai/quality/graph");
    assert.equal(init.method,"POST");
    calls.push(JSON.parse(init.body));
    return Response.json(ready);
  });
  for (const item of [row,market]) await request("https://example.invalid",graphEndpoint,"owner",traceQuery(detail,item));
  assert.deepEqual(calls.map(c=>c.decision),[reference,"decision:" + row.marker + ":market-sell"]);
  for (const c of calls) {
    assert.equal(c.question,c.decision+" 판단 근거와 장기 성과, 체결 결과");
    assert.equal(c.market,"US"); assert.equal(c.day,row.day); assert.equal(c.asOf,asOf);
    assert.equal(c.comparisonId,id); assert.equal(c.comparisonDigest,digest);
    assert.equal(c.useModel,false); assert.equal(c.semantic,false);
    assert.match(c.requestId,/^[a-zA-Z0-9_-]{12,80}$/);
  }
});

test("mismatched or ineligible rows cannot be looked up by ticker alone", () => {
  for (const wrong of [{...row,ref:"S0"},{...row,ref:"S12 decision:other"},{...market,side:"buy "},
    {...row,marker:row.marker.replace("US","KR")},{...row,day:"2026-12-10"}]) assert.throws(()=>traceQuery(detail,wrong));
  assert.throws(()=>traceQuery({...detail,sessions:[]},row));
  assert.throws(()=>traceQuery({...detail,performance:{...detail.performance,digest:""}},row));
  assert.throws(()=>traceQuery({...detail,sessions:[{...detail.sessions[0],eligible:false}]},row));
});

test("proof must cite this decision, comparison and result. Never merge a later answer", () => {
  const job=traceQuery(detail,row);
  assert.deepEqual(traceClaims(job,ready).map(c=>c.text),["고정판 성과","당시 사유"]);
  for (const changed of [{day:"2026-12-12"},{market:"KR"},{model:"paid"},{preview:true},{asOf:"2026-12-14T09:12:32.129Z"},
    {claims:[ready.claims[1]]},{facts:[{...ready.facts[0],knownAt:"2026-12-14T09:13:00Z"}]},
    {facts:[ready.facts[0],{...ready.facts[1],path:[row.marker,reference+"3"]}]}])
    assert.throws(()=>traceClaims(job,{...ready,...changed}));
  for (const i of [0,1,2]) assert.throws(()=>traceClaims(job,{...ready,facts:[{...ready.facts[0],path:path.map((p,j)=>i===j?p+"c":p)},ready.facts[1]]}));
  assert.throws(()=>traceClaims(job,{status:"denied",reason:"열람 제한"}), /열람 제한/);
  const ui=readFileSync(new URL("../src/ComparisonCohorts.tsx",import.meta.url),"utf8");
  assert.match(ui,/판단 근거/);
  assert.doesNotMatch(ui,/\/api\/(?:orders|chat|report|ax)/);
});
