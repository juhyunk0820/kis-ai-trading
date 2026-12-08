import test from "node:test";
import assert from "node:assert/strict";
import {readdirSync,readFileSync} from "node:fs";

// react-native-windows 0.83은 SVG data URL을 비우지 않은 표면에 그린다. 투명한 곳에 다른 화면의 글자가 비치므로
// SVG 이미지는 배경을 꽉 채운 그림(자산 도넛, 예비 차트)만 쓰고, 아이콘은 scripts/icons.mjs로 구운 PNG를 쓴다.
const src=new URL("../src/",import.meta.url);
test("only full-background SVG drawings use SVG data URLs on Windows",()=>{
  const users=readdirSync(src).filter(f=>/\.tsx?$/.test(f)&&readFileSync(new URL(f,src),"utf8").includes("svg+xml"));
  assert.deepEqual(users.sort(),["AssetAllocation.tsx","StockChartLegacy.tsx"]);
  for(const f of users)assert.match(readFileSync(new URL(f,src),"utf8"),/theme\.panel/,f+" must pass an opaque background");
});
test("baked icons are PNG data URLs",()=>{
  const icons=readFileSync(new URL("icons.ts",src),"utf8");
  const uris=[...icons.matchAll(/uri:"(data:[^;]+);base64,/g)].map(m=>m[1]);
  assert.deepEqual(uris,["data:image/png","data:image/png","data:image/png"]);
});
