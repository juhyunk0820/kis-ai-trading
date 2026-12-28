import test from "node:test";
import assert from "node:assert/strict";
import {deskLayout,islandScale} from "../src/viewport.ts";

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

test("card and header breakpoints respond to measured workspace, height and font scale",()=>{
  const scaled=deskLayout(950,575,1,856); // 1440×900 px at 150%, less non-client area
  assert.deepEqual(scaled,{compact:true,short:true,stackCards:true,wrapHeader:false,showClock:true});
  assert.equal(deskLayout(1024,680).stackCards,false);
  assert.equal(deskLayout(1024,680,1,882).stackCards,true);
  assert.equal(deskLayout(1440,900).compact,false);
  assert.equal(deskLayout(1440,900).stackCards,false);
  assert.equal(deskLayout(950,575,1.2).wrapHeader,true);
  assert.equal(deskLayout(720,530).showClock,false);
  assert.equal(deskLayout(950,575,NaN).stackCards,true);
});
