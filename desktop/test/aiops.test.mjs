import assert from "node:assert/strict";
import test from "node:test";
import {latestUsed, lineDiff, seoulInput, sevenDays, shortVersion, size, todayTotals, usd} from "../src/aiops-text.ts";

const now = new Date("2026-12-11T09:00:00Z"); // 18:00 KST
const row = (day, calls, costUsd, errors = 0) => ({day, role: "supervisor", calls, errors, inputTokens: 0, outputTokens: 0, costUsd, unpriced: 0});

test("오늘 합계는 서울 날짜 기준", () => {
  const t = todayTotals([row("2026-12-11", 3, 0.02, 1), row("2026-12-11", 2, null), row("2026-12-10", 4, 0.01)], now);
  assert.deepEqual(t, {calls: 5, errors: 1, unpriced: 0, cost: 0.02, yesterdayCalls: 4});
  assert.equal(todayTotals([row("2026-12-11", 1, null)], now).cost, null);
});

test("7일 막대는 오늘로 끝나고, 단가가 있으면 비용으로 그린다", () => {
  const w = sevenDays([row("2026-12-11", 2, 0.04), row("2026-12-09", 9, 0.02)], now);
  assert.equal(w.byCost, true);
  assert.equal(w.bars.length, 7);
  assert.equal(w.bars[6].label, "오늘");
  assert.equal(w.bars[6].pct, 100);
  assert.equal(w.bars[4].pct, 50);
  assert.equal(w.bars[0].label, "12/05");
  assert.equal(sevenDays([row("2026-12-11", 2, 0)], now).byCost, true);
  const c = sevenDays([row("2026-12-11", 2, null)], now);
  assert.equal(c.byCost, false);
  assert.equal(c.bars[6].text, "2");
});

test("버전 차이·표시", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nc\nd"), [{kind: "del", text: "b"}, {kind: "add", text: "d"}]);
  // Reordered and repeated lines are changes too.
  assert.ok(lineDiff("rule A\nrule B", "rule B\nrule A").length > 0);
  assert.deepEqual(lineDiff("x\nx", "x"), [{kind: "del", text: "x"}]);
  assert.equal(latestUsed([{id: "b", lastSeen: "2026-12-10T00:00:00Z"}, {id: "a", lastSeen: "2026-12-11T00:00:00Z"}]), "a");
  assert.equal(shortVersion("session_candidates@b7c8d9e0f1a2"), "b7c8d9e");
  assert.equal(usd(null), "단가 미등록");
  assert.equal(usd(0.0012), "$0.0012");
  assert.equal(size(5 * 1048576), "5.0MB");
});

test("기준 시각 입력", () => {
  assert.equal(seoulInput(""), null);
  assert.equal(seoulInput("2026-12-11 08:30"), "2026-12-11T08:30:00+09:00");
  assert.equal(seoulInput("2026-12-11"), "2026-12-11T23:59:00+09:00");
  assert.equal(seoulInput("어제"), undefined);
});
