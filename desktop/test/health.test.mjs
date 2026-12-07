import assert from "node:assert/strict";
import test from "node:test";
import {bigMoney, grade, yearCells} from "../src/health-text.ts";

test("financial health amounts read as on the web", () => {
  assert.equal(bigMoney(302_231_000_000_000, "KRW"), "302.2조원");
  assert.equal(bigMoney(656_600_000_000, "KRW"), "6,566억원");
  assert.equal(bigMoney(391_035_000_000, "USD"), "3910.4억 달러");
  assert.equal(bigMoney(null, "KRW"), "—");
  assert.equal(grade(95), "good"); assert.equal(grade(55), "mid"); assert.equal(grade(10), "low"); assert.equal(grade(null), null);
  assert.deepEqual(yearCells({year: 2025, revenue: 1e12, operatingIncome: null, netIncome: -5e10, assets: 0, liabilities: 2e8, equity: 1e8}, "KRW"),
    ["2025", "1조원", "—", "-500억원", "0억원", "2억원", "1억원"]);
});
