import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {inDatabase,skip} from './support/ontology.ts';

test('graph owner rank is a paid, guarded permutation with metadata-only receipts and no retries',{skip},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rank-paper-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  process.env.APP_MODE='paper';
  process.env.DATA_DIR=dir;
  await writeFile(join(dir,'credentials.json'),JSON.stringify({mode:'paper',kis:{account:'test',product:'fixture'},
    openai:{apiKey:'test-no-network',model:'rank-fixture'}}));
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original});
  const question='never-persist-question';
  const rows=['F1','F2'].map(id=>({id,subject:'NVDA',label:'체결',value:'never-persist-value',unit:'주',group:'outcome',
    privatePath:'never-transmit'}));
  const events:string[]=[];
  const guard=async()=>{events.push('guard');return true};
  let input='',answer:unknown={ordered:['F2','F1']},missing=false,networkError=false;
  globalThis.fetch=async(url,req)=>{
    events.push('send');
    assert.equal(String(url),'https://api.openai.com/v1/responses');
    const body=JSON.parse(String(req?.body));
    assert(!body.tools&&!body.store);
    input=body.input;
    assert(!input.includes('never-transmit'));
    if(networkError)throw Error('never-persist-error-body');
    return Response.json({status:'completed',model:body.model,
      usage:missing?null:{input_tokens:500,input_tokens_details:{cached_tokens:10},output_tokens:20},
      output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(answer)}]}]});
  };
  const {graphModel,graphEmbedding}=await import('../src/graph-model.ts');
  const {setBudget}=await import('../src/quality-budget.ts');
  await inDatabase(async db=>{
    const execute=()=>graphModel('ax_read',question,rows,guard);
    await assert.rejects(execute(),/단가/);
    await db.query(`INSERT INTO ai_roles(role,model) VALUES('report','rank-report');
       INSERT INTO ai_prices(model,input_per_m,cached_per_m,output_per_m)
       VALUES('rank-fixture',1,0.5,2),('rank-report',1,0,3)`);
    await setBudget('supervisor',{limitUsd:2,policy:'block',expectedRevision:0});
    await assert.rejects(graphModel('ax_read',question,rows,async()=>false),/권한/);
    assert.deepEqual(events,[]);
    const result=await execute();
    assert.deepEqual(events,['guard','send']);
    assert.deepEqual(result.ordered,['F2','F1']);
    assert.equal(result.inputHash,createHash('sha256').update(input).digest('hex'));
    assert.equal(result.model,'rank-fixture');
    const receipt=(await db.query(`SELECT c.ok,c.cost_usd,t.meta,r.state FROM ai_calls c
      JOIN ai_traces t ON t.id=c.trace_id JOIN ai_cost_reservations r ON t.meta->>'requestId'=r.request_id
      WHERE c.id=$1 AND c.role='supervisor' AND c.task='ax_read'`,[result.callId])).rows[0];
    assert.equal(receipt.state,'settled');assert(receipt.ok&&Number(receipt.cost_usd)>0);
    assert.equal(receipt.meta.inputHash,result.inputHash);
    const preview=await graphModel('portfolio_report',question,rows,guard);
    assert.equal(preview.model,'rank-report');
    assert.equal((await db.query("SELECT FROM ai_calls WHERE id=$1 AND role='report'",[preview.callId])).rowCount,1);
    for(answer of [{ordered:['F1']},{ordered:['F1','F1']},{ordered:['F1','F3']},
      {ordered:['F1','F2'],text:'never-persist-new-value'}])await assert.rejects(execute(),/정렬 응답/);
    answer={ordered:['F1','F2']};missing=true;
    await assert.rejects(execute(),/정렬 응답/);
    networkError=true;
    await assert.rejects(execute(),/정렬 응답/);
    assert.equal(events.filter(x=>x==='send').length,8);
    assert.equal((await db.query("SELECT FROM ai_cost_reservations WHERE state='held'")).rowCount,2);
    assert.equal((await db.query('SELECT FROM ai_payloads')).rowCount,0);
    for(const table of ['ai_calls','ai_traces','ai_spans','prompt_versions'])
      assert(!JSON.stringify((await db.query('SELECT * FROM '+table)).rows).includes('never-persist'));
    await setBudget('supervisor',{limitUsd:0.0001,policy:'block',expectedRevision:1});
    await assert.rejects(execute(),/한도/);
    assert.equal(events.filter(x=>x==='send').length,8);
    const embed=()=>graphEmbedding(question,guard);
    await assert.rejects(embed(),/단가/);
    let embedSends=0;
    const vector=[1,...Array(1535).fill(0)];
    globalThis.fetch=async(url,req)=>{
      embedSends++;
      assert.equal(String(url),'https://api.openai.com/v1/embeddings');
      assert.deepEqual(JSON.parse(String(req?.body)),{model:'text-embedding-3-small',input:question,dimensions:1536});
      return Response.json({usage:{prompt_tokens:40},data:[{index:0,embedding:vector}]});
    };
    await db.query("INSERT INTO ai_prices(model,input_per_m,cached_per_m,output_per_m) VALUES('text-embedding-3-small',1,0,0)");
    await setBudget('knowledge',{limitUsd:1,policy:'block',expectedRevision:0});
    await assert.rejects(graphEmbedding(question,async()=>false),/권한/);
    assert.equal(embedSends,0);
    assert.deepEqual(await embed(),vector);
    vector.pop();
    await assert.rejects(embed(),/임베딩 응답/);
    assert.equal(embedSends,2);
    assert.equal((await db.query("SELECT FROM ai_calls WHERE role='knowledge' AND task='kb_query' AND ok")).rowCount,1);
    assert.equal((await db.query('SELECT FROM ai_payloads')).rowCount,0);
    assert(!JSON.stringify((await db.query('SELECT * FROM ai_traces')).rows).includes(question));
  });
});
