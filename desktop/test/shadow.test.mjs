import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../../web/shadow.js',import.meta.url),'utf8');
const desktop=readFileSync(new URL('../src/Shadow.tsx',import.meta.url),'utf8');
const sample={market:'US',day:'2026-11-02',split:'review',marker:'plan-US-2026-11-02',revision:'fixed',available:true};
async function mount(changes={}){
  const calls=[];
  const request=async(path,body)=>{
    calls.push([path,body]);
    if(!body)return {note:'표본 부족',items:[sample,{...sample,available:false,reason:'원본 검증 실패',marker:'unavailable'}]};
    return {...sample,id:'trial',note:'무료 규칙 모사',simulated:true,orders:0,calls:0,costUsd:0,elapsedMs:8,
      counts:{before:0,after:1,changed:1},rows:[{symbol:'<unsafe>',before:'unselected',after:'buy',qtyAfter:1,
        rawBefore:'unselected',rawAfter:'buy',requestedAfter:1,changed:true,extra:1,reason:'추가 근거',check:'환전 확인 대기',levels:[
          {horizon:1,stockPct:1,benchmarkPct:0.5,relativePct:0.5},{horizon:20,stockPct:null,benchmarkPct:null,relativePct:null,reason:'종가 미확인'}]}],
      ...changes};
  };
  const root={isConnected:true};
  const view=runInNewContext(source+';shadowView',{request,esc:s=>String(s).replaceAll('<','&lt;')});
  view.mount(root);
  const next=()=>new Promise(r=>setImmediate(r));
  await next();
  return {root,calls,click:async key=>{root.onclick({target:{closest:()=>({dataset:{shadow:key}})}});await next();}};
}

test('장전 비교는 선택한 회차와 지문만 전송하고 표본 부족과 비율 단위를 구분한다',async()=>{
  const {root,calls,click}=await mount();
  assert.equal(calls.length,1);assert.equal(calls[0][1],undefined);
  assert.match(root.innerHTML,/원본 검증 실패/);
  await click('1');assert.equal(calls.length,1);
  await click('0');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])),['/api/ai/quality/shadow',{marker:sample.marker,revision:'fixed'}]);
  assert.match(root.innerHTML,/미선정 → 매수 1주/);
  assert.match(root.innerHTML,/\+1\.00%/);assert.match(root.innerHTML,/\+0\.50%p/);
  assert.match(root.innerHTML,/종가 미확인/);assert.match(root.innerHTML,/20거래일 판단 보류/);
  assert.doesNotMatch(root.innerHTML,/<unsafe>/);
});
test('제안과 허용 수량, 규칙 차단과 명시적 보류를 구분한다',async()=>{
  const item={symbol:'AMD',rawBefore:'buy',requestedBefore:8,before:'buy',qtyBefore:4,rawAfter:'sell',requestedAfter:2,
    after:'hold',qtyAfter:null,newBlock:'holding',changed:true,extra:1,reason:'모사',levels:[]};
  const {root,click}=await mount({rows:[item]});
  await click('0');
  assert.match(root.innerHTML,/기존 · 원 제안 매수 8주 → 검증 후 매수 4주/);
  assert.match(root.innerHTML,/모사 · 원 제안 매도 2주 → 검증 후 차단 \(보유 수량 초과\)/);
  assert.doesNotMatch(root.innerHTML,/명시 보류/);
  const other=await mount({rows:[{...item,newBlock:null,rawAfter:'hold',requestedAfter:null}]});
  await other.click('0');
  assert.match(other.root.innerHTML,/모사 · 원 제안 명시 보류 → 검증 후 명시 보류/);
});
test('실행 격리와 회차 일치 검사, 화면 이탈 후 응답 폐기',async()=>{
  for(const bad of [{orders:1},{calls:1},{costUsd:0.01},{simulated:false},{split:'holdout'}]){
    const {root,click}=await mount(bad);
    await click('0');
    assert.doesNotMatch(root.innerHTML,/미선정 → 매수/);
    assert.match(root.innerHTML,/확인할 수 없습니다|변경되었습니다/);
  }
  const {root,click}=await mount();
  const p=click('0');root.isConnected=false;await p;
  assert.doesNotMatch(root.innerHTML,/미선정 → 매수/);
  for(const ui of [source,desktop]){
    assert.match(ui,/\/api\/ai\/quality\/shadow/);
    assert.doesNotMatch(ui,/\/api\/(orders|ax|report|strategy)/);
  }
  assert.match(desktop,/mine!==generation.current/);
});
