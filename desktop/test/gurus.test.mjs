import assert from "node:assert/strict";
import test from "node:test";
import {changeText, filterRows, filters, usd} from "../src/gurus-text.ts";

test("guru amounts and changes read as on the web", () => {
  assert.equal(usd(150_000_000), "1.5억 달러"); assert.equal(usd(82_800_000), "8280만 달러"); assert.equal(usd(2.4e12), "2.4조 달러");
  assert.equal(usd(950), "950 달러"); assert.equal(usd(null), "—");
  assert.equal(changeText({change: "added", changePct: 50}), "수량 증가 +50%");
  assert.equal(changeText({change: "reduced", changePct: -25}), "수량 감소 -25%");
  assert.equal(changeText({change: "added", changePct: 0.25}), "수량 증가 +0.25%");
  assert.deepEqual(filters.slice(-2), [["added", "수량 증가"], ["reduced", "수량 감소"]]);
  assert.equal(changeText({change: "new", changePct: null}), "신규 편입"); assert.equal(changeText({change: "unknown", changePct: null}), "");
  const rows = [{change: "new"}, {change: "sold"}, {change: "same"}];
  assert.equal(filterRows(rows, "all").length, 2); assert.equal(filterRows(rows, "sold").length, 1);
});
