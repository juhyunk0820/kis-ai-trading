import assert from "node:assert/strict";
import test from "node:test";
import {checkText, groupByKind, pointText, recordText} from "../src/market-signals-text.ts";

test("market signal checklists and records read as on the web", () => {
  assert.equal(checkText({label: "종가", value: 99007, op: ">", refLabel: "직전 20일 최고가", ref: 91593, pass: true}), "종가 99,007 > 직전 20일 최고가 91,593 ✓");
  assert.equal(checkText({label: "RSI(14)", value: 37.3, op: "≥", refLabel: "과매도선", ref: 30, pass: true}), "RSI(14) 37.3 ≥ 과매도선 30 ✓");
  const k = {kind: "breakout20", label: "20일 신고가 돌파", side: "buy", about: "", count: 76, symbols: 11, n: [73, 71, 71], avg: [0.27, 0.29, 1.51], hit5: 53.52, bench5: -0.11, excess5: 0.39, verdict: ""};
  assert.equal(recordText(k), "5일 뒤 평균 +0.29% · 지수 대비 +0.39%p · 적중 54% · 71건");
  assert.equal(recordText({...k, n: [0, 0, 0]}), "성적 집계 전");
  assert.equal(recordText(undefined), "성적 집계 전");
  assert.equal(pointText(-0.5), "-0.50%p"); assert.equal(pointText(null), "—");
});
test("signals group by kind in server order", () => {
  const x = (symbol, kind) => ({symbol, kind, name: symbol, label: kind, side: "buy", close: 1, checks: [], held: false});
  assert.deepEqual(groupByKind([x("A", "breakdown20"), x("B", "breakout20"), x("C", "breakout20")]).map(([k, l]) => [k, l.map((i) => i.symbol)]),
    [["breakdown20", ["A"]], ["breakout20", ["B", "C"]]]);
});

test("내 전략 시그널: 채택 의도 줄, 라우터 처리 중이면 손 채택 숨김, 체크리스트", async () => {
  const { checksText, intentLine, routerOwns } = await import("../src/signals-text.ts");
  assert.equal(intentLine({ intentMode: "auto", intentStatus: "routed", intentNote: null }), "채택 전략(자동) · 주문 후보로 보냄");
  assert.equal(intentLine({ intentMode: "alert", intentStatus: "held", intentNote: "같은 날 매도 의도" }), "채택 전략(알림) · 보류 · 같은 날 매도 의도");
  assert.equal(intentLine({ intentMode: null }), "");
  assert.equal(routerOwns({ intentMode: "auto", intentStatus: "new" }), true);
  assert.equal(routerOwns({ intentMode: "auto", intentStatus: "held" }), false);
  assert.equal(routerOwns({ intentMode: null, intentStatus: null }), false);
  assert.equal(checksText([{ label: "종가 위로 돌파 20일 이동평균", value: 52000, target: 50100, pass: true }, { label: "RSI(14) < 30", value: 41.5, target: 30, pass: false }]),
    "✓ 종가 위로 돌파 20일 이동평균 (52,000 / 50,100) · ✗ RSI(14) < 30 (41.5 / 30)");
});
