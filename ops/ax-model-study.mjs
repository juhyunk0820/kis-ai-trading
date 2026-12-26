// Opt-in only. All tools run against the throwaway database. Only the model
// transport runs inside the paper app so its credential never leaves it.
import { spawnSync } from 'node:child_process';
import { writeFile, open } from 'node:fs/promises';
import { withAxFixture } from './ax-fixture-db.mjs';
import { questions } from './ax-benchmark-fixtures.mjs';
import { askModelWithTools, promptFingerprint, setModelRouting } from '../src/model.ts';

const paid = process.argv[2] === '--confirm-three-questions';
const grant=process.argv[3];
if(paid&&!/^[a-f0-9-]{36}$/.test(grant??''))throw Error('AI 운영 화면에서 합성 3문항 실험을 승인하고 승인 ID를 지정하세요.');
const target = 'AX-study-run.json';
if (paid) await (await open(target,'wx')).close();
// One claim for all three questions. Keep the server's precise timestamp so a
// second CLI cannot close a grant owned by the process that won the claim.
let claim;
const control = `
  import {mode,credentials} from './src/config.ts';
  if(mode!=='paper')throw Error('paper only');
  const {db}=await import('./src/db.ts');
  const [id,action,stamp]=process.argv.slice(1);
  try{
    if(action==='claim'){
      const {openai:key}=await credentials();
      if(!key?.apiKey)throw Error('missing model configuration');
      const {priceRevision}=await import('./src/quality-grants.ts');
      const r=await db.query("UPDATE ax_experiment_grants g SET claimed_at=clock_timestamp() "+
        "WHERE id=$1 AND mode='paper' AND scope='study' AND role='supervisor' AND status='approved' "+
        "AND claimed_at IS NULL AND expires_at>now() AND dataset_rev='study-v1' AND max_calls=18 "+
        "AND models=ARRAY[$2::text] AND price_rev=$3 AND NOT EXISTS "+
        "(SELECT 1 FROM ai_cost_reservations WHERE experiment_id=g.id) RETURNING claimed_at::text",
        [id,key.model,await priceRevision([key.model])]);
      if(!r.rowCount)throw Error('study grant unavailable');
      console.log(r.rows[0].claimed_at);
    }else if(action==='completed'||action==='failed'){
      const r=await db.query("UPDATE ax_experiment_grants SET status=$2 "+
        "WHERE id=$1 AND mode='paper' AND scope='study' AND status='approved' AND claimed_at=$3::timestamptz",
        [id,action,stamp]);
      if(!r.rowCount)throw Error('study grant already closed');
    }
  }finally{await db.end();}
`;
function transition(action){
  const r=spawnSync('docker',['exec','kis-ai-production-paper-app-1','node','--input-type=module','-e',control,grant,action,claim??''],
    {windowsHide:true,encoding:'utf8',timeout:20000});
  if(r.status!==0)throw Error(action==='claim'?'이미 사용했거나 유효하지 않은 실험 승인입니다.':'실험 종료 기록을 확인하세요.');
  return r.stdout.trim();
}
const bridge = `
  import { credentials,mode } from './src/config.ts';
  if(mode!=='paper')throw Error('paper only');
  const {openai:key}=await credentials();
  if(!key?.apiKey)throw Error('missing model configuration');
  let raw=''; process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin) raw+=chunk;
  const body=JSON.parse(raw);
  const {reserveCost,settleCost}=await import('./src/quality-budget.ts');
  const {db}=await import('./src/db.ts');
  const {priceRevision}=await import('./src/quality-grants.ts');
  const experimentId=process.argv[1],requestId=crypto.randomUUID();
  const r=await db.query("SELECT price_rev FROM ax_experiment_grants WHERE id=$1 AND scope='study' AND status='approved' AND mode='paper' AND models=ARRAY[$2::text] AND claimed_at=$3::timestamptz AND expires_at>now()",[experimentId,key.model,process.argv[2]]);
  if(!r.rowCount||r.rows[0].price_rev!==await priceRevision([key.model]))throw Error('study approval required');
  const request=JSON.stringify({...body,model:key.model,store:false,max_output_tokens:1800});
  await reserveCost({role:'supervisor',model:key.model,requestId,inputUpper:Buffer.byteLength(request)+1024,outputUpper:1800,experimentId});
  let usage=null;
  try{
  const res=await fetch('https://api.openai.com/v1/responses',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(75000),
    headers:{Authorization:'Bearer '+key.apiKey,'Content-Type':'application/json'},
    body:request
  });
  const json=await res.json();
  if(json.usage)usage={inputTokens:json.usage.input_tokens,outputTokens:json.usage.output_tokens,cachedTokens:json.usage.input_tokens_details?.cached_tokens};
  console.log(JSON.stringify({model:key.model,status:res.status,body:res.ok?
    {output:json.output,status:json.status,usage:json.usage,service_tier:json.service_tier,model:json.model}:
    {error:{code:json.error?.code}}}));
  }finally{await settleCost(requestId,usage);await db.end();}
`;
const schema={type:'object',properties:{answer:{type:'string'},evidence:{type:'array',items:{type:'string'}}},
  required:['answer','evidence'],additionalProperties:false};

