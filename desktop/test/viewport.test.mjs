import test from "node:test";
import assert from "node:assert/strict";
import {islandScale} from "../src/viewport.ts";

test("Windows desktop accounts for the outer border and monitor scaling", () => {
  assert.equal(islandScale(2160, 1428, 1), 1.5);
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
    for (const width of [1024, 1440, 1920]) {
      assert.equal(islandScale(width * scale, width - 12, 1), scale);
    }
  }
});

test("An unmeasured window uses the platform scale until layout completes", () => {
  assert.equal(islandScale(0, 1000, 1.25), 1.25);
  assert.equal(islandScale(2160, 0, 1.5), 1.5);
  assert.equal(islandScale(NaN, 512, 1), 1);
});
