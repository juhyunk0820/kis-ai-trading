import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {dataDir,mode} from './config.ts';
import {lastClosedSession} from './market-calendar.ts';
import {linkOutcomes,scoreOutcomes,formula,type EvaluationResult} from './evaluation.ts';
import {publicationReader,publishEvaluation} from './evaluation-store.ts';

const directory=join(dataDir,'evaluations',mode);
type Current = {revision:string; result:EvaluationResult; stale:boolean};
let pending:Promise<Current>|null=null;
let cached:Current|null=null;
let checkedAt=0;
// A restart may have interrupted publication immediately after a committed correction.
let reviewGeneration=0, evaluatedGeneration=mode==='paper'?-1:0;
const minute=60000;
export function dueAfter(now:Date){
  // First reconciliation and a second pass for delayed bars six hours after
  // the actual exchange close. A holiday cannot create a new cutoff.
  return Math.max(...(['KR','US'] as const).flatMap(m=>[30,360].map(minutes=>{
    const delay=minutes*minute;
    const day=lastClosedSession(m,new Date(+now-delay));
    return day?Date.parse(day.close)+delay:0;
  })));
}

export function evaluationRefresh(path:string, accountMode:typeof mode, run:()=>Promise<unknown>){
  const read=publicationReader(path,accountMode);
  // If a successful poll finds no changed values, the last release's asOf
  // remains unchanged. Remember the poll only for that same release.
  let confirmed: {revision:string; at:number} | undefined;
  return async (now=new Date(),force=false):Promise<Current>=>{
    const previous=await read();
    if(!force && previous && previous.result.formula===formula){
      const last=Math.max(Date.parse(previous.result.asOf),confirmed?.revision===previous.revision?confirmed.at:0);
      if(accountMode==='fixture'||last>=dueAfter(now))return previous;
    }
    try {
      await run();
      const current=await read();
      if(!current || current.result.formula!==formula)throw Error('No checked evaluation');
      if(!current.stale)confirmed={revision:current.revision,at:+now};
      return current;
    } catch {
      if(previous?.result.formula===formula)return {...previous,stale:true};
      throw Error('No available evaluation');
    }
  };
}
// Analysis owns its own read-only snapshot, pool and event loop. No worker/server imports.
const latest=evaluationRefresh(directory,mode,()=>promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url)],{
  timeout:90000, windowsHide:true, maxBuffer:8192,
}));
export async function currentEvaluation():Promise<Current>{
  const generation=reviewGeneration;
  if(cached&&generation===evaluatedGeneration&&Date.now()-checkedAt<minute)return cached;
  pending??=latest(new Date(),generation!==evaluatedGeneration).then(v=>{
    if(!v.stale)evaluatedGeneration=generation;
    checkedAt=Date.now();cached=v;return v;
  }).finally(()=>{pending=null});
  const current=await pending;
  if(!current.stale&&evaluatedGeneration!==reviewGeneration)return currentEvaluation();
  return current;
}
// Coalesce a burst of corrections. Never run the worker or call a model here.
let refreshTimer:ReturnType<typeof setTimeout>|undefined;
export function requestReviewRefresh(){
  reviewGeneration++;
  clearTimeout(refreshTimer);
  refreshTimer=setTimeout(async()=>{
    await pending?.catch(()=>{});
    if(evaluatedGeneration!==reviewGeneration)
      await currentEvaluation().catch(()=>console.warn('명세 정정 후 평가 갱신 대기'));
  },1500);
  refreshTimer.unref();
}
export function startEvaluations(quality?:(now:Date)=>Promise<unknown>){
  let checking=false, nextRefresh=0;
  const check=()=>void currentEvaluation().then(v=>{
    if(v.stale)console.warn('평가 갱신 대기 · 이전 성공본 유지');
  }).catch(()=>console.warn('성과 평가 자료 확인 대기'));
  const tick=()=>{
    const now=Date.now();
    if(now>=nextRefresh){nextRefresh=now+15*minute;check();}
    if(quality&&!checking){
      checking=true;
      void quality(new Date(now)).catch(()=>console.warn('AI 자동 점검 대기')).finally(()=>{checking=false;});
    }
  };
  const interval=setInterval(tick,quality?minute:15*minute);
  const start=setTimeout(tick,20000);
  interval.unref();start.unref();
  return ()=>{clearTimeout(start);clearInterval(interval)};
}
export function evaluationPage(current:Current,path:string,q:URLSearchParams){
  const {revision,result,stale}=current;
  const {records,...summary}=result;
  const common={revision,stale,...summary};
  if(q.has('revision')&&q.get('revision')!==revision)return {status:409,body:{error:'평가본이 변경되었습니다. 첫 페이지부터 다시 조회하세요.'}};
  if(path==='/api/evaluation-summary')return {status:200,body:common};
  if(path!=='/api/evaluations'){
    const row=records.find(d=>encodeURIComponent(d.id)===path.slice('/api/evaluations/'.length));
    return row?{status:200,body:{revision,stale,asOf:result.asOf,record:row}}:{status:404,body:{error:'판단 이력이 없습니다.'}};
  }
  const market=q.get('market'),kind=q.get('kind'),day=q.get('day');
  const offset=Number(q.get('offset')??'0'),limit=Number(q.get('limit')??'50');
  if(market&&!['KR','US'].includes(market)||kind&&!['buy','sell','hold','market_hold','unselected','invalid'].includes(kind)||
    !Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>100||
    day&&!/^\d{4}-\d{2}-\d{2}$/.test(day))return {status:400,body:{error:'평가 조회 조건을 확인하세요.'}};
  const rows=records.filter(r=>(!market||r.market===market)&&(!kind||r.kind===kind)&&(!day||r.day===day));
  return {status:200,body:{...common,total:rows.length,offset,records:rows.slice(offset,offset+limit)}};
}
if(import.meta.main){
  const {db}=await import('./db.ts');
  try{
    const input=mode==='fixture'?(await import('./evaluation-fixture.ts')).syntheticEvaluation():
      await (await import('./evaluation-snapshot.ts')).snapshotForEvaluation(db,mode);
    await publishEvaluation(directory,input,scoreOutcomes(input,linkOutcomes(input)),{skipUnchanged:true});
  } catch {
    process.exitCode=1;
  } finally { await db.end(); }
}
