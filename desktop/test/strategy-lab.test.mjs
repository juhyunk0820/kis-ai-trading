import assert from "node:assert/strict";
import test from "node:test";
import {conditionText, groupLines, pct, sample, scheduleUnit, withScheduleSize} from "../src/strategy-lab-text.ts";

test("rule groups read as Korean sentences, as on the web", () => {
  const cross = {left: {ind: "sma", period: 20}, op: "crossAbove", right: {ind: "sma", period: 60}};
  assert.equal(conditionText(cross), "20일 이동평균이(가) 60일 이동평균을(를) 위로 돌파");
  assert.equal(conditionText({left: {ind: "volumeRatio", period: 20}, op: ">=", right: {value: 2}}), "거래량 배수(직전 20일 평균 대비) ≥ 2");
  assert.deepEqual(groupLines({all: [cross], any: [{left: {ind: "rsi", period: 14}, op: ">", right: {value: 70}}]}),
    ["20일 이동평균이(가) 60일 이동평균을(를) 위로 돌파", "그리고 다음 중 하나: RSI(14) > 70"]);
  assert.deepEqual(groupLines({}), []);
  assert.equal(pct(1.234), "+1.23%"); assert.equal(pct(null), "—");
});
test("equity samples keep the first and last points", () => {
  const points = Array.from({length: 500}, (_, i) => i);
  const s = sample(points, 90);
  assert.equal(s.length, 90); assert.equal(s[0], 0); assert.equal(s.at(-1), 499);
  assert.equal(sample([1, 2], 90).length, 2);
});

test("보관함: 추천/내 전략과 신뢰도 필터, 추천 줄", async () => {
  const { filterLibrary, isLowGrade, recommendLine } = await import("../src/strategy-lab-text.ts");
  const items = [{ kind: "recommended", grade: null }, { kind: "mine", grade: "A" }, { kind: "mine", grade: "E" }, { kind: "mine", grade: "C" }];
  assert.equal(filterLibrary(items, "", "").length, 4);
  assert.equal(filterLibrary(items, "recommended", "").length, 1);
  assert.deepEqual(filterLibrary(items, "mine", "low").map((i) => i.grade), ["E"]);
  assert.deepEqual(filterLibrary(items, "", "none").map((i) => i.kind), ["recommended"]);
  assert.equal(isLowGrade("D"), true); assert.equal(isLowGrade("C"), false);
  assert.equal(recommendLine({ status: "active", basket: "코스피 대형 50", validatePct: 8, holdPct: 3, trades: 60 }), "추천 · 코스피 대형 50 · 검증 +8.00% (보유 +3.00%) · 60회");
  assert.match(recommendLine({ status: "demoted", basket: null, validatePct: null, holdPct: null, trades: null }), /^추천 해제/);
});

test("채택: 입력 확인과 채택 줄", async () => {
  const { adoptInput, allocationLine } = await import("../src/strategy-lab-text.ts");
  assert.deepEqual(adoptInput("auto", "30", "5"), { mode: "auto", budgetPct: 30, maxPositions: 5 });
  assert.match(adoptInput("auto", "0", "5"), /0% 초과/);
  assert.match(adoptInput("alert", "20", "31"), /1~30개/);
  assert.equal(allocationLine({ mode: "alert", budgetPct: 20, maxPositions: 3 }), "채택됨 · 알림 · 예산 20% · 동시 보유 최대 3종목");
  assert.equal(allocationLine(null), "");
});

test("정기 매수 규칙 문장", async () => {
  const { buyLines, sellLines, scheduleLine } = await import("../src/strategy-lab-text.ts");
  const r = { version: 1, market: "KR", entry: {}, exit: {}, schedule: { every: "day", shares: 1 } };
  assert.equal(scheduleLine(r.schedule, "KR"), "매 거래일 개장 때 1주");
  assert.deepEqual(buyLines(r), ["정기 매수 · 매 거래일 개장 때 1주"]);
  assert.deepEqual(sellLines(r), ["팔지 않고 계속 모읍니다"]);
  assert.deepEqual(sellLines({ ...r, stopLossPct: 10 }), ["손절·익절에 닿으면 평균단가 기준 전량 매도"]);
  assert.deepEqual(sellLines({ ...r, maxHoldDays: 60 }), ["첫 매수 뒤 60거래일이 지나면 다음 개장 때 전량 매도"]);
  assert.deepEqual(buyLines({ ...r, schedule: null }), ["조건 없음"]);
});

test("schedule size keeps its unit: amount plans with shares:null, and cleared boxes", () => {
  assert.equal(scheduleUnit({every: "day", shares: null, amount: 50000}), "amount");
  assert.equal(scheduleUnit({every: "day", shares: 1}), "shares");
  assert.equal(scheduleUnit({every: "day", shares: null}), "shares");
  assert.equal(scheduleUnit({every: "day", amount: null}), "amount");
  assert.deepEqual(withScheduleSize({every: "week", shares: null, amount: 50000}, 70000), {every: "week", amount: 70000});
  assert.deepEqual(withScheduleSize({every: "day", shares: 2}, null), {every: "day", shares: null});
  assert.deepEqual(withScheduleSize({every: "day", shares: null}, 3), {every: "day", shares: 3});
});