let completed=false;
try {
await withAxFixture(async db=>{
  const { supervisorTools,readRules }=await import('../src/ax-supervisor.ts');
  const { runTool }=await import('../src/ax-registry.ts');
  const { semanticTools }=await import('../src/semantic/tools.ts');
  // The app registers a DB-backed trace writer when importing the supervisor.
  // This dedicated study process uses its own usage log and a read-only DB.
  setModelRouting(null);
  const ctx={mode:'fixture',owner:true,now:()=>new Date()};
  const tools=supervisorTools(ctx,false).filter(t=>semanticTools.some(s=>s.name===t.name));
  if(tools.length!==6||questions.length!==3)throw Error('Check study version');
  const instructions='오너의 개인 포트폴리오 분석가다. 한국어로 답하고, 확인된 수치와 기록 시각만 말하라. 이 답변은 조회와 설명 전용이다.'+readRules;
  const study={version:1,at:new Date().toISOString(),rows:[]};
  const c=await db.connect(),query=db.query;
  try {
    await c.query('BEGIN READ ONLY');
    db.query=(...args)=>c.query(...args);
    for(const [index,question] of questions.entries()){
      const row={id:'Q'+(index+1),question,answer:'',model:'dry-run',calls:0,inputTokens:0,outputTokens:0,
        cachedTokens:0,costUsd:null,sourceIds:[],evidence:[],usage:[]};
      const fetcher=async (_url,init)=>{
        const body=JSON.parse(init.body);
        row.promptVersion??=promptFingerprint(body).hash;
        if(!paid){
          const name=index===2?'decision_replay':'order_lineage';
          const args=JSON.stringify({ref:index===1?'proposal:D-1':'order:O-9'});
          return Response.json({status:'completed',output:body.input.length===1?
            [{type:'function_call',name,arguments:args,call_id:'dry'}]:
            [{type:'message',content:[{type:'output_text',text:'{"answer":"ok","evidence":["T-1"]}'}]}]});
        }
        if(row.calls>=6)throw Error('call ceiling');
        if(!claim)claim=transition('claim');
        row.calls++;
        const run=spawnSync('docker',['exec','-i','kis-ai-production-paper-app-1','node','--input-type=module','-e',bridge,grant,claim],
          {windowsHide:true,input:init.body,encoding:'utf8',timeout:85000,maxBuffer:8*1024*1024});
        if(run.status!==0)throw Error('transport');
        const reply=JSON.parse(run.stdout);
        row.model=reply.model;
        const u=reply.body.usage;
        if(u){
          row.inputTokens+=u.input_tokens;
          row.outputTokens+=u.output_tokens;
          row.cachedTokens+=u.input_tokens_details?.cached_tokens??0;
          row.usage.push({model:reply.body.model,tier:reply.body.service_tier,...u});
        }
        return Response.json(reply.body,{status:reply.status});
      };
      const call=async ({name,arguments:args})=>{
        const id='T-'+(row.evidence.length+1);
        let result;
        try{
          if(!tools.some(t=>t.name===name))throw Error();
          result=await runTool(name,JSON.parse(args||'{}'),ctx);
        }catch(e){
          console.log(name,e.name,e.code);
          if(!paid)throw e;
          throw Error('tool failed');
        }
        const text=JSON.stringify({sourceId:id,result});
        const returned=text.length>12000?text.slice(0,12000)+' …(잘림)':text;
        const refs=[...new Set([...returned.matchAll(/"ref":"([^"]+)"/g)].map(m=>m[1]))];
        row.evidence.push({id,tool:name,refs,summary:JSON.stringify(result,null,2).slice(0,15000)});
        return returned;
      };
      const start=performance.now();
      try{
        const out=await askModelWithTools({apiKey:'unused',model:'registered'},'ax_answer',schema,instructions,
          {question,history:[],sources:[]},tools,call,{fetcher,maxRounds:5});
        row.answer=out.answer;
        row.sourceIds=out.evidence;
        if(!paid&&!row.evidence[0].refs.length)throw Error('no refs');
      }catch(e){
        if(!paid||!claim)throw e;
        row.error=e.upstreamStatus?'HTTP '+e.upstreamStatus:'모델 응답을 완료하지 못했습니다.';
      }
      row.elapsedMs=Math.round(performance.now()-start);
      study.rows.push(row);
      if(paid)await writeFile(target,JSON.stringify(study,null,2));
      console.log(row.id,row.calls,row.elapsedMs,row.error??'ok',row.evidence.map(e=>[e.tool,e.refs.length]));
      if(row.error)throw Error(row.error);
    }
  }finally{
    db.query=query;
    await c.query('ROLLBACK');
    c.release();
  }
});
completed=true;
} finally {
  if(claim)transition(completed?'completed':'failed');
}
