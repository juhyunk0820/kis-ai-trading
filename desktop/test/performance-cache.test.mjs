import test from "node:test";
import assert from "node:assert/strict";
import {performanceView as view} from "../../web/performance.js";

test("reopening shows the previous valuation before GET, rejects late data and forgets denied or reset scopes",async t=>{
  const el=()=>({dataset:{},setAttribute(){},append(){},remove(){}});
  const root={innerHTML:"",replaceChildren(){this.innerHTML="";},querySelector:key=>key===".p-chart"?{isConnected:false}:null,
    append(note){this.status=note.textContent;}};
  const observer=globalThis.ResizeObserver, document=globalThis.document;
  globalThis.ResizeObserver=class{observe(){}disconnect(){}};
  globalThis.document={createElement:el};
  t.after(()=>{view.reset();globalThis.document=document;globalThis.ResizeObserver=observer;});
  const raw=amount=>({days:[{day:"2026-12-02",positions:[],account:{assetsKrw:amount}}],symbols:[]});
  const open=(request,mode="paper",owner=true)=>view.home(root,{mode},{request,revalidate:true,owner});
  const fail=status=>Promise.reject(Object.assign(new Error("unavailable"),{status}));
  await open(()=>raw(42001));
  assert.match(root.innerHTML,/42,001원/);
  view.leave();
  const slow=Promise.withResolvers();
  const previous=open(()=>slow.promise);
  assert.match(root.innerHTML,/42,001원/);
  assert.match(root.status,/확인 중/);
  await open(()=>raw(42815));
  slow.resolve(raw(10000));
  await previous;
  assert.match(root.innerHTML,/42,815원/);
  await open(()=>fail(503));
  assert.match(root.innerHTML,/42,815원/);
  assert.match(root.status,/갱신 실패/);
  for(const status of [401,403]){
    await open(()=>raw(42123));
    await open(()=>fail(status));
    assert.doesNotMatch(root.innerHTML,/42,123원/);
    await open(()=>fail(503));
    assert.doesNotMatch(root.innerHTML,/42,123원/);
  }
  await open(()=>raw(45812));
  await open(()=>fail(503),"fixture");
  assert.doesNotMatch(root.innerHTML,/45,812원/);
  await open(()=>raw(45813),"fixture");
  await open(()=>fail(503),"fixture",false);
  assert.doesNotMatch(root.innerHTML,/45,813원/);
  await open(()=>raw(45814));
  view.reset();
  await open(()=>fail(503));
  assert.doesNotMatch(root.innerHTML,/45,814원/);
});
