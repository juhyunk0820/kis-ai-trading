import assert from "node:assert/strict";
import test from "node:test";
import {groupOpen, tapeCopies, tapeOffset, toggleGroup, visitGroup} from "../src/ui-motion.ts";

const none = {pinned: new Set(), folded: new Set()};

test("the current page's group opens by itself; others stay folded", () => {
  assert.equal(groupOpen(none, "전략", "전략"), true);
  assert.equal(groupOpen(none, "시장", "전략"), false);
});

test("a click pins a closed group and folds an open one", () => {
  const pinned = toggleGroup(none, "시장", "전략");
  assert.equal(groupOpen(pinned, "시장", "전략"), true);
  assert.equal(groupOpen(toggleGroup(pinned, "시장", "전략"), "시장", "전략"), false);
  const folded = toggleGroup(none, "전략", "전략");
  assert.equal(groupOpen(folded, "전략", "전략"), false);
  assert.equal(groupOpen(toggleGroup(folded, "전략", "전략"), "전략", "전략"), true);
  assert.equal(groupOpen(visitGroup(folded, "전략"), "전략", "전략"), true);
  assert.equal(visitGroup(none, "전략"), none);
});

test("the ticker ring covers the strip and wraps by one run", () => {
  assert.equal(tapeCopies(1200, 2000), 2);
  assert.equal(tapeCopies(1200, 500), 4);
  assert.equal(tapeCopies(1200, 0), 2);
  assert.equal(tapeOffset(2050, 1000), 50);
  assert.equal(tapeOffset(-10, 1000), 990);
  assert.equal(tapeOffset(5, 0), 0);
});
