import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cohortPath,cohortTitle,freezeRequest,splitLabel } from "../src/comparison-cohorts.ts";
import { HttpError,request } from "../src/connection.ts";

const id = "cf38318b-78ec-4f52-8b4d-b15239e21791";
const range = {market:"US", from:"2026-12-01", to:"2026-12-21"};

test("comparison is limited to the owner's paper and fixture evaluation pages", () => {
  const read = name => readFileSync(new URL("../src/" + name + ".tsx",import.meta.url),"utf8");
  assert.match(read("App"),/data\.canManageStrategy === true && page === "AI 판단 평가" && \(\s*<EvaluationView/);
  const view = read("EvaluationView");
  assert.match(view,/const canCompare = mode === "paper" \|\| mode === "fixture"/);
  assert.match(view,/canCompare && tab === "cohorts" \? <ComparisonCohorts/);
  assert.match(view,/장기 비교/);
  assert.doesNotMatch(read("ComparisonCohorts"), /\/api\/(?:orders|strategy|chat|ax|ai|cashflow)/);
});

test("manual cohorts accept only a valid market and ordered local calendar days", () => {
  assert.deepEqual(freezeRequest("US"," 2026-12-01 ",range.to),range);
  assert.equal(freezeRequest("KR","2028-02-29","2028-02-29").market,"KR");
  for (const args of [["HK",range.from,range.to],["US","2026-02-29",range.to],
    ["US","2026-12-1",range.to],["KR",range.to,range.from],["KR","",range.to]])
    assert.throws(() => freezeRequest(...args));
  assert.throws(() => cohortPath(id + "&id=other"));
});

test("the session split comes from its frozen record and is separate from eligibility", () => {
  assert.deepEqual(["review","holdout","pending"].map(splitLabel),["검토","검증","보류"]);
  assert.equal(splitLabel("unexpected"),"미확인");
  assert.match(cohortTitle({...range,kind:"auto"}),/미국.*자동.*20거래일/);
  assert.match(cohortTitle({...range,kind:"manual",market:"KR"}),/국내.*수동.*2026-12-01.*2026-12-21/);
});

test("list and detail are owner reads. Explicit freeze posts only the requested dates and market", async t => {
  const calls = [];
  t.mock.method(globalThis,"fetch",async (url,init) => {
    assert.equal(init.headers.Authorization,"Bearer owner");
    calls.push([init.method,new URL(url).pathname + new URL(url).search,init.body && JSON.parse(init.body)]);
    if (init.method === "POST")
      return new Response(JSON.stringify({error:"거래 종료를 확인하세요."}),{status:409});
    return new Response("{}");
  });
  const base = "https://example.invalid";
  await request(base,cohortPath(),"owner");
  await request(base,cohortPath(id),"owner");
  await assert.rejects(request(base,cohortPath(),"owner",freezeRequest(range.market,range.from,range.to)),
    e => e instanceof HttpError && e.status === 409 && e.message === "거래 종료를 확인하세요.");
  assert.deepEqual(calls,[["GET","/api/evaluation/cohorts",undefined],
    ["GET","/api/evaluation/cohorts?id="+id,undefined],["POST","/api/evaluation/cohorts",range]]);
});
