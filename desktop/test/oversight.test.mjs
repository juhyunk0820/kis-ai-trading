import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const source=read('../../web/oversight.js');
const desktop=read('../src/Oversight.tsx');
const base={asOf:'2026-12-28T15:05:00Z',
  performance:[{state:'pending',label:'순손익',value:'미산정',note:'비용 미확인'}],
  risk:[{state:'warning',label:'발행사 집중도',value:'32%',note:'<unsafe>'}],
  coverage:[{state:'ok',label:'원본',value:'1 / 1',note:'회차 확인'}],
  unresolved:null};
const next=()=>new Promise(r=>setImmediate(r));
function panel(fetch){
  const root={isConnected:true},calls=[];
  const request=(...args)=>{calls.push(args);return fetch();};
  const view=runInNewContext(source+';oversightView',{request,esc:x=>String(x).replaceAll('<','&lt;')});
  view.mount(root);
  const click=async action=>{root.onclick({target:{closest:()=>({dataset:{oversight:action}})}});await next();};
  return {root,calls,click};
}
test('오너가 연 경우에만 조회하고 손익·위험·판단 원본과 대사 상태를 구별한다',async()=>{
  let data=base;
  const {root,calls,click}=panel(async()=>data);
  assert.equal(calls.length,0);
  await click('open');
  assert.deepEqual(calls,[['/api/ai/quality/oversight']]);
  assert.match(root.innerHTML,/2026-12-29 00:05:00 KST/);
  for(const x of ['마감 평가 검증본','현재 저장된 계좌','비용 미확인','발행사 집중도','회차 확인','조회 실패'])assert(root.innerHTML.includes(x));
  assert.doesNotMatch(root.innerHTML,/내역이 없습니다|<unsafe>/);
  data={...base,unresolved:[]};await click('refresh');
  assert.match(root.innerHTML,/미해결 대사 내역이 없습니다/);
  assert.doesNotMatch(root.innerHTML,/목록 조회 실패/);
  data={...base,unresolved:[{id:'o1',market:'US',symbol:'NVDA',status:'partial',note:'부분 체결 후 미확인'}]};
  await click('refresh');
  assert.match(root.innerHTML,/미국 · NVDA/);
  assert.match(root.innerHTML,/부분 체결 후 미확인/);
  await click('close');
  assert.doesNotMatch(root.innerHTML,/NVDA/);
});
test('지연된 이전 응답과 만료된 자료를 폐기하고 장애를 정상 상태로 오인하지 않는다',async()=>{
  let resolve;
  const {root,click,calls}=panel(()=>new Promise(r=>{resolve=r;}));
  await click('open');await click('refresh');
  assert.equal(calls.length,1);
  await click('close');resolve(base);await next();
  assert.doesNotMatch(root.innerHTML,/비용 미확인/);
  for(const fetch of [async()=>{throw Error('연결 만료');},async()=>({...base,unresolved:undefined})]){
    const failed=panel(fetch);await failed.click('open');
    assert.match(failed.root.innerHTML,/점검 조회 실패/);
    assert.doesNotMatch(failed.root.innerHTML,/대사 내역이 없습니다/);
  }
});
test('AI 운영의 자동 점검에 읽기 전용으로 연결한다',()=>{
  assert.match(read('../../web/quality.js'),/tab==="jobs"&&typeof oversightView/);
  assert.match(read('../src/Quality.tsx'),/tab==="jobs"&&<Oversight/);
  assert.match(desktop,/mine!==generation.current/);
  for(const ui of [source,desktop]){
    assert.match(ui,/\/api\/ai\/quality\/oversight/);
    assert.doesNotMatch(ui,/\/api\/(orders|ax|report|strategy)|POST|PUT|DELETE/);
  }
});
