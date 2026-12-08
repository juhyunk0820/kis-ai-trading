import assert from "node:assert/strict";
import test from "node:test";
import {nextStep, numbers, runLine, shortName, waitingLine} from "../src/recommend-text.ts";

const part = (returnPct, maxDrawdownPct) => ({returnPct, maxDrawdownPct, trades: 0, winRatePct: null});
const rec = {key: "KOSPI50:breakout20:none:trend", basketLabel: "코스피 대형 50", strategyId: "7", name: "[추천] 20일 신고가 돌파 · 20일선 이탈 시 매도 · 손절 8%",
  strategyStatus: "draft", status: "active", promotedAt: "2026-12-08T06:00:00Z", demotedAt: null, demoteReason: null, entry: "20일 신고가 돌파", filter: "", exit: "20일선 이탈 시 매도 · 손절 8%",
  result: {from: "2023-02-07", split: "2025-05-26", to: "2026-12-07", symbols: 36, trades: 172, train: part(30.53, -3), validate: part(40.4, -1.01),
    hold: {train: part(47, -20), validate: part(37.76, -18.49)}, ratio: {strategy: 8.08, hold: 2.04}, checks: [], passed: true, equity: []}, since: null};
test("recommended strategy cards read as on the web", () => {
  assert.equal(shortName(rec.name), "20일 신고가 돌파 · 20일선 이탈 시 매도 · 손절 8%");
  assert.deepEqual(numbers(rec)[1], ["검증 구간", 40.4, "보유 +37.76%"]);
  assert.deepEqual(numbers(rec)[3], ["추천 뒤 실제", null, "다음 주 검증부터"]);
  assert.deepEqual(numbers({...rec, since: {since: "2026-09-01", trades: 4, winRatePct: 50, returnPct: 2, holdPct: -1}})[3], ["추천 뒤 실제", 2, "보유 -1.00% · 4회"]);
  assert.match(nextStep(rec), /전략 만들기에서 열어/);
  assert.match(nextStep({...rec, status: "demoted"}), /강등/);
});
test("run and waiting lines", () => {
  const d = {active: [], demoted: [], note: "", lastRun: {day: "2026-12-07", summary: {baskets: [{id: "KOSPI50", label: "코스피 대형 50", symbols: 36, tested: 40, passed: 20}]}},
    waiting: [{id: "KOSDAQ30", label: "코스닥 대형 30", ready: 3, need: 20}]};
  assert.equal(runLine(d), "마지막 검증 2026-12-07 마감 기준 · 코스피 대형 50 36종목, 40개 조합 중 20개 통과");
  assert.match(runLine({...d, lastRun: null}), /아직 검증하지/);
  assert.equal(waitingLine(d), "코스닥 대형 30: 3년치 일봉이 있는 종목 3/20. 과거 일봉을 채우는 중이라 이 묶음은 아직 검증하지 않습니다.");
  assert.equal(waitingLine({...d, waiting: []}), "");
});
