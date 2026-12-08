import assert from "node:assert/strict";
import test from "node:test";
import {compareRows, decisionLine, pathColumns, scoreKpis, scoreNames} from "../src/scorecard-text.ts";

const data = {status: "stop", reason: "x", horizon: 5, minSample: 20,
  signals: {total: 25, scored: 25, avgPct: -3, hitPct: 0, avg1dPct: -3, avg5dPct: -3, avg20dPct: null},
  decisions: {adopted: 0, rejected: 7, expired: 18, open: 0, adoptRatePct: 0, reasons: [{label: "비싸서", pct: 100}], adoptedAvgPct: null, rejectedAvgPct: -3},
  fills: {orders: 0, filledPct: null, slippagePct: null},
  expected: {symbol: "005930", grade: "B", trades: 30, winRatePct: 66.67, avgTradePct: 2, p5Pct: 0.4, p25Pct: 1.3}};

test("scorecard wording reads as on the web", () => {
  assert.equal(scoreNames.stop, "정지 기준");
  assert.deepEqual(scoreKpis(data).slice(0, 3).map((k) => k[1]), ["25/20건", "-3.00%", "0%"]);
  assert.deepEqual(compareRows(data)[2], ["같은 표본의 하위 5% · 25%", "—", "+0.40% · +1.30%"]);
  assert.equal(compareRows(data)[3][1], "-3.00% · -3.00% · —");
  assert.equal(decisionLine(data), "채택 0 · 거절 7 · 만료 18 · 대기 0 · 채택한 것 —, 거절한 것 -3.00%\n거절 이유 비싸서 100%");
  assert.equal(compareRows({...data, expected: null})[0][2], "—");
});

test("weekly review proposal wording reads as on the web", async () => {
  const {proposalRows, proposalTitle} = await import("../src/scorecard-text.ts");
  const bt = (r) => ({grade: "C", score: 60, totalReturnPct: r, maxDrawdownPct: -6.24, winRatePct: 46.15, trades: 13});
  const p = {id: "1", week: "2026-W50", baseVersion: 1, trigger: "owner", model: "example", changes: ["손절: 7% → 5%"], rationale: "", symbol: "005380",
    current: bt(-0.63), proposed: bt(0.39), status: "pending", newVersion: null};
  assert.equal(proposalTitle(p), "2026-W50 · v1 수정안 · 직접 요청 · 예시 규칙");
  assert.deepEqual(proposalRows(p)[1], ["총수익률", "-0.63%", "+0.39%", -0.63, 0.39]);
  assert.equal(proposalRows(p)[3][1], "46.2%");
});

test("누적 비교 columns: band 5~50%, 25% mark, live dot, zero line", () => {
  const path = [{n: 1, day: "2026-03-01", avgPct: 5, p5Pct: null, p25Pct: null, p50Pct: null},
    {n: 5, day: "2026-03-05", avgPct: -2, p5Pct: -1, p25Pct: 0.5, p50Pct: 1.5}];
  const g = pathColumns(path, 100);
  assert.equal(g.columns[0].band, null);
  const c = g.columns[1];
  assert.ok(c.band.top < c.p25Y && c.p25Y < c.band.top + c.band.height, "25% inside the band");
  assert.ok(c.liveY > c.band.top + c.band.height, "below 5% sits under the band");
  assert.ok(g.zeroY > 0 && g.zeroY < 100);
  assert.equal(g.last, "5건째 · 2026-03-05");
  assert.match(g.summary, /하위 5% -1.00%/);
  assert.equal(pathColumns([path[0]], 100), null);
  assert.equal(pathColumns(undefined, 100), null);
});
