import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { HttpError, request } from "../src/connection.ts";
import { draftFor, navEndpoint, navPath, prepareReview } from "../src/nav-review.ts";

const page = {
  day:"2026-12-21", valuation:{at:"2026-12-21T14:59:00Z", navKrw:null, usdExposure:null, fx:null},
  revision:0, history:[], period:null, previous:null, next:null,
};
const entries = {
  navKrw:"1,200,000", feesKrw:"450", taxKrw:"200", outstandingKrw:"150",
  depositKrw:"0", withdrawalKrw:"0", timing:"none", usdExposure:false, fx:"",
};
const payload = {
  day:page.day, valuationAt:page.valuation.at, expectedRevision:0, confirmed:true,
  navKrw:1200000, feesKrw:450, taxKrw:200, outstandingKrw:150,
  depositKrw:0, withdrawalKrw:0, timing:"none", usdExposure:false, fx:null,
};
test("daily statement requires explicit confirmation, valid date, positive NAV and explicit zeros", () => {
  const previousAt="2026-12-20T14:59:59.123456Z";
  assert.equal(prepareReview({...page,valuation:{...page.valuation,previousAt}},entries,true).previousAt,previousAt);
  assert.equal(navPath(), "/api/evaluation/nav");
  assert.equal(navPath(page.day), "/api/evaluation/nav?day=2026-12-21");
  for(const date of ["2026-02-30", "2026-12-21&x=1", "0000-01-01", "26-12-21", ""]) assert.throws(() => navPath(date));
  assert.equal(draftFor(page).feesKrw, "");
  assert.equal(draftFor(page).usdExposure, null);
  assert.throws(() => prepareReview(page, entries, false), /명세/);
  assert.throws(() => prepareReview({...page, valuation:null}, entries, true));
  for (const patch of [{feesKrw:" "},{navKrw:"0"},{taxKrw:"-12"},{depositKrw:"1e3"},{navKrw:"1,22"},
      {outstandingKrw:"1200000"},{withdrawalKrw:"99,999,999,999,999,999"},{usdExposure:null},{usdExposure:true}])
    assert.throws(() => prepareReview(page, {...entries, ...patch}, true));
  assert.deepEqual(prepareReview(page, entries, true), payload);
});

test("deposits and withdrawals are separate, even for offsetting intraday flows", () => {
  const shifted = {...entries, depositKrw:"500", withdrawalKrw:"500"};
  assert.throws(() => prepareReview(page, shifted, true), /시점/);
  assert.throws(() => prepareReview(page, {...entries,timing:"end"}, true));
  assert.deepEqual(prepareReview(page, {...shifted,timing:"intraday"}, true), {...payload, depositKrw:500, withdrawalKrw:500, timing:"intraday"});
});

test("won and rate precision match the broker statement parser", async () => {
  const {parseReview} = await import("../../src/nav-review.ts");
  const raw = {...entries, feesKrw:"201.08", taxKrw:"0.09", usdExposure:true, fx:"1,437.123456"};
  const input = prepareReview(page,raw,true);
  const checked = parseReview(input,page.valuation);
  assert.deepEqual(checked,{navKrw:1200000,feesKrw:201.08,taxKrw:0.09,outstandingKrw:150,
    depositKrw:0,withdrawalKrw:0,timing:"none",usdExposure:true,fx:1437.123456});
  assert.throws(() => prepareReview(page,{...raw,feesKrw:"201.089"},true));
  assert.throws(() => prepareReview(page,{...raw,fx:"1,437.1234569"},true));
});

test("latest correction uses the server valuation, known currency flags and current revision", () => {
  const changed = {...page, revision:2, valuation:{...page.valuation,navKrw:1150000,usdExposure:true,fx:1367.5},
    history:[{...payload,revision:2,feesKrw:490},{...payload,revision:1}]};
  const draft = draftFor(changed);
  assert.equal(draft.feesKrw, "490");
  assert.equal(draft.navKrw, "1150000");
  assert.equal(draft.fx, "1367.5");
  assert.equal(draft.usdExposure, true);
  assert.deepEqual(prepareReview(changed, {...draft, navKrw:"999",usdExposure:false,fx:"99"}, true),
    {...payload, expectedRevision:2,feesKrw:490,navKrw:1150000,usdExposure:true,fx:1367.5});
});

test("late valuation retains its precise timestamp and does not borrow prior evidence", () => {
  const at = "2026-12-21T14:59:59.987654Z";
  const late = {...page, revision:3, valuation:{...page.valuation,at}};
  assert.equal(draftFor(late).taxKrw,"");
  assert.deepEqual(prepareReview(late,entries,true),{...payload,valuationAt:at,expectedRevision:3});
});

test("paper owner uses the private endpoint, reports a conflict and fetches the revision before a retry", async t => {
  const ui = readFileSync(new URL("../src/EvaluationView.tsx", import.meta.url), "utf8");
  assert.match(ui, /mode === "paper" && tab === "nav" \? <NavReview/);
  const form = readFileSync(new URL("../src/NavReview.tsx", import.meta.url), "utf8");
  assert.match(form, /status === 409/);
  assert.doesNotMatch(form, /api\/(?:orders|cashflow|ax|strategy)/);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer owner");
    assert.equal(init.method, "POST");
    assert.equal(url, "https://example.invalid/api/evaluation/nav");
    assert.deepEqual(JSON.parse(init.body),payload);
    return new Response(JSON.stringify({error:"판본 변경"}),{status:409});
  });
  await assert.rejects(request("https://example.invalid",navEndpoint,"owner",prepareReview(page,entries,true)),
    err => err instanceof HttpError && err.status === 409 && err.message === "판본 변경");
});
