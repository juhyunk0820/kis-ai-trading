import test from "node:test";
import assert from "node:assert/strict";
import {deskLayout,islandScale,webViewIsland} from "../src/viewport.ts";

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

test("native DPI overrides stale outer bounds on resize, maximize and monitor changes",()=>{
  // Windows kept reporting 1440 even as the actual client changed size.
  for(const client of [945.333,1425.333,1692,1052]){
    assert.equal(islandScale(1440,client,1,144),1.5);
  }
  for(const dpi of [96,120,132,144,168,192,240,288,480]){
    assert.equal(islandScale(0,0,1,dpi),dpi/96);
  }
  for(const dpi of [0,NaN,Infinity,900]){
    assert.equal(islandScale(2160,1428,1,dpi),1.5);
  }
});

test("WebView2 keeps logical document size while scaling text and charts together",()=>{
  for(const scale of [1,1.25,1.5,1.75,2]){
    const panel=webViewIsland(608.667,476,scale);
    assert.equal(panel.width,608.667);
    assert.equal(panel.height,476);
    assert.equal(panel.transformOrigin,"left top");
    assert.equal(Math.round(panel.width * panel.transform[0].scale),Math.round(608.667*scale));
    assert.equal(panel.height * panel.transform[0].scale,476*scale);
  }
  assert.equal(webViewIsland(0,418,1).width,1);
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
