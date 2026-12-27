import assert from 'node:assert/strict';
import test from 'node:test';
import { automationSession } from '../src/automation-status.ts';
import { automationProgress, type OrderPath } from '../src/automation-progress.ts';

const day = '2026-12-28';
const before = new Date(day+'T14:03Z'), open = new Date(day+'T14:35Z');
const controls = {running:true,liveEnabled:false,mode:'paper'} as const;
const us = (now:Date) => automationSession('US',now);
const scan = {total:40,checked:40,verified:39,buyable:38,checkedAt:before.toISOString()};
const saved = (value:object) => ({key:'plan-US-'+day,updatedAt:before,value:{shortlist:40,power:scan,...value}});
const row:OrderPath = {id:'one',symbol:'TEST',side:'buy',quantity:4,filled:0,receipt:false,directed:false};
const picked = saved({proposedBuys:1,proposedSells:0,picks:1,holdReasons:{buy:'',sell:'보유 주식 없음'}});
const view = (path:Partial<OrderPath>,now=open) =>
  automationProgress('US',us(now),controls,[picked],[{...row,...path}],now);

test('달력을 미확정으로 정정해도 기존 주문 대사를 남기고 새 주문만 중지로 표시한다',()=>{
  const at = new Date('2027-11-18T10:00:00+09:00');
  const session = automationSession('KR',at);
  const present = (path:Partial<OrderPath>) => automationProgress('KR',session,controls,
    [{key:'plan-KR-'+session.day,value:{shortlist:1,picks:1}}],[{...row,...path}],at);
  assert.match(present({}).headline,/거래 일정.*신규 주문 중지/);
  assert.equal(present({status:'uncertain'}).headline,'주문·체결 확인 필요');
  const filled=present({status:'filled',receipt:true,filled:4});
  assert.equal(filled.headline,'체결 완료');
});

test('수동 구매력 조회, 이전 거래일의 오류와 결정을 당일 장전 진행으로 사용하지 않는다',()=>{
  const now = new Date(day+'T13:45Z');
  const s = automationProgress('US',us(now),controls,[
    {key:'us-power',value:{day,...scan}},{key:'planning-US',value:{day:'2026-12-24',stage:'model'}},
    {key:'decision-US',value:{day:'2026-12-24',message:'이전 오류'}},
  ],[],now);
  assert.equal(s.headline,'장전 판단 대기');
  assert.ok(s.steps.every(x=>x.tone==='waiting'));
  assert.doesNotMatch(JSON.stringify(s), /이전 오류|39/);
});

test('자동 구매력 조회의 진행량, 0주와 미확인, GPT 응답 대기·실패를 구분한다',()=>{
  const run = (value:object,at=before) => automationProgress('US',us(before),controls,[
    {key:'planning-US',updatedAt:at,value:{day,shortlist:40,power:scan,...value}},
    {key:'decision-US',updatedAt:before,value:{day,ok:false,message:'OpenAI API 크레딧 대기'}},
  ],[],before);
  const scanning = run({stage:'power',power:{...scan,checked:5,verified:4}});
  assert.equal(scanning.steps[1].tone,'running');
  assert.match(scanning.steps[1].detail,/5\/40/);
  const ai = run({stage:'model'});
  assert.match(ai.steps[1].detail,/0주 1종목 · 미확인 1종목/);
  assert.equal(ai.steps[2].tone,'running');
  assert.doesNotMatch(JSON.stringify(ai),/크레딧/);
  assert.equal(run({stage:'model'},new Date(+before-300000)).tone,'attention');
  assert.match(run({stage:'failed',failedStage:'model'}).steps[2].detail,/크레딧/);
  assert.match(run({stage:'failed',failedStage:'selection',waiting:'조건을 만족하는 후보 없음'}).steps[0].detail,/후보 없음/);
});

test('매수·매도별 모델 보류와 서버의 공통 예산 초과를 구분한다',()=>{
  const held = automationProgress('US',us(open),controls,[saved({proposedBuys:0,proposedSells:0,picks:0,
    holdReasons:{buy:'자료 부족',sell:'매도 대상 없음'}})],[],open);
  assert.match(held.headline,/GPT/);
  assert.deepEqual(held.notes,['매수 보류 · 자료 부족','매도 보류 · 매도 대상 없음']);
  const blocked = automationProgress('US',us(open),controls,[saved({proposedBuys:1,proposedSells:0,picks:0,
    powerReview:{blocked:1,excluded:{budget:1,quantity:0,unknown:0}}})],[],open);
  assert.match(blocked.headline,/서버 검증/);
  assert.match(blocked.notes.join(' '),/공통 예산 초과 1건/);
  assert.doesNotMatch(blocked.notes.join(' '),/매수 보류/);
  assert.match(view({}).notes.join(' '),/매도 보류 · 보유 주식 없음/);
});

test('위임 확인, 거절, 접수, 취소, 부분 체결, 전량 체결과 미확정 결과를 구분한다',()=>{
  assert.match(view({proposal:'pending',reason:'하루 한도 초과'}).notes.join(' '),/오너 확인 대기 · 하루 한도 초과/);
  assert.equal(view({status:'rejected',failure:'KIS TEST'}).headline,'주문 거절');
  assert.notEqual(view({receipt:true,status:'rejected'}).steps.at(-1)?.tone,'done');
  assert.equal(view({status:'sending',updatedAt:open.toISOString()}).headline,'전송 중');
  assert.equal(view({status:'sending',updatedAt:before.toISOString()}).tone,'attention');
  assert.equal(view({receipt:true,status:'open'}).headline,'체결 대기');
  assert.equal(view({receipt:true,status:'partial',filled:2}).headline,'부분 체결');
  assert.equal(view({receipt:true,status:'cancelled',filled:1}).headline,'취소 포함');
  assert.equal(view({receipt:true,status:'filled',filled:4}).headline,'체결 완료');
  assert.equal(view({status:'uncertain'}).tone,'attention');
  const after = new Date('2026-12-29T06:15:00+09:00');
  assert.equal(us(after).day,day);
  assert.equal(view({receipt:true,status:'open'},after).tone,'attention');
  assert.equal(view({receipt:true,status:'unknown',filled:1},after).tone,'attention');
  assert.equal(view({receipt:true,status:'filled',filled:4},after).tone,'done');
});

test('국내 원화 추정치는 KIS 수량 검사와 구별하고 오너 지시 체결 수량은 합산하지 않는다',()=>{
  const now = new Date(day+'T01:00Z');
  const status = automationProgress('KR',automationSession('KR',now),controls,[
    {key:'plan-KR-'+day,value:{shortlist:3,estimate:{total:3,known:3,buyable:2},picks:1,proposedBuys:1,proposedSells:0}},
  ],[{...row,directed:true,receipt:true,status:'filled',filled:4}],now);
  assert.deepEqual(status.steps.map(s=>s.key),['selection','model','power','order','fill']);
  assert.match(status.steps[0].detail,/추정 2종목/);
  assert.notEqual(status.steps[2].tone,'done');
  assert.equal(status.steps[4].tone,'waiting');
  assert.doesNotMatch(JSON.stringify(status),/4주/);
});
