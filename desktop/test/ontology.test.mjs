import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {evaluationRef,label,ontologyPath,shares,when} from "../src/ontology-text.ts";

test("성과 회차와 기준 시점으로 고정한 판단만 조회",()=>{
  const ref=evaluationRef("US/2026-12-28/S12");
  assert.equal(ref,"decision:plan-US-2026-12-28:S12");
  assert.equal(evaluationRef("KR/2026-12-28/market-buy"),"decision:plan-KR-2026-12-28:market-buy");
  assert.equal(evaluationRef("US/2026-12-28/S0"),"");
  assert.equal(evaluationRef("US/2026-12-28/S1&ref=other"),"");
  assert.equal(ontologyPath("decision",{ref,outcomeAsOf:"2026-12-29T03:00:00Z"}),
    "/api/semantic/decision?ref=decision%3Aplan-US-2026-12-28%3AS12&outcomeAsOf=2026-12-29T03%3A00%3A00Z");
});
test("0주와 미확인 및 명시 보류와 미선정 구분",()=>{
  assert.equal(shares(0),"0주");
  assert.equal(shares(null),"미확인");
  assert.notEqual(label("hold"),label("unselected"));
  assert.equal(label("constructor"),"미확인");
  assert.equal(when("2026-12-28T16:01:02Z"),"2026-12-29 01:01:02 KST");
});
test("오너 전용 조회와 이전 응답 격리",()=>{
  const read=file=>readFileSync(new URL("../src/"+file+".tsx",import.meta.url),"utf8");
  assert.match(read("App"),/canManageStrategy === true && data.mode !== "live" && <DecisionTrace/);
  assert.match(read("MarketView"),/canManageStrategy===true&&data.mode!=="live"&&<DecisionTrace/);
  assert.match(read("EvaluationView"),/asOf=\{data.asOf\}/);
  const ui=read("DecisionTrace");
  assert.match(ui,/loaded\?\.key!==key/);
  assert.match(ui,/active=false/);
  assert.match(ui,/e.status===401/);
  assert.match(ui,/e.status===403/);
  assert.doesNotMatch(ui,/POST|DELETE|PATCH|PUT/);
});
