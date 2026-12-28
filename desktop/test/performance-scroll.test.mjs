import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {performanceMessage} from "../src/performance-bridge.ts";
import {performanceScrollScript,performanceScrollTarget} from "../src/performance-scroll.ts";

const base="https://fixture.invalid";
const pathname="/performance-frame.html";
const receive=(data,view=1,url=base+pathname)=>performanceMessage(base,url,JSON.stringify(data),view);

function frame() {
  const window=new EventTarget();
  const doc={scrollHeight:1500,clientHeight:1500,scrollTop:0};
  const sent=[];
  window.chrome={webview:{postMessage:text=>sent.push(JSON.parse(text))}};
  function attach(viewId,path=pathname) {
    runInNewContext(performanceScrollScript(viewId),{window,document:{scrollingElement:doc},location:{pathname:path},AbortController});
  }
  function dispatch(props) {
    const e=Object.assign(new Event(props.key?"keydown":"wheel",{cancelable:true}),{deltaX:0,deltaMode:0},props);
    window.dispatchEvent(e);
    return e.defaultPrevented;
  }
  return {window,doc,attach,dispatch,sent};
}

test("vertical wheel from a reused performance chart reaches the last row and returns to the top",()=>{
  const {attach,dispatch,sent}=frame();
  attach(1);
  attach(2);
  const bounds={viewport:510.5,content:1804};
  let y=0;
  for(let i=0;i<16;i++) {
    assert.equal(dispatch({deltaY:100}),true);
    assert.equal(sent.length,1);
    const event=receive(sent.shift(),2);
    assert.equal(event.step,100);
    y=performanceScrollTarget(y,bounds,event.step);
  }
  assert.equal(y,1293.5);
  for(const [input,step] of [[{deltaY:-3,deltaMode:1},-48],[{deltaY:-0.25},-0.25],
    [{deltaY:1,deltaMode:2},"PageDown"],[{key:"PageUp"},"PageUp"],[{key:"End"},"End"],[{key:"Home"},"Home"]]) {
    assert.ok(dispatch(input));
    assert.deepEqual(sent.shift(),{type:"scroll",viewId:2,step});
    y=performanceScrollTarget(y,bounds,step);
  }
  assert.equal(y,0);
  assert.equal(performanceScrollTarget(0,bounds,-12),0);
  assert.equal(performanceScrollTarget(420,{...bounds,content:380},110),0);
  assert.equal(performanceScrollTarget(420,{...bounds,content:600},-20),69.5);
});

test("wheel bridge leaves horizontal tables, zoom, controls, chart keys and inner scrolling alone",()=>{
  const {window,doc,attach,dispatch,sent}=frame();
  attach(1,"/other.html");
  assert.equal(dispatch({deltaY:100}),false);
  window.addEventListener("keydown",e=>{if(e.key==="Home")e.preventDefault();});
  attach(1);
  for(const e of [{deltaY:100,ctrlKey:true},{deltaY:100,shiftKey:true},{deltaX:40,deltaY:3},{key:"ArrowLeft"}])
    assert.equal(dispatch(e),false);
  dispatch({key:"Home"});
  window.closest=()=>true;
  assert.equal(dispatch({deltaY:120}),false);
  delete window.closest;
  doc.scrollHeight=2000;
  assert.equal(dispatch({deltaY:100}),false);
  doc.scrollTop=500;
  assert.equal(dispatch({deltaY:-100}),false);
  assert.equal(sent.length,0);
  assert.ok(dispatch({deltaY:3000}));
  assert.deepEqual(sent.shift(),{type:"scroll",viewId:1,step:1200});
});

test("only bounded scroll gestures from the current frame are accepted",()=>{
  const ok={type:"scroll",viewId:1,step:100};
  assert.deepEqual(receive({...ok,page:"orders",token:"ignore"}),ok);
  assert.equal(receive(ok,2),null);
  assert.equal(receive(ok,1,base+pathname+"?extra"),null);
  for(const step of [null,{},0,1201,-1201,"100","ArrowLeft","navigate"])
    assert.equal(receive({...ok,step}),null);
  assert.equal(performanceMessage(base,base+pathname,JSON.stringify(ok)).viewId,1);
  assert.equal(performanceMessage(base,base+pathname,'{"type":"scroll","step":1}'),null);
  assert.throws(()=>performanceScrollScript("1);location.reload()"));
});
