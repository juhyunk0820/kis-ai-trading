import {test} from 'node:test';
import assert from 'node:assert/strict';
import {grantPlan,approveGrant,claimGrant} from '../src/quality-grants.ts';
import {mode} from '../src/config.ts';

test('실험 승인 범위와 모델·금액·호출 횟수는 서버가 제한한다',async()=>{
  const d={scope:'report',models:['current','candidate'],maxUsd:1};
  assert.equal(grantPlan(d).maxCalls,12);
  assert.equal(grantPlan({...d,scope:'ax'}).maxCalls,56);
  assert.equal(grantPlan({...d,scope:'smoke',models:['current']}).maxCalls,1);
  for(const override of [{scope:'preopen'},{models:['a','a']},{scope:'smoke'},{maxUsd:0},{maxUsd:NaN},{scope:'toString'}])
    assert.throws(()=>grantPlan({...d,...override}));
  if(mode!=='paper'){
    await assert.rejects(approveGrant(d),/모의 환경/);
    await assert.rejects(claimGrant('bogus'),/모의 환경/);
  }
});
