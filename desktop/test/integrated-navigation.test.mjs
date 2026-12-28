import test from "node:test";
import assert from "node:assert/strict";
import {nativeTabs,pageKey,chatDestination,orderSource,ownerPages} from "../src/desk-navigation.ts";
import {performanceDestinations,performanceMessage} from "../src/performance-bridge.ts";
import {integratedTabs} from "../../web/desk-core.js";
import {performanceInit} from "../src/performance-bridge.ts";
import {performanceView} from "../../web/performance.js";

test("native routes preserve every original page and match the shared owner and mode rules",()=>{
  for(const owner of [true,false]) for(const mode of ["fixture","paper","live"]) {
    const routes=nativeTabs(owner,mode);
    const tabs=routes.flatMap(g=>g.tabs);
    const ids=tabs.map(t=>t.id);
    assert.deepEqual(routes.map(g=>[g.group,g.tabs.map(t=>t.id)]),integratedTabs(owner,mode).filter(([,ids])=>ids.length));
    assert.equal(new Set(ids).size,tabs.length);
    for(const [page,id] of Object.entries(pageKey)) assert.equal(ids.includes(id),owner||!ownerPages.has(page));
    for(const t of tabs) assert.ok(t.title && pageKey[t.page]);
    if (owner && mode==="paper") {
      assert.equal(tabs.length,28);
      for(const id of Object.values(performanceDestinations)) assert.ok(ids.includes(id));
    }
    assert.equal(ids.includes("statements"),owner&&mode==="paper");
    for(const id of ["aiPerformance","preview","evidence"]) assert.equal(ids.includes(id),owner&&mode!=="live");
    assert.equal(routes.find(g=>g.group==="자산·성과").tabs[0].id,"portfolio");
  }
  assert.equal(chatDestination("reports",true),"reports");
  assert.equal(chatDestination("graph",true),"preview");
  assert.equal(chatDestination("graph",false),"evidence");
  assert.equal(orderSource({origin:"owner_chat",source:"preopen"}),"AX 대화");
  assert.equal(orderSource({origin:"signal",source:"adopted"}),"직접 시그널");
  assert.equal(orderSource({source:"adopted"}),"채택 전략");
  assert.equal(orderSource({}),"기타");
});

test("only the local authenticated frame can request constrained navigation and valid periods",()=>{
  const base="https://test.invalid", url=base+"/performance-frame.html";
  const send=(event,origin=url)=>performanceMessage(base,origin,JSON.stringify(event));
  assert.equal(send({type:"ready"},url+"?token"),null);
  assert.equal(send({type:"ready"},"https://test.invalid.evil/performance-frame.html"),null);
  assert.equal(send({type:"order"}),null);
  assert.equal(send({type:"height",height:1e9}),null);
  assert.deepEqual(send({type:"height",height:503.5}),{type:"height",height:504});
  const range={type:"range",from:"2024-02-29",to:"2024-03-01"};
  assert.deepEqual(send(range),range);
  assert.deepEqual(send({...range,market:"KR",symbol:"000660",orderId:"never"}),{...range,market:"KR",symbol:"000660"});
  assert.equal(send({...range,symbol:"998"}),null);
  assert.equal(send({...range,from:"2024-02-30"}),null);
  assert.equal(send({...range,to:"2024-02-10"}),null);
  const link={type:"navigate",market:"US",symbol:"BRK.B",page:"markets"};
  assert.deepEqual(send({...link,orderId:"other",action:"halt"}),link);
  for (const change of [{symbol:"../"},{market:undefined},{market:"EU"},{page:"__proto__"},{page:"account"}])
    assert.equal(send({...link,...change}),null);
});

