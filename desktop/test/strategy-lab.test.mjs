import assert from "node:assert/strict";
import test from "node:test";
import {conditionText, groupLines, pct, sample} from "../src/strategy-lab-text.ts";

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
