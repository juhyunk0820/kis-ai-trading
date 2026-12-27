import {inDatabase,skip} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {supervise,toolEvidence} from '../src/ax-supervisor.ts';
import {fingerprint} from '../src/quality-cases.ts';

test('v0.6 baseline: supervisor records only what arrived at the mock model, never sends an action',{skip},()=>inDatabase(async db=>{
  const threadId='graph-baseline-v06';
  const target={market:'US',day:'2025-03-14',symbol:'AAPL'};
  await db.query("INSERT INTO worker_state(key,value) VALUES('plan-US-2025-03-14','{}')");
  await db.query("INSERT INTO chat_threads(id,title) VALUES($1,'isolated')",[threadId]);
  const messageId=(await db.query(`INSERT INTO chat_messages(thread_id,question,answer,status,sources)
    VALUES($1,'baseline','','pending','[]') RETURNING id`,[threadId])).rows[0].id;
  const received:{name:string;digest:string}[]=[];
  let round=0;
  const result=await supervise({model:'mock',apiKey:'mock'},'ax_read',{},'조회 전용',target,
    {threadId,messageId}, async (_,init)=>{
      const body=JSON.parse(String(init?.body));
      assert(!body.tools.some((t:{name:string})=>t.name.startsWith('card_')));
      assert(body.tools.some((t:{name:string})=>t.name==='decision_history'));
      if(++round===1)return Response.json({status:'completed',output:[
        {type:'function_call',call_id:'case1',name:'decision_history',arguments:JSON.stringify(target)}]});
      const tool=body.input.find((t:{type:string})=>t.type==='function_call_output');
      assert.equal(tool.call_id,'case1');
      const record=JSON.parse(tool.output);
      assert.equal(record.result.capture,'missing');
      received.push({name:record.sourceId,digest:fingerprint(record.result)});
      return Response.json({status:'completed',output:[
        {type:'message',content:[{type:'output_text',text:JSON.stringify({answer:'원본 미확인',evidence:[record.sourceId]})}]}]});
    });
  assert.equal(round,2);
  assert.equal(result.card,undefined);
  assert.deepEqual(result.delivered.map(x=>({name:x.id,digest:fingerprint(x.data)})),received);
  assert.equal(received.length,1);
  assert.equal(toolEvidence('T-2',{data:'x'.repeat(12000)}).data,null);
  for(const table of ['orders','chat_actions','reports'])assert.equal((await db.query('SELECT 1 FROM '+table)).rowCount,0);
}));
