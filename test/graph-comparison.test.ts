import test from 'node:test';
import assert from 'node:assert/strict';
import {inDatabase,skip} from './support/ontology.ts';
import {seedShadow} from './support/shadow-fixture.ts';
import {cohortApi} from '../src/comparison-cohorts.ts';
import {readGraph} from '../src/graph-read.ts';

test('종목 성과와 시장 보류를 정확한 판단·전달 자료로 역추적하고 권한과 고정 판본을 재검사한다',{skip},()=>inDatabase(async db=>{
  const day='2026-12-08',market='US',now=new Date(day+'T22:00Z');
  const {marker}=await seedShadow(db,market,day);
  const result=await cohortApi(db,'POST',null,{market,from:day,to:day},now);
  assert('cohort' in result.body);
  const {cohort,performance}=result.body;
  const owner={token:'fixture',owner:()=>true};
  const input={market,day,asOf:performance.asOf,comparisonId:cohort.id,comparisonDigest:performance.digest,
    requestId:'graph-verified-cohort',useModel:false,semantic:false,question:'decision:'+marker+':S1 판단 근거와 장기 성과, 체결 결과'};
  const got=await readGraph(input,false,owner);
  assert(got.status==='ready'&&got.facts,JSON.stringify(got));
  assert(got.facts.some(f=>f.path.join('/')==='decision:'+marker+':S1/cohort:'+cohort.id+'/result:'+performance.digest));
  assert(got.facts.some(f=>f.field==='sentEdition'&&f.path.some(p=>p.startsWith('edition:'))));
  assert(got.facts.some(f=>f.field==='return20'&&String(f.value).includes('대기')));
  assert.equal(got.facts.some(f=>f.field==='filled'),false);
  const hold=await readGraph({...input,requestId:'graph-market-hold',question:'decision:'+marker+':market-sell 판단 근거'},false,owner);
  assert(hold.status==='ready'&&hold.facts?.some(f=>f.field==='reason')&&!hold.facts.some(f=>f.field==='return1'));
  assert.equal((await readGraph({...input,requestId:'graph-wrong-result',comparisonDigest:'1'.repeat(64)},false,owner)).status,'denied');
  assert.equal((await readGraph({...input,requestId:'graph-foreign-id',comparisonId:'ab'},false,owner)).status,'denied');
  assert.equal((await readGraph(input,false,{...owner,owner:()=>false})).status,'denied');
  await db.query("UPDATE ai_payloads SET request=NULL,response=NULL,archived_key='isolated'");
  const archived=await readGraph({...input,requestId:'graph-archived-source'},false,owner);
  assert(archived.status==='ready'&&archived.facts?.some(f=>f.field==='archived'));
  await db.query('UPDATE research SET model_allowed=false');
  assert.equal((await readGraph({...input,recheck:true},false,owner)).status,'denied');
  assert.equal((await db.query('SELECT * FROM orders')).rowCount,0);
  assert.equal((await db.query('SELECT * FROM ai_calls')).rowCount,1);
}));
