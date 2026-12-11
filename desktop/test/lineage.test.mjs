import assert from "node:assert/strict";
import test from "node:test";
import {counts, outcomeText, refPath, refsIn, stepTone} from "../src/lineage-text.ts";

test("답변 속 ref를 찾는다(끝 문장부호 제외, 중복 없음)", () => {
  assert.deepEqual(refsIn("order:O-017 주문은 candidate:D-024에서 나왔고, stock:KR:005930. 다시 order:O-017."), ["order:O-017", "candidate:D-024", "stock:KR:005930"]);
  assert.deepEqual(refsIn("ref 없음"), []);
  assert.deepEqual(refsIn(null), []);
});

test("ref마다 여는 조회가 다르다", () => {
  assert.equal(refPath("order:O-1"), "/api/semantic/lineage?ref=order%3AO-1");
  assert.equal(refPath("order:O-1", "replay"), "/api/semantic/replay?ref=order%3AO-1");
  assert.equal(refPath("intent:4", "replay"), "/api/semantic/lineage?ref=intent%3A4");
  assert.equal(refPath("stock:US:AAPL"), "/api/semantic/symbol?market=US&symbol=AAPL");
  assert.equal(refPath("strategy:3"), "/api/semantic/strategy?id=3");
  assert.equal(refPath("event:9"), "/api/semantic/entity?ref=event%3A9");
});

test("표시 문구", () => {
  assert.equal(stepTone("알림: order.filled"), "event");
  assert.equal(stepTone("일지: 체결"), "journal");
  assert.equal(stepTone("주문"), "main");
  assert.equal(outcomeText([{horizonDays: 1, returnPct: 1.2}, {horizonDays: 5, returnPct: -0.5}]), "1거래일 뒤 +1.2% · 5거래일 뒤 -0.5%");
  assert.equal(counts([{status: "filled", n: 2}]), "filled 2");
  assert.equal(counts([]), "없음");
});
