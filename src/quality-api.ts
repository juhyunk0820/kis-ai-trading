import { getBudgets,setBudget,BudgetError } from './quality-budget.ts';
import { approveGrant,cancelGrant,grantState,GrantError } from './quality-grants.ts';
import { citationDetail } from './quality-citations.ts';
import { jobState,updateJob } from './quality-jobs.ts';
import {oversight} from './oversight.ts';
import { assignmentState,changeAssignment } from './quality-assignment.ts';
import { executeGrant,simulateReports } from './quality-experiment.ts';
import { replayList,replayDecision } from './quality-replay.ts';
import { randomUUID } from 'node:crypto';
import { db,transaction } from './db.ts';
import { mode } from './config.ts';
import { questionList, setVersion } from './quality-cases.ts';
import { runPairs } from './quality-pairs.ts';
import { compareMetrics } from './quality-metrics.ts';
import { reviewStudy } from './quality-study.ts';
import {shadowApi} from './shadow.ts';

export const fail=(status:number,error:string)=>({status,body:{error}});
export const ok=(body:unknown)=>({status:200,body});
export const validKey=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9._:-]{8,90}$/.test(x);
export async function savedRun(id:string){
  const row=(await db.query('SELECT id,scenario,created_at AS "createdAt",dataset_rev AS "datasetRev",summary FROM ax_eval_runs WHERE mode=$1 AND id=$2',[mode,id])).rows[0];
  if(!row)return fail(404,'이 환경에 해당 비교 기록이 없습니다.');
  const attempts=(await db.query('SELECT result FROM ax_eval_attempts WHERE run_id=$1 ORDER BY case_id,arm',[id])).rows;
  return ok({...row,attempts:attempts.map(x=>x.result)});
}
async function simulate(key:string){
  const attempts=runPairs();
  const summary=compareMetrics(attempts,questionList().map(q=>q.id));
  const id=await transaction(async c=>{
    const uuid=randomUUID();
    const found=await c.query(`INSERT INTO ax_eval_runs(id,mode,scenario,dataset_rev,summary,request_key)
      VALUES($1,$2,'simulation',$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`,[uuid,mode,setVersion,summary,key]);
    if(!found.rowCount)return (await c.query("SELECT id FROM ax_eval_runs WHERE mode=$1 AND scenario='simulation' AND request_key=$2",[mode,key])).rows[0].id;
    await c.query(`INSERT INTO ax_eval_attempts(run_id,case_id,arm,result)
      SELECT $1,v->>'id',v->>'arm',v FROM jsonb_array_elements($2::jsonb) v`,[uuid,JSON.stringify(attempts)]);
    return uuid;
  });
  return savedRun(id);
}
export async function storeStudy(value:unknown,preview:boolean){
  let result;
  try { result=reviewStudy(value); } catch {return fail(422,'측정 원본과 일치하지 않습니다. 6회 제출을 마친 AX-human 파일을 확인하세요.');}
  if(preview)return ok(result);
  const added=await db.query(`INSERT INTO ax_studies(mode,fingerprint,started_at,result)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[mode,result.fingerprint,result.startedAt,result]);
  if(!added.rowCount&&!(await db.query('SELECT 1 FROM ax_studies WHERE mode=$1 AND fingerprint=$2',[mode,result.fingerprint])).rowCount)
    return fail(409,'동일 시각의 측정 파일과 내용이 다릅니다.');
  return ok({...result,duplicate:!added.rowCount});
}
export async function qualityApi(path:string,method:string,data:Record<string,unknown>){
  try {
    if(path==='shadow')return ok(await shadowApi(method,data));
    if(path==='oversight')return method==='GET'?ok(await oversight()):fail(405,'조회 전용입니다.');
    if(/^checks\/\d{1,19}$/.test(path)&&method==='GET')return ok(await citationDetail(path.slice(7)));
    if(path==='jobs'&&method==='GET')return ok(await jobState());
    if(path==='jobs'&&method==='POST')return ok(await updateJob(data));
    if(path==='assignments'&&method==='GET')return ok(await assignmentState());
    if(path==='assignments'&&method==='POST')return ok(await changeAssignment(data));
    if(path==='replay'&&method==='GET')return ok(await replayList());
    if(path==='replay'&&method==='POST')return ok(await replayDecision(data));
    if(/^grants\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/run$/.test(path)&&method==='POST'){
      if(data.confirm!=='승인한 시험 실행')return fail(422,'승인된 시험인지 확인하세요.');
      return await savedRun(await executeGrant(path.split('/')[1]!));
    }
    if(path==='runs'&&method==='POST'&&data.kind==='reports'&&validKey(data.requestKey))
      return await savedRun(await simulateReports(data.requestKey));
    if(path==='budgets'&&method==='GET')return ok(await getBudgets());
    if(/^budgets\/[a-z_]+$/.test(path)&&method==='PUT')return ok(await setBudget(path.slice(8),data));
    if(path==='grants'&&method==='GET')return ok(await grantState());
    if(path==='grants'&&method==='POST')return ok(await approveGrant(data));
    if(/^grants\/[a-f0-9-]{36}$/.test(path)&&method==='DELETE')return ok(await cancelGrant(path.slice(7)));
  }catch(e){
    if(e instanceof GrantError||e instanceof BudgetError)return fail(e.status,e.message);
    throw e;
  }
  if(path==='runs'&&method==='POST'){
    if(data.kind!=='simulation'||!validKey(data.requestKey))return fail(422,'합성 비교와 요청 식별자가 필요합니다.');
    return simulate(data.requestKey);
  }
  if(path==='runs'&&method==='GET'){
    const runs=await db.query(`SELECT id,scenario,created_at AS "createdAt",dataset_rev AS "datasetRev",summary
      FROM ax_eval_runs WHERE mode=$1 ORDER BY created_at DESC LIMIT 20`,[mode]);
    const studies=await db.query('SELECT result FROM ax_studies WHERE mode=$1 ORDER BY started_at DESC LIMIT 20',[mode]);
    const checks=await db.query(`SELECT id,at,task,citations,issues,corrected,trace_id AS "traceId" FROM ax_claim_checks
      WHERE mode=$1 ORDER BY id DESC LIMIT 25`,[mode]);
    return ok({mode,runs:runs.rows,studies:studies.rows.map(s=>s.result),checks:checks.rows,questions:questionList(),setVersion});
  }
  if(/^runs\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(path)&&method==='GET')return savedRun(path.slice(5));
  if(method==='POST'&&['studies','studies/preview'].includes(path))return storeStudy(data.study,path.endsWith('preview'));
  if(method==='DELETE'&&/^studies\/[a-f0-9]{64}$/.test(path)){
    await db.query('DELETE FROM ax_studies WHERE mode=$1 AND fingerprint=$2',[mode,path.slice(8)]);
    return ok({removed:true});
  }
  return fail(405,'허용하지 않은 조회 또는 작업입니다.');
}
