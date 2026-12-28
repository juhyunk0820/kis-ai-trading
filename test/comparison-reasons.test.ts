import {inDatabase,skip} from './support/ontology.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {missingReason} from '../src/comparison-reasons.ts';

test('실행과 원본이 모두 없을 때 해당 거래일의 확인된 증빙만 표시한다',{skip},()=>inDatabase(async c=>{
  const now=new Date('2026-12-09T22:00Z');
  const us=()=>missingReason(c,'US','2026-12-08',now);
  const kr=()=>missingReason(c,'KR','2026-12-08',now);
  assert.equal(await us(),null);
  await c.query(`INSERT INTO activity(action,detail,as_of) VALUES
    ('worker.pause','fixture','2026-12-07T23:00Z'),('worker.resume','fixture','2026-12-08T14:45Z')`);
  // Opening recovery continues for 30 minutes on paper accounts.
  assert.equal(await us(),null);
  assert.equal(await kr(),'자율 주문 일시중지 기록');
  assert.equal(await missingReason(c,'US','2026-12-06',now),null);
  const screen=async(at:string,stage:string,message:string)=>c.query(`
    INSERT INTO ontology_screens(market,trading_day,first_at,last_at,fingerprint,stage,message,items)
    VALUES ('US','2026-12-08',$1,$1,$2,$3,$4,'[]')`,[at,at,stage,message]);
  await screen('2026-12-08T13:30Z','failed','선별 자료 확인 실패');
  assert.equal(await us(),null);
  await screen('2026-12-08T14:01Z','waiting','일봉 자료와 설정 조건을 만족하는 후보가 없습니다.');
  assert.match((await us())!,/후보 없음/);
  await screen('2026-12-08T14:05Z','waiting','최근 30분 이내의 계좌 잔고를 기다리고 있습니다.');
  assert.match((await us())!,/잔고 확인 대기/);
  await screen('2026-12-08T14:08Z','failed','구매력 조회 실패');
  assert.equal(await us(),'구매력 조회 실패');
  assert.equal(await missingReason(c,'US','2026-12-08',new Date('2026-12-08T19:00Z')),null);
  const state=(key:string,at:string,value:unknown)=>c.query(`
    INSERT INTO worker_state(key,value,updated_at) VALUES ($1,$2,$3)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,[key,value,at]);
  const failure={day:'2026-12-08',ok:false,stage:'decision',budgetBlocked:true};
  await state('decision-US','2026-12-10T14:15Z',failure);
  assert.equal(await us(),'구매력 조회 실패');
  await state('decision-US','2026-12-08T14:15Z',{...failure,day:'2026-12-09'});
  assert.equal(await us(),'구매력 조회 실패');
  await state('decision-US','2026-12-08T14:15Z',failure);
  assert.match((await us())!,/예산 한도/);
  await state('plan-US-2026-12-08','2026-12-08T14:16Z',{});
  assert.equal(await us(),null);
  await state('planning-KR','2026-12-07T23:40Z',{day:'2026-12-08',stage:'failed',failedStage:'model'});
  assert.equal(await kr(),'모델 판단 또는 계획 확정 실패');
  await c.query(`INSERT INTO ai_traces(id,name,subject,started_at,ended_at,ok,error)
    VALUES ('tr_'||repeat('a',32),'preopen.plan','plan:US:2026-12-09','2026-12-09T14:02Z','2026-12-09T14:03Z',false,'민감한 오류')`);
  assert.equal(await missingReason(c,'US','2026-12-09',now),'장전 판단 처리 실패 기록');
  await state('trading-US','2026-12-09T14:05Z',{day:'2026-12-09',ok:true});
  assert.equal(await missingReason(c,'US','2026-12-09',now),null);
}));
