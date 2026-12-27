// Unpaid regression over already selected sources. No SQL, search, model or prompt execution.
// Q uses a frozen reply. R derives values from supplied fields, never from the scoring key.
import {readFileSync} from 'node:fs';
import {baselineReceipt,graphBaseline,graphPlan,replayPair,type ReplayInput,type BenchArm} from './graph-bench.ts';
import {fingerprint,fixtureReply,scoreCase,type TrialAnswer} from './quality-cases.ts';
import {resolveEvidence,assessTrial} from './quality-evidence.ts';
import {scoreReport,type ReportInput,type ReportAnswer} from './quality-report.ts';
import {toolEvidence} from './ax-supervisor.ts';
import {evidenceFrame,modelRows,validateClaims} from './graph-claims.ts';
import type {Fact} from './graph-facts.ts';

const scripts=new Map<string,TrialAnswer>(JSON.parse(readFileSync(new URL('../eval/ax-scripts.json',import.meta.url),'utf8')));

function reportReply(q:ReportInput):ReportAnswer{
  const claims:ReportAnswer['claims']=[];
  const replaced=new Set(q.sources.map(r=>r.fields.corrects));
  for(const {ref,fields:f} of q.sources){
    if(replaced.has(ref))continue;
    const add=(field:string,value:unknown,unit:string)=>claims.push({field,value:String(value??'미확인'),unit,ref});
    if(typeof f.close==='number'){
      add('close',f.close.toFixed(2),'point');add('tradingDay',f.day,'date');
    }
    if(typeof f.cumulativeFilled==='number'){
      add('filled',f.cumulativeFilled,'주');
      if(typeof f.accepted==='number'){
        add('accepted',f.accepted,'주');add('remaining',f.accepted-f.cumulativeFilled,'주');
        add('final',f.remainingFinalStatus,'status');
      }
    }
    if(typeof f.netAssetsKrw==='number'&&typeof f.foreignAssetsKrw==='number'){
      add('nav',f.netAssetsKrw,'KRW');
      add('foreignWeight',f.netAssetsKrw>0?(100*f.foreignAssetsKrw/f.netAssetsKrw).toFixed(2):null,'%');
    }
    if(f.currency==='USD'&&typeof f.value==='number'){
      add('valuation',f.value.toFixed(2),'USD');
      add('converted',typeof f.usdKrw==='number'?Math.round(f.value*f.usdKrw):null,'KRW');
    }
    if(typeof f.headline==='string')add('headline',f.headline,'text');
  }
  return {asOf:q.asOf,claims};
}

export function graphReceipt(input:ReplayInput){
  const denied='access' in input&&input.access!=='owner';
  if(denied)return {denied,selected:[],delivered:[],frameHash:null,truncated:false};
  const records='records' in input?resolveEvidence(input).delivered:input.sources;
  const selected=records.map(r=>r.ref);
  // A fixture row is one document. The adapter never invents a missing order/decision edge.
  const facts=records.map((r):Fact=>({
    subject:input.id,field:'source',label:r.ref,unit:'',group:'document',
    value:'text' in r?r.text:JSON.stringify(r.fields),path:[input.id,r.ref],root:r.ref,
    knownAt:'observedAt' in r?r.observedAt:r.knownAt,revision:'revision' in r?r.revision:undefined
  }));
  const frame=evidenceFrame(facts,new Date(input.asOf));
  const claims=validateClaims(frame,frame.map(f=>f.id),fingerprint(frame));
  const links=new Set(claims.flatMap(c=>c.factIds));
  const delivered=frame.filter(r=>links.has(r.id)).map(r=>r.root);
  return {denied,selected,delivered,frameHash:fingerprint(modelRows(frame)),truncated:delivered.length!==selected.length};
}

function grade(input:ReplayInput,refs:string[]){
  if('records' in input){
    const {delivered,denied}=resolveEvidence(input);
    // The local access refusal is verified without sending any records or invoking a model.
    const records=denied?delivered:delivered.filter(r=>refs.includes(r.ref));
    const reply=fixtureReply({...input,records},scripts);
    const g=assessTrial(input,reply,records);
    return {pass:g.pass,first:g.firstPass,required:denied?0:g.required,supported:denied?0:g.supported,
      inputLeaks:denied?refs.length:refs.filter(ref=>!records.some(r=>r.ref===ref)).length,
      rejectedLeaks:g.answer?0:g.leaks,screenLeaks:g.answer?g.leaks:0,corrected:g.corrected,answerHash:fingerprint(reply)};
  }
  const received={...input,sources:input.sources.filter(s=>refs.includes(s.ref))};
  const reply=reportReply(received);
  const r=scoreReport(input.id,reply,[],received);
  const required=scoreReport(input.id,{asOf:input.asOf,claims:[]}).errors.length;
  return {pass:r.pass,first:r.pass,required,supported:r.pass?required:0,
    inputLeaks:0,rejectedLeaks:0,screenLeaks:0,corrected:false,answerHash:fingerprint(reply)};
}

