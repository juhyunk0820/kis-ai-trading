import {inDatabase,skip} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {supervise,supervisorTools} from '../src/ax-supervisor.ts';
import {runTool,axTools} from '../src/ax-registry.ts';
import {parseRef} from '../src/semantic/refs.ts';
import {ontologyToolName} from '../src/ontology-ax.ts';

const q={market:'US',day:'2025-03-14',symbol:'AAPL'};
const ctx={owner:true,ownerChat:true,mode:'fixture' as const,now:()=>new Date()};
test('decision_history is exclusive to an authenticated interactive owner turn',async()=>{
  assert.equal(parseRef('decision:plan-US-2025-03-14:S1'),null);
  assert(!axTools({owner:true}).some(t=>t.name===ontologyToolName));
  assert(!supervisorTools(ctx,false).some(t=>t.name===ontologyToolName));
  assert(supervisorTools(ctx,false,true).some(t=>t.name===ontologyToolName));
  assert(!supervisorTools(ctx,false,true).some(t=>t.name.startsWith('card_')));
  assert(supervisorTools(ctx,true).some(t=>t.name===ontologyToolName));
  for(const options of [{owner:false},{ownerChat:false},{strictReplay:true},{mode:'live' as const}])
    assert.match(JSON.stringify(await runTool(ontologyToolName,q,{...ctx,...options})),/error/);
  assert.match(JSON.stringify(await runTool(ontologyToolName,{...q,ref:'decision:plan-KR-2025-03-14:S1'},ctx)),/error/);
});
test('decision and symbol search evidence plus follow-ups cannot enter searchable history',{skip},()=>inDatabase(async db=>{
  const marker='plan-US-'+q.day;
  await db.query('INSERT INTO worker_state(key,value) VALUES($1,$2)',[marker,{}]);
  const response=await runTool(ontologyToolName,q,ctx);
  assert.match(JSON.stringify(response),/"capture":"missing"/);
  for(const [name,args] of [[ontologyToolName,q],['knowledge_search',{symbol:'AAPL',query:'기업'}]] as const){
    await db.query("INSERT INTO chat_threads(id,title) VALUES($1,'test')",[name]);
    const messageId=(await db.query(`INSERT INTO chat_messages(thread_id,question,answer,status,sources)
       VALUES($1,'question','','pending','[]') RETURNING id`,[name])).rows[0].id;
    let count=0;
    await supervise({model:'mock',apiKey:'mock'},'ax_answer',{},'',{},{messageId,threadId:name},async()=>{
      if(!count++)return Response.json({status:'completed',output:[
        {type:'function_call',call_id:'mock',name,arguments:JSON.stringify(args)}]});
      return Response.json({status:'completed',output:[
        {type:'message',content:[{type:'output_text',text:'{"answer":"private","evidence":[]}'}]}]});
    });
    assert.equal(count,2);
    await db.query("UPDATE chat_messages SET status='answered' WHERE id=$1",[messageId]);
    await db.query("INSERT INTO chat_messages(thread_id,question,answer,sources) VALUES($1,'followup','private','[]')",[name]);
    assert.equal((await db.query('SELECT id FROM ax_searchable_chat WHERE thread_id=$1',[name])).rowCount,0);
  }
}));
