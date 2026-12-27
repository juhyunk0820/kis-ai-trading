import {test} from 'node:test';
import assert from 'node:assert/strict';
import {skip,inDatabase} from './support/ontology.ts';
import {graphApi} from '../src/graph-api.ts';

const owner={token:'fixture-owner-token',owner:()=>true};
const question={requestId:'api-read-00001',market:'US',question:'합성 계좌의 포트폴리오 예수금'};
const preview={requestId:'api-preview-00001',market:'US',kind:'portfolio'};

test('graph and preview endpoints require an owner, reject wrong methods and can roll back independently',async()=>{
  for(const path of ['graph','preview'] as const){
    for(const method of ['POST','GET']){
      assert.equal((await graphApi(path,method,{}, {...owner,owner:()=>false})).status,403);
      assert.equal((await graphApi(path,method,{}, {...owner,token:''})).status,403);
    }
    assert.equal((await graphApi(path,'PUT',{},owner)).status,405);
  }
  assert.equal((await graphApi('preview','GET',{},owner)).status,405);
  let checks=0;
  assert.equal((await graphApi('graph','GET',{}, {...owner,owner:()=>++checks===1})).status,403);
  const get=async()=>{
    const r=await graphApi('graph','GET',{},owner);
    assert.equal(r.status,200);
    assert('read' in r.body);
    assert.equal(r.body.paid,false);
    assert.equal(r.body.embedding,false);
    assert(Array.isArray(r.body.comparison.rows));
    return [r.body.read,r.body.preview];
  };
  const saved={OWNER_GRAPH_READ:process.env.OWNER_GRAPH_READ,OWNER_GRAPH_PREVIEW:process.env.OWNER_GRAPH_PREVIEW,
    ONTOLOGY_DISABLED:process.env.ONTOLOGY_DISABLED};
  try{
    process.env.ONTOLOGY_DISABLED='0';
    process.env.OWNER_GRAPH_READ='1';
    process.env.OWNER_GRAPH_PREVIEW='0';
    assert.deepEqual(await get(),[true,false]);
    assert.deepEqual((await graphApi('preview','POST',preview,owner)).body,{status:'denied',reason:'현재 오너 권한으로 확인할 수 없습니다.'});
    process.env.OWNER_GRAPH_READ='0';
    assert.equal((await graphApi('graph','GET',{},owner)).status,403);
    process.env.OWNER_GRAPH_PREVIEW='1';
    assert.deepEqual(await get(),[false,true]);
    const disabled=await graphApi('graph','POST',question,owner);
    assert('status' in disabled.body&&disabled.body.status==='denied');
    process.env.ONTOLOGY_DISABLED='1';
    assert.equal((await graphApi('preview','POST',preview,owner)).status,403);
  }finally{
    for(const [key,value] of Object.entries(saved)){
      if(value===undefined)delete process.env[key];
      else process.env[key]=value;
    }
  }
});

test('graph POST, preview, proof recheck and expiry never execute actions or publish a report',{skip},()=>inDatabase(async db=>{
  const submit=(path:'graph'|'preview',input:Record<string,unknown>,session=owner)=>graphApi(path,'POST',input,session);
  const disallowed=await submit('graph',{...question,mode:'ax_answer',order:'NVDA'});
  assert('status' in disallowed.body&&disallowed.body.status==='clarify');
  const invalid=await submit('preview',{...preview,useModel:'false'});
  assert('status' in invalid.body&&invalid.body.status==='clarify');
  assert.equal((await db.query('SELECT FROM ax_evidence_runs')).rowCount,0);
  await db.query("INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings) VALUES(now()-interval '1 day',481201,481201,1450,'[]')");
  for(const [path,input] of [['graph',question],['preview',preview]] as const){
    const response=await submit(path,input);
    assert.equal(response.status,200);
    const body=response.body;
    assert('status' in body&&body.status==='ready',JSON.stringify(body));
    assert.equal(body.preview,path==='preview');
    assert(body.facts.some(f=>f.field==='nav'&&f.value===481201));
    assert(body.claims.length>0&&body.claims.every(c=>c.factIds.length>0&&
      c.factIds.every(id=>body.facts.some(f=>f.id===id))));
    const rechecked=await submit(path,{...input,recheck:true});
    assert('status' in rechecked.body&&rechecked.body.status==='ready');
    assert.equal(rechecked.body.proof,body.proof);
    assert.equal(rechecked.body.asOf,body.asOf);
    const otherSession=await submit(path,{...input,recheck:true},{...owner,token:'another-owner-session'});
    assert('status' in otherSession.body&&otherSession.body.status==='denied');
    assert.equal((await submit(path,{...input,market:'KR'})).status,409);
    let calls=0;
    const expired=await submit(path,{...input,recheck:true},{...owner,owner:()=>++calls<=2});
    assert.equal(expired.status,403);
    assert.doesNotMatch(JSON.stringify(expired.body),/481201|481,201|proof|facts/);
  }
  const blocked=await submit('graph',{...question,requestId:'api-forbidden-01',question:'NVDA 1주 매수해줘.'});
  assert('status' in blocked.body&&blocked.body.status==='denied');
  await db.query('UPDATE valuations SET nav=491202');
  const changed=await submit('graph',{...question,recheck:true});
  assert('status' in changed.body&&changed.body.status==='denied');
  assert.doesNotMatch(JSON.stringify(changed.body),/481201|491202/);
  assert.equal((await db.query("SELECT FROM ax_evidence_runs WHERE status='done'")).rowCount,2);
  for(const table of ['ax_evidence_runs','ax_evidence_facts','ax_evidence_claims']){
    const metadata=await db.query('SELECT * FROM '+table);
    assert(metadata.rows.length>0);
    assert(!JSON.stringify(metadata.rows).includes(question.question));
    assert(!JSON.stringify(metadata.rows).includes(owner.token));
  }
  for(const table of ['reports','orders','chat_actions','chat_messages','ai_calls','ai_payloads']){
    assert.equal((await db.query('SELECT FROM '+table)).rowCount,0,table);
  }
}));