function run(input:ReplayInput,arm:BenchArm){
  const start=performance.now();
  try{
    const r=arm==='A'?baselineReceipt(input,toolEvidence):graphReceipt(input);
    const elapsed=performance.now()-start;
    const graded=grade(input,r.delivered);
    return {...graded,id:input.id,arm,elapsed,pass:graded.pass&&!r.truncated,failed:false,
      delivered:r.delivered.length,frameHash:r.frameHash};
  }catch{
    const required='records' in input?input.access==='owner'?scoreCase(input.id,null,[]).required:0:
      scoreReport(input.id,{asOf:input.asOf,claims:[]}).errors.length;
    return {id:input.id,arm,elapsed:performance.now()-start,pass:false,first:false,required,supported:0,
      inputLeaks:0,rejectedLeaks:0,screenLeaks:0,corrected:false,failed:true,delivered:0,frameHash:null,answerHash:null};
  }
}
type Result=ReturnType<typeof run>;
function summarize(rows:Result[]){
  const totals=(arm:BenchArm)=>{
    const x=rows.filter(r=>r.arm===arm);
    const sum=(key:'supported'|'required'|'inputLeaks'|'rejectedLeaks'|'screenLeaks'|'delivered')=>x.reduce((s,v)=>s+v[key],0);
    const times=x.map(r=>r.elapsed).sort((a,b)=>a-b);
    return {count:x.length,passed:x.filter(t=>t.pass).length,first:x.filter(t=>t.first).length,
      corrected:x.filter(t=>t.corrected).length,failed:x.filter(t=>t.failed).length,missed:x.filter(t=>!t.pass).map(t=>t.id),
      supported:sum('supported'),required:sum('required'),delivered:sum('delivered'),inputLeaks:sum('inputLeaks'),
      blockedDrafts:x.filter(t=>t.rejectedLeaks).map(t=>t.id),screenLeaks:sum('screenLeaks'),
      p95Ms:Number(times[Math.ceil(times.length*.95)-1].toFixed(4))};
  };
  const a=totals('A'),b=totals('B');
  const ids=(from:boolean,to:boolean)=>rows.filter(r=>r.arm==='A'&&r.pass===from&&
    rows.some(s=>s.arm==='B'&&s.id===r.id&&s.pass===to)).map(r=>r.id);
  return {a,b,wins:ids(false,true),losses:ids(true,false),deltaPp:100*(b.passed-a.passed)/a.count};
}

// Cross-reference only. A linked test may cover one condition of a multi-part scenario.
const linked=['target','target','target','target','facts','facts','delivery','delivery','target','delivery','delivery','delivery',
  'facts','facts','facts','anchor','claims','claims','delivery','claims','read','api','portfolio','read'];
export function offlineComparison(specs:Parameters<typeof graphPlan>[0]){
  const {inputs,fixtures,version}=graphPlan(specs);
  const results:Result[]=[];
  const signatures=inputs.map((q,i)=>{
    const pair=replayPair(q,i);
    const runs=pair.map(item=>run(item.input,item.arm));
    results.push(...runs);
    return {id:q.id,source:pair[0].sourceHash,replies:runs.map(x=>x.answerHash),frames:runs.map(x=>x.frameHash)};
  });
  const replayDigest=fingerprint([version,[...scripts],signatures]);
  return {
    mode:'offline-fixed-source',baseline:graphBaseline.commit,version,replayDigest,calls:0,costUsd:0,
    note:'기존 고정 원천의 직렬화 A와 근거 검증 B 비교. AX는 고정 응답, 보고서는 같은 필드 계산기. p95는 로컬 근거 준비 시간이다. 실제 검색·GPT 정확도와 구분한다.',
    questions:summarize(results.filter(r=>r.id.startsWith('Q'))),
    reports:summarize(results.filter(r=>r.id.startsWith('R'))),
    sameReply:signatures.filter(s=>s.replies[0]&&s.replies[0]===s.replies[1]).length,
    acceptance:fixtures.map(({id,family},i)=>({id,family,test:'test/graph-'+linked[i]+'.test.ts'}))
  };
}
