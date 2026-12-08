import assert from "node:assert/strict";
import test from "node:test";
import {alertState, alertValue, pct, price, signalChip} from "../src/watchlist-text.ts";

test("관심종목 문구", () => {
  assert.equal(price("KR", 75432.4), "75,432원");
  assert.equal(price("US", 12.5), "$12.50");
  assert.equal(price("KR", null), "—");
  assert.equal(pct(1.234), "+1.23%");
  assert.equal(signalChip({kind: "breakout20", label: "20일 신고가 돌파", side: "buy", day: "2026-12-07"}), "20일 신고가 돌파 · 12-07");
  assert.equal(alertState({id: "1", kind: "price_above", value: 1, active: false, lastFiredDay: "2026-12-07", text: ""}), "울림 2026-12-07 · 꺼짐");
  assert.equal(alertState({id: "1", kind: "signal", value: null, active: true, lastFiredDay: null, text: ""}), "대기");
});

test("관심종목 알림 기준값", () => {
  assert.equal(alertValue("signal", ""), null);
  assert.equal(alertValue("price_above", "75,000"), 75000);
  assert.match(alertValue("price_below", ""), /0보다 큰/);
  assert.match(alertValue("change_up", "80"), /50% 이하/);
  assert.equal(alertValue("change_down", "3.5"), 3.5);
});
