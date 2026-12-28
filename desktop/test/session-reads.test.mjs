import test from "node:test";
import assert from "node:assert/strict";
import {sessionReads,denied,clearSessionReads} from "../src/session-reads.ts";
import {planMatches} from "../src/desk-state.ts";

const login=()=>({base:"https://fixture.invalid",token:"synthetic"});
const owner={mode:"paper",canManageStrategy:true};
const page="/api/archive/reports";
const plan="/api/semantic/decisions?market=KR&day=2026-12-28";
const ok=value=>({ok:true,status:200,json:async()=>value});
const fail=status=>({ok:false,status});
const store=()=>sessionReads(login(),owner);

test("leaving the dashboard explicitly clears all cached pages, including inactive tabs",async t=>{
  const session=login(),cache=sessionReads(session,owner);
  t.mock.method(globalThis,"fetch",async()=>ok({n:1}));
  await cache.refresh(page);
  clearSessionReads(session);
  assert.equal(cache.active,false);
  assert.equal(sessionReads(session,owner).peek(page),undefined);
});

test("tab return paints the last successful value and joins one fresh GET",async t=>{
  const {promise,resolve}=Promise.withResolvers();
  const session=login(),cache=sessionReads(session,owner);
  const fetch=t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(url,session.base+page);
    assert.equal(init.method,"GET");
    return fetch.mock.callCount()===0?ok({n:1}):promise;
  });
  await cache.refresh(page);
  const again=sessionReads(session,{...owner});
  const a=again.refresh(page),b=again.refresh(page);
  assert.equal(fetch.mock.callCount(),2);
  assert.deepEqual(again.peek(page),{n:1});
  resolve(ok({n:2}));
  assert.deepEqual(await Promise.all([a,b]),[{n:2},{n:2}]);
  assert.deepEqual(cache.peek(page),{n:2});
});

test("market, symbol, trading day, report search and kind are separate, actions never reach the network",async t=>{
  const cache=store();
  const fetch=t.mock.method(globalThis,"fetch",async url=>ok({url}));
  for(const path of [plan,page+"?kind=manual",page+"?q=%EA%B2%B0%EA%B3%BC&kind=manual",
    "/api/market/US/BRK.B/sources","/api/market/KR/000660/health","/api/market-overview/KR","/api/market-temperature?market=US"]){
    assert.equal(cache.peek(path),undefined);
    await cache.refresh(path);
    assert.ok(cache.peek(path).url.endsWith(path));
  }
  for(const path of [page,plan.replace("KR","US"),plan.replace("28","29"),
    "/api/market/US/AAPL/sources","/api/market-temperature?market=KR"])assert.equal(cache.peek(path),undefined);
  for(const path of ["/api/ax","/api/threads","/api/approve","/api/chat-actions/1/confirm","/api/market/US/AAPL/book",
    "/api/snapshot","/api/evaluation/nav",page+"/1",page+"?cursor=test"])await assert.rejects(cache.refresh(path));
  assert.equal(fetch.mock.callCount(),7);
});

test("a new login, permission loss or mode change cannot reuse or repopulate earlier data",async t=>{
  const {promise,resolve}=Promise.withResolvers();
  t.mock.method(globalThis,"fetch",async url=>url.endsWith(plan)?promise:ok({n:1}));
  const session=login(),cache=sessionReads(session,owner);
  await cache.refresh(page);
  assert.equal(sessionReads({...session},owner).peek(page),undefined);
  const pending=cache.refresh(plan);
  const restricted=sessionReads(session,{...owner,canManageStrategy:false});
  assert.equal(restricted.peek(page),undefined);
  resolve(ok({entries:[]}));
  await assert.rejects(pending);
  const back=sessionReads(session,owner);
  assert.equal(back.peek(page),undefined);
  await back.refresh(page);
  assert.equal(sessionReads(session,{...owner,mode:"fixture"}).peek(page),undefined);
  assert.equal(sessionReads(session,owner).peek(page),undefined);
  assert.equal(cache.peek(page),undefined);
});

test("authority failures clear all entries, a temporary failure retains a bounded preview",async t=>{
  let now=1000,status=200;
  t.mock.method(Date,"now",()=>now);
  t.mock.method(globalThis,"fetch",async()=>status===200?ok({n:1}):fail(status));
  const cache=store();
  await cache.refresh(page);
  status=503;
  await assert.rejects(cache.refresh(page));
  assert.deepEqual(cache.peek(page),{n:1});
  now+=300000;
  assert.equal(cache.peek(page),undefined);
  for(const code of [401,403]){
    const next=store();
    status=200;
    await next.refresh(page);
    status=code;
    await assert.rejects(next.refresh(plan),denied);
    assert.equal(next.peek(page),undefined);
    await assert.rejects(next.refresh(page),denied);
  }
  status=200;
  const expiring=sessionReads({...login(),expiresAt:now+100},owner);
  await expiring.refresh(page);
  now+=100;
  assert.equal(expiring.peek(page),undefined);
});

test("newer archive revisions win and a mismatched decision invalidates the old preview",async t=>{
  const {promise,resolve}=Promise.withResolvers();
  const cache=store();
  let reply=promise;
  t.mock.method(globalThis,"fetch",async()=>reply);
  const old=cache.refresh(page,undefined,"old");
  reply=ok({n:2});
  await cache.refresh(page,undefined,"current");
  resolve(ok({n:1}));
  await assert.rejects(old);
  assert.deepEqual(cache.peek(page),{n:2});
  const check=row=>planMatches(owner,"KR","2026-12-28",row);
  const row={market:"KR",mode:"paper",day:"2026-12-28",capture:"present",entries:[{symbol:"005930"}]};
  reply=ok(row);
  await cache.refresh(plan,check);
  reply=ok({...row,market:"US"});
  await assert.rejects(cache.refresh(plan,check));
  assert.equal(cache.peek(plan),undefined);
});

test("a long search session is bounded to its 32 most recently refreshed queries",async t=>{
  t.mock.method(globalThis,"fetch",async url=>ok({url}));
  const cache=store();
  for(let i=0;i<33;i++)await cache.refresh(page+"?q="+i);
  assert.equal(cache.peek(page+"?q=0"),undefined);
  assert.ok(cache.peek(page+"?q=1"));
});
