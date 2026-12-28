import test from 'node:test';
import assert from 'node:assert/strict';
import {groups,ownerIds,integratedGroups,integratedOwnerIds,integratedTabs,selectFocus,forSession,inquiry,type Focus} from '../web/desk-core.js';

test('AX 초안은 하나의 참조만 전달하고 승인·모델 호출 상태를 상속하지 않는다',()=>{
  const x={market:'US' as const,day:'2026-12-28',symbol:'AMD',decisionRef:'decision:plan-US-2026-12-28:S1',candidateId:'D',orderId:'O',useModel:true,semantic:true};
  assert.deepEqual(inquiry(x),{market:'US',day:x.day,symbol:'AMD',decision:'order:O'});
  assert.equal(inquiry({...x,orderId:undefined}).decision,x.decisionRef);
  assert.equal(inquiry({...x,orderId:undefined,decisionRef:undefined}).decision,'candidate:D');
  assert.deepEqual(inquiry({market:'US',day:x.day}),{market:'US',day:x.day,symbol:''});
});

test('운용 메뉴 8개가 모든 기존 기능과 공지·점검에 고유 경로를 제공한다',()=>{
  const ids=groups.flatMap(([,keys])=>keys);
  assert.equal(groups.length,8);
  assert.equal(new Set(ids).size,20);
  assert.equal(ids.length,20);
  assert.deepEqual(ids.filter(x=>!ownerIds.includes(x)).sort(),
    ['account','assets','ax','calendar','disclosures','gurus','home','journal','markets','notices','portfolio']);
});
test('다른 주문이나 회차에 이전 근거, 원문, 승인 정보를 전달하지 않는다',()=>{
  const a:Focus={market:'US',day:'2026-12-28',symbol:'AMD',decisionRef:'decision:1',orderId:'one'};
  assert.equal(forSession(a,'US',a.day),a);
  const input={market:a.market,day:a.day,symbol:a.symbol,orderId:'two',password:'x',approved:true};
  assert.deepEqual(selectFocus(a,input),{market:'US',day:a.day,symbol:'AMD',orderId:'two'});
  assert.deepEqual(forSession(a,'KR',a.day),{market:'KR',day:a.day});
  assert.deepEqual(forSession(a,'US','2026-12-29'),{market:'US',day:'2026-12-29'});
});

test('통합 메뉴가 기존 20개 경로를 보존하고 역할 및 모의 환경별 하위 경로를 구분한다',()=>{
  const old=groups.flatMap(([,ids])=>ids);
  const ids=(owner:boolean,mode:string)=>integratedTabs(owner,mode).flatMap(([,keys])=>keys);
  const paper=ids(true,'paper');
  assert.deepEqual(integratedGroups.map(([title])=>title),groups.map(([title])=>title));
  assert.equal(paper.length,28);
  assert.equal(new Set(paper).size,28);
  for (const id of old) assert.ok(paper.includes(id),id);
  assert.deepEqual(ids(true,'fixture'),paper.filter(id=>id!=='statements'));
  for (const mode of ['live','unknown']) {
    assert.deepEqual(ids(true,mode),paper.filter(id=>!['evidence','preview','aiPerformance','statements'].includes(id)));
  }
  assert.deepEqual(ids(false,'paper'),paper.filter(id=>!integratedOwnerIds.includes(id)));
  assert.equal(integratedTabs(false,'fixture').filter(([,keys])=>keys.length).length,6);
  assert.deepEqual(integratedTabs(false,'fixture')[4][1],['portfolio','compare','profitCalendar','assets']);
  assert.deepEqual(integratedTabs(false,'fixture')[5][1],['ax','reports']);
});