test("the shipped frame accepts native home and A/B/C messages, preserves stock and dates and never posts the token back",async t=>{
  const session={base:"https://example.invalid",token:"fixture-secret"};
  const frame=session.base+"/performance-frame.html";
  const data={mode:"paper",canManageStrategy:true,asOf:"2026-12-20T11:00:00Z",orders:[{id:"private-order"}]};
  const period={from:"2026-12-10",to:"2026-12-19",market:"US",symbol:"AAPL"};
  const host={getBoundingClientRect:()=>({height:411.1})};
  let deliver,resize,options,refresh=0,unauthenticated=false;
  const events=[];
  const bridge={
    addEventListener(type,listener){assert.equal(type,"message");deliver=listener;},
    postMessage(text){
      assert.doesNotMatch(text,/fixture-secret|private-order/);
      events.push(performanceMessage(session.base,frame,text));
    },
  };
  const env={
    window:{chrome:{webview:bridge}},
    document:{documentElement:{dataset:{}},getElementById:()=>host},
    ResizeObserver:class {constructor(fn){resize=fn;}observe(root){assert.equal(root,host);}},
  };
  for(const [key,value] of Object.entries(env)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>old?Object.defineProperty(globalThis,key,old):Reflect.deleteProperty(globalThis,key));
  }
  t.mock.method(globalThis,"setTimeout",()=>0);
  t.mock.method(globalThis,"setInterval",()=>0);
  t.mock.method(globalThis,"fetch",async(path,init)=>{
    assert.equal(path,"/api/performance");
    assert.equal(init.headers.Authorization,"Bearer "+session.token);
    assert.equal(init.redirect,"error");
    return {status:unauthenticated?401:200,ok:!unauthenticated,json:async()=>({days:[]})};
  });
  t.mock.method(performanceView,"open",view=>{options=view;});
  t.mock.method(performanceView,"home",(root,snapshot,view)=>{assert.equal(snapshot.mode,data.mode);options={...view,tab:"home"};});
  t.mock.method(performanceView,"refresh",()=>{refresh++;});
  for(const [tab,webTab] of [["home","home"],["overview","portfolio"],["compare","compare"],["calendar","profitCalendar"]]){
    await import("../../web/performance-frame.js?native="+tab);
    assert.deepEqual(events.shift(),{type:"ready",reuse:true});
    const message=performanceInit(session,data,tab,tab==="compare",{...period,orderId:"private-order"});
    assert.doesNotMatch(message,/private-order/);
    deliver({data:message});
    assert.equal(options.tab,webTab);
    assert.equal(options.owner,true);
    assert.equal(document.documentElement.dataset.theme,tab==="compare"?"light":"dark");
    assert.deepEqual(options.initial,{from:period.from,to:period.to});
    assert.deepEqual(options.focus,tab==="home"?null:{market:"US",symbol:"AAPL"});
    resize();
    assert.deepEqual(events.shift(),{type:"height",height:414});
    options.range(period);
    assert.deepEqual(events.shift(),{type:"range",...period});
    options.navigate("portfolio",{market:"US",symbol:"AAPL"});
    assert.deepEqual(events.shift(),{type:"navigate",page:"overview",market:"US",symbol:"AAPL"});
    assert.deepEqual(await options.request(),{days:[]});
    deliver({data:'{"type":"refresh"}'});
  }
  assert.equal(refresh,4);
  const old=options;
  deliver({data:'{"type":"pause"}'});
  deliver({data:'{"type":"refresh"}'});
  assert.equal(refresh,4);
  deliver({data:performanceInit(session,data,"overview",false,{},35)});
  assert.notEqual(options,old);
  assert.equal(options.tab,"portfolio");
  assert.equal(options.focus.symbol,"");
  const late=JSON.stringify({type:"navigate",page:"compare",viewId:34});
  assert.equal(performanceMessage(session.base,frame,late,35),null);
  assert.equal(performanceMessage(session.base,frame,late,34).page,"compare");
  assert.deepEqual(events.shift(),{type:"height",height:414});
  unauthenticated=true;
  await assert.rejects(options.request());
  assert.deepEqual(events,[{type:"expired"}]);
});
