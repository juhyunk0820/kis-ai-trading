import assert from "node:assert/strict";
import test from "node:test";
import {decisionText, evidenceText, gradeText, money, outcomeParts, parseSymbols, signed} from "../src/signals-text.ts";

test("signal numbers read as on the web", () => {
  assert.equal(evidenceText([{label: "종가", value: 183000}, {label: "거래량 배수(20일)", value: 3.04}]), "종가 183,000 · 거래량 배수(20일) 3.04");
  assert.equal(evidenceText(null), "");
  assert.equal(gradeText({grade: "F", testReturnPct: "-6.28", testDrawdownPct: -7.97}), "검증 F · -6.28% · 낙폭 -7.97%");
  assert.equal(gradeText({grade: null, testReturnPct: null, testDrawdownPct: null}), "검증 결과 없음");
  assert.equal(money(29829000, "KR"), "29,829,000원"); assert.equal(money(182.5, "US"), "182.5 USD");
  assert.equal(signed(1.5), "+1.50%"); assert.equal(signed(null), "—");
});
test("decisions and outcomes", () => {
  const base = {market: "KR", status: "adopted", decision: "adopt", decidedQuantity: 163, decidedPrice: 183000, orderStatus: null, reasonCode: null, note: null};
  assert.equal(decisionText(base), "채택 · 163주 @ 183,000원 · 주문 후보 등록");
  assert.equal(decisionText({...base, status: "rejected", decision: "reject", reasonCode: "weight"}), "거절 · 비중 초과");
  assert.deepEqual(outcomeParts({1: 1.2, 5: -0.4}), [{label: "1일", value: 1.2}, {label: "5일", value: -0.4}, {label: "20일", value: null}]);
  assert.equal(outcomeParts(null), null);
});
test("signal symbols are parsed like the server expects", () => {
  assert.deepEqual(parseSymbols(" 005380, 005930 005380,aapl "), ["005380", "005930", "AAPL"]);
  assert.equal(parseSymbols(Array.from({length: 40}, (_, i) => String(i)).join(",")).length, 30);
});
