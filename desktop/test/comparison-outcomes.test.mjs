import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { cohortResults, kindLabel } from "../src/comparison-cohorts.ts";

const missing = {horizon:20,day:null,stockPct:null,benchmarkPct:null,relativePct:null,reason:"거래일 대기"};
const complete = {horizon:5,day:"2026-12-11",stockPct:-5,benchmarkPct:2,relativePct:-7,reason:null};
const first = {day:"2026-12-07",marker:"plan-US-2026-12-07",ref:"S1",symbol:"ABC",kind:"sell",benchmark:"SP500",levels:[missing, complete]};
const held = {...first,ref:"S2",kind:"hold",symbol:"XYZ",levels:[{...complete,stockPct:0,benchmarkPct:null,relativePct:null,reason:"지수 누락"}]};
const performance = {
  asOf:"2026-12-15T12:34:56Z",digest:"abc",rows:[first,held],
  groups:[{kind:"sell",horizon:5,total:3,stockCount:2,paired:1,stockPct:-5,relativePct:-7},
    {kind:"hold",horizon:5,total:1,stockCount:1,paired:0,stockPct:0,relativePct:null},
    {kind:"sell",horizon:20,total:3,stockCount:0,paired:0,stockPct:null,relativePct:null}],
  marketHolds:[{day:first.day,marker:first.marker,side:"sell",reason:"매도 일괄 보류"}],
};

test("the selected horizon keeps sell returns signed and each denominator intact", () => {
  const report = cohortResults(performance,5);
  assert.deepEqual(report.groups,performance.groups.slice(0,2));
  assert.equal(report.rows[0].level.stockPct,-5);
  assert.equal(report.rows[0].level.relativePct,-7);
  assert.equal(report.rows[1].level.stockPct,0);
  assert.equal(report.rows[1].level.relativePct,null);
  assert.equal(report.rows[1].level.reason,"지수 누락");
  assert.equal(report.rows[0].benchmark,"S&P 500");
});

test("unavailable data never receives another horizon's values or a guessed zero", () => {
  const report = cohortResults(performance,20);
  assert.deepEqual(report.groups,[performance.groups[2]]);
  assert.equal(report.rows[0].level.stockPct,null);
  assert.equal(report.rows[0].level.reason,"거래일 대기");
  assert.equal(report.rows[1].level,undefined);
});

test("explicit symbol holds stay separate from omitted picks and market holds", () => {
  assert.deepEqual(["buy","sell","hold","unselected"].map(kindLabel),["매수","매도","종목 보류","미선정"]);
  const report = cohortResults(performance,5,"hold");
  assert.deepEqual(report.rows.map(r => r.symbol),["XYZ"]);
  assert.equal(report.groups.length,2);
  assert.deepEqual(cohortResults(performance,5,"unselected").rows,[]);
  const ui = readFileSync(new URL("../src/ComparisonCohorts.tsx",import.meta.url),"utf8");
  assert.match(ui,/marketHolds/);
  assert.match(ui,/시장 보류/);
  assert.match(ui,/다음/);
});
