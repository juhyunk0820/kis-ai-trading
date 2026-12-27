// One owner-approved synthetic comparison grant. No entry point, network or key read on import.
// Run explicitly from the paper container with the approved synthetic JSON only.
import {open, mkdir, rmdir, constants} from 'node:fs/promises';

const ledgerPath='/tmp/kis07-probe-approved-batch';
const spec={
  gpt:{model:'gpt-6-luna',cap:20,bytes:10000,input:400,output:1500},
  embed:{model:'text-embedding-3-small',cap:8,bytes:7000,input:1000,output:0}
};
const toUsd=nano=>nano/1e9;
const safeId=id=>typeof id==='string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(id);
const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const validCount=n=>Number.isSafeInteger(n)&&n>=0;
function check(ok) { if(!ok)throw Error('invalid'); }

// Integer nanodollars per token. Prepay all attempts, including failures, at full input rate.
export function planProbe(batch){
  check(exact(batch,['id','rows'])&&safeId(batch.id)&&Array.isArray(batch.rows)&&batch.rows.length>0&&batch.rows.length<=28);
  const seen=new Set(), counts={gpt:0,embed:0};
  let reserved=0;
  const entries=batch.rows.map(row=>{
    check(exact(row,['id','task','input'])&&safeId(row.id)&&!seen.has(row.id));
    const {id,task,input}=row;
    seen.add(id);
    check(task==='gpt'||task==='embed');
    const s=spec[task];
    check(++counts[task]<=s.cap&&typeof input==='string'&&input.isWellFormed()&&input.trim()&&Buffer.byteLength(input)<=s.bytes);
    const inputCap=Buffer.byteLength(input)+1024;
    const outputCap=task==='gpt'?1000:0;
    const nano=inputCap*s.input+outputCap*s.output;
    reserved+=nano;
    return {id,task,model:s.model,inputCap,outputCap,nano};
  });
  check(reserved>0&&reserved<=300000000&&counts.embed!==1);
  return {id:batch.id,entries,counts,reservedUsd:toUsd(reserved)};
}

function enforceBudget(previous,plan){
  const seen=new Set(), batches=new Set(), counts={gpt:0,embed:0};
  let nano=0;
  for(const p of [...previous,plan]){
    check(safeId(p.id)&&!batches.has(p.id)&&Array.isArray(p.entries)&&p.entries.length>0);
    batches.add(p.id);
    for(const row of p.entries){
      const {id,task,model,inputCap,outputCap}=row;
      check(safeId(id)&&!seen.has(id)&&(task==='gpt'||task==='embed'));
      seen.add(id);
      const s=spec[task];
      check(model===s.model&&++counts[task]<=s.cap&&outputCap===(task==='gpt'?1000:0)&&
        validCount(inputCap)&&inputCap>1024&&inputCap<=1024+s.bytes);
      const amount=inputCap*s.input+outputCap*s.output;
      check(row.nano===amount);
      nano+=amount;
    }
  }
  check(nano<=300000000);
  return {counts,reservedUsd:toUsd(nano)};
}

async function reserve(plan){
  // The fixed ledger is append-only. Corrupt or partial records fail closed.
  const file=await open(ledgerPath,constants.O_APPEND|constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
  try {
    const stat=await file.stat();
    check(stat.isFile()&&stat.uid===process.getuid()&&stat.nlink===1&&stat.size<65536);
    const data=await file.readFile('utf8');
    check(!data||data.endsWith('\n'));
    const previous=data?data.slice(0,-1).split('\n').map(line=>JSON.parse(line)):[];
    const total=enforceBudget(previous,plan);
    await file.appendFile(JSON.stringify({reservedAt:new Date().toISOString(),...plan})+'\n');
    await file.sync();
    return total;
  } finally {await file.close();}
}

function cosine(a,b){
  check(a.length===b.length);
  let dot=0, aa=0, bb=0;
  for(let i=0;i<a.length;i++){
    dot+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];
  }
  const ratio=dot/(Math.sqrt(aa)*Math.sqrt(bb));
  check(Number.isFinite(ratio));
  return Math.max(-1,Math.min(1,ratio));
}

async function execute(batch,plan,key,post){
  const rows=[], vectors=[], similarities=[];
  let used=0;
  for(const [index,entry] of plan.entries.entries()){
    const {task,id,model,inputCap,outputCap}=entry;
    const input=batch.rows[index].input;
    const embed=task==='embed';
    const body=embed?{model,input}:{model,input,max_output_tokens:outputCap,store:false};
    const start=performance.now();
    try{
      const response=await post('https://api.openai.com/v1/'+(embed?'embeddings':'responses'),{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(75000),
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify(body)
      });
      check(response.ok);
      const payload=await response.json();
      check(payload.model===model||(typeof payload.model==='string'&&payload.model.startsWith(model+'-')&&/^\d{4}-\d{2}-\d{2}$/.test(payload.model.slice(model.length+1))));
      const inputTokens=embed?payload.usage.prompt_tokens:payload.usage.input_tokens;
      const outputTokens=embed?0:payload.usage.output_tokens;
      check(validCount(inputTokens)&&inputTokens>0&&inputTokens<=inputCap&&validCount(outputTokens)&&outputTokens<=outputCap);
      const nano=spec[task].input*inputTokens+spec[task].output*outputTokens;
      check(nano<=entry.nano);
      const usage={inputTokens,outputTokens,estimatedUsd:toUsd(nano)};
      let text;
      if(embed){
        check(payload.data.length===1);
        const v=payload.data[0].embedding;
        check(Array.isArray(v)&&v.length>0&&v.length<=4096&&v.every(Number.isFinite)&&v.some(x=>x!==0));
        for(const previous of vectors) similarities.push({left:previous.id,right:id,cosine:cosine(previous.v,v)});
        vectors.push({id,v});
      }else{
        check(payload.status==='completed');
        text=payload.output.filter(x=>x.type==='message').flatMap(x=>x.content)
          .filter(x=>x.type==='output_text'&&typeof x.text==='string').map(x=>x.text).join('');
        check(text.trim()&&!text.includes(key)&&!text.includes(input));
      }
      used+=nano;
      rows.push({id,task,model:payload.model,usage,elapsedMs:Math.round(performance.now()-start),text});
    }catch{
      // Never echo provider errors, partial responses, input, or the key. No retries.
      return {ok:false,failed:id,attempts:index+1,reservedUsd:plan.reservedUsd,knownUsd:toUsd(used),rows,similarities};
    }
  }
  return {ok:true,attempts:rows.length,reservedUsd:plan.reservedUsd,knownUsd:toUsd(used),rows,similarities};
}

export default async function probe(value){
  try{
    const batch=structuredClone(value);
    const plan=planProbe(batch);
    const {mode,credentials}=await import(new URL('./src/config.ts', 'file:///app/'));
    check(mode==='paper');
    const key=(await credentials()).openai;
    // The approved model is pinned in spec. Never route through the account's default.
    check(spec.gpt.model==='gpt-6-luna'&&typeof key?.apiKey==='string'&&key.apiKey.trim().length>0);
    const lock=ledgerPath+'.lock';
    await mkdir(lock,{mode:0o700});
    try{
      const cumulative=await reserve(plan);
      return {...await execute(batch,plan,key.apiKey,fetch),cumulative};
    }finally{
      await rmdir(lock).catch(()=>{});
    }
  }catch{return {ok:false,attempts:0,error:'probe_blocked'};}
}
