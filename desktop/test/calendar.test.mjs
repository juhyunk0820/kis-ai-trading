import assert from "node:assert/strict";
import test from "node:test";
import {addDays, dayLabel, groupByDate, kindTone, marketTag} from "../src/calendar-text.ts";

test("이벤트 캘린더 문구와 묶기", () => {
  assert.equal(dayLabel("2026-12-25"), "12월 25일 (금)");
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  const items = [
    {date: "2026-12-24", market: "US", kind: "short", title: "a", detail: "", time: "09:30"},
    {date: "2026-12-25", market: "KR", kind: "holiday", title: "b", detail: "", time: null},
    {date: "2026-12-25", market: "US", kind: "holiday", title: "c", detail: "", time: null},
    {date: "2026-12-26", market: null, kind: "report", title: "d", detail: "", time: "18:00"},
  ];
  assert.deepEqual(groupByDate(items, "all").map(([d, x]) => [d, x.length]), [["2026-12-24", 1], ["2026-12-25", 2], ["2026-12-26", 1]]);
  assert.deepEqual(groupByDate(items, "KR").map(([d, x]) => [d, x.map((i) => i.title)]), [["2026-12-25", ["b"]], ["2026-12-26", ["d"]]]);
  assert.equal(marketTag("US"), "미국 ");
  assert.deepEqual(["holiday", "expiry", "disclosure", "report"].map(kindTone), ["alert", "warn", "info", "plain"]);
});
