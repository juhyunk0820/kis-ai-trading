import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {PoolClient} from 'pg';
import {credentials, mode} from './config.ts';
import {db,transaction} from './db.ts';
import {recordEvent} from './events.ts';
import {toolSpecs} from './ax-registry.ts';
import {fingerprint,setVersion} from './quality-cases.ts';
import {GrantError,priceRevision} from './quality-grants.ts';
import {reportSetVersion} from './quality-report.ts';

type Client=Pick<PoolClient,'query'>;
const scopes={
  ax_read:{role:'supervisor',scope:'ax',dataset:setVersion},
  portfolio_report:{role:'report',scope:'report',dataset:reportSetVersion}
} as const;
type Task=keyof typeof scopes;
export const managedTask=(task:string):task is Task=>Object.hasOwn(scopes,task);
export const taskForRole=(role:string)=>role==='supervisor'?'ax_read':role==='report'?'portfolio_report':null;
const codeRev=fingerprint(['ax','ax-supervisor','ax-tools','ax-registry','semantic/tools','model']
  .map(file=>readFileSync(new URL('./'+file+'.ts',import.meta.url),'utf8').replaceAll('\r\n','\n')));
const conflict=(msg='설정이 변경되었습니다. 새로고침한 뒤 다시 확인하세요.')=>new GrantError(409,msg);
const warningKey=(id:string)=>'ai.assignment:'+mode+':'+id;
const fallbackModel=async()=>(await credentials()).openai?.model??'';

async function snapshot(task:Task,c:Client,fallback:string){
  const {role}=scopes[task];
  const {rows:[r]}=await c.query(`SELECT h.*,a.model AS base,a.updated_at::text AS role_stamp,
      p.version AS policy,p.prompts,e.title AS issue,e.at AS failed_at
    FROM (SELECT 1) s LEFT JOIN ai_roles a ON a.role=$1
    LEFT JOIN report_policy p ON p.singleton AND $2='portfolio_report'
    LEFT JOIN LATERAL (SELECT * FROM ai_assignment_history WHERE mode=$3 AND task=$2 ORDER BY id DESC LIMIT 1) h ON true
    LEFT JOIN app_events e ON e.dedupe='ai.assignment:'||$3||':'||h.id::text`,[role,task,mode]);
  const assigned=!!r.id&&r.action!=='role';
  const model:string=assigned?r.model:r.base??fallback;
  const tools=toolSpecs({owner:true,ownerChat:false}).sort((a,b)=>a.name.localeCompare(b.name,'en'));
  const configRev=fingerprint([mode,task,codeRev,tools,r.policy,r.prompts,r.base,r.role_stamp,fallback]);
  const revision=fingerprint([configRev,r.id,model]);
  const previousModel:string|null=r.previous_model||null;
  const canRollback=!!previousModel&&r.action==='promote'&&configRev===r.config_rev;
  const rollbackIssue=r.action==='promote'&&!canRollback?'이전 설정과 현재 도구·프롬프트 또는 기본 모델 판이 다릅니다. 다시 비교하세요.':null;
  return {mode,task,role,model,revision,configRev,assigned,previousModel,canRollback,changedAt:r.at,
    issue:r.issue??rollbackIssue,failedAt:r.failed_at,rollbackIssue,lastRevision:r.prior_revision??null};
}
export async function assignmentSnapshot(task:Task){
  return snapshot(task,db,await fallbackModel());
}
export async function assignmentState(){
  const fallback=await fallbackModel();
  const assignments=await Promise.all((Object.keys(scopes) as Task[]).map(t=>snapshot(t,db,fallback)));
  const {rows:history}=await db.query(`SELECT id,task,action,model,previous_model AS "previousModel",at,run_id AS "runId",
    id::text AS revision,prior_revision AS "priorRevision" FROM ai_assignment_history WHERE mode=$1 ORDER BY id DESC LIMIT 100`,[mode]);
  return {assignments,history};
}

async function lock(c:Client,task:Task){
  await c.query('SELECT pg_advisory_xact_lock(50105,hashtext($1))',[mode+':'+task]);
  if(task==='portfolio_report')await c.query('SELECT version FROM report_policy WHERE singleton FOR SHARE');
}
async function replay(c:Client,key:string,hash:string){
  const {rows:[r]}=await c.query('SELECT request_hash FROM ai_assignment_history WHERE mode=$1 AND request_key=$2',[mode,key]);
  if(r&&r.request_hash!==hash)throw conflict('이 승인 키는 다른 변경에 사용됐습니다.');
  return !!r;
}
type Current=Awaited<ReturnType<typeof snapshot>>;
async function append(c:Client,s:Current,action:'promote'|'rollback'|'role',model:string,key:string,hash:string,runId:string|null){
  await c.query(`INSERT INTO ai_assignment_history(mode,task,action,model,previous_model,run_id,request_key,request_hash,prior_revision,config_rev)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[mode,s.task,action,model,s.model,runId,key,hash,s.revision,s.configRev]);
}

async function candidate(c:Client,s:Current,runId:string){
  const spec=scopes[s.task];
  const {rows:[run]}=await c.query(`SELECT r.summary,g.models,g.price_rev FROM ax_eval_runs r
    JOIN ax_experiment_grants g ON g.id::text=r.request_key AND g.mode=r.mode
    WHERE r.id=$1 AND r.mode=$2 AND r.scenario=$3 AND r.dataset_rev=$4 AND g.dataset_rev=r.dataset_rev
      AND g.scope=$5 AND g.role=$6 AND g.status='completed' AND g.claimed_at IS NOT NULL
      AND r.created_at BETWEEN now()-interval '24 hours' AND now()
      AND r.summary->>'grantId'=g.id::text FOR SHARE OF r,g`,
    [runId,mode,'model-'+spec.scope,spec.dataset,spec.scope,s.role]);
  const a=run?.summary;
  if(a?.eligible!==true||a.complete!==true||a.task!==s.task||a.assignmentRevision!==s.revision||
     run.models.length!==2||run.models[0]!==s.model||run.models[1]===s.model||
     !/^[A-Za-z0-9._:-]{1,64}$/.test(run.models[1])||fingerprint(a.models??null)!==fingerprint(run.models))
    throw conflict('24시간 내 현재 설정으로 검증을 통과한 실제 비교가 필요합니다.');
  await c.query('SELECT model FROM ai_prices WHERE model=ANY($1::text[]) ORDER BY model FOR SHARE',[run.models]);
  if(a.priceRev!==run.price_rev||a.priceRev!==await priceRevision(run.models,c))
    throw conflict('비교 이후 단가가 바뀌었습니다. 새 단가로 다시 검증하세요.');
  return run.models[1] as string;
}

export async function changeAssignment(data:Record<string,unknown>){
  const {task,action,revision,requestKey,confirm}=data;
  if(typeof task!=='string'||!managedTask(task)||typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision)||
     typeof requestKey!=='string'||!/^[\w.-]{8,90}$/.test(requestKey)||
     (action!=='promote'&&action!=='rollback')||confirm!==(action==='promote'?'모델 적용':'이전 버전 복구'))
    throw new GrantError(422,'업무·승인 문구·설정 판·요청 키를 확인하세요.');
  const runId=typeof data.runId==='string'?data.runId:null;
  if(action==='promote'&&(!runId||!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(runId)))
    throw new GrantError(422,'두 모델을 비교한 실행을 선택하세요.');
  if(mode!=='paper')throw new GrantError(403,'업무 모델 변경은 오너 모의 환경에서만 가능합니다.');
  const hash=fingerprint([task,action,revision,runId]);
  await transaction(async c=>{
    await lock(c,task);
    if(await replay(c,requestKey,hash))return;
    const current=await snapshot(task,c,await fallbackModel());
    if(current.revision!==revision)throw conflict();
    if(action==='rollback'&&!current.canRollback)throw conflict(current.rollbackIssue??'복구 가능한 이전 지정이 없습니다.');
    const model=action==='promote'?await candidate(c,current,runId!):current.previousModel!;
    await append(c,current,action,model,requestKey,hash,action==='promote'?runId:null);
    await recordEvent({kind:'ai.assignment',title:task+(action==='promote'?' 모델 적용':' 이전 버전 복구'),
      body:current.model+' → '+model},c);
  });
  return assignmentState();
}

// Role edits invalidate pending task promotions and explicitly remove any active task override.
export async function changeRole(role:string,model:string|null,revision?:unknown,cardId?:string){
  const task=taskForRole(role);
  const key=cardId?'card:'+cardId:randomUUID(),hash=fingerprint([role,model,revision]);
  await transaction(async c=>{
    if(task){
      await lock(c,task);
      if(await replay(c,key,hash))return;
      const fallback=await fallbackModel(),s=await snapshot(task,c,fallback);
      if(s.revision!==revision)throw conflict('담당 AI 또는 업무 지정이 변경되었습니다. 적용 범위를 다시 확인하세요.');
      await append(c,s,'role',model??fallback,key,hash,null);
      if(s.assigned)await recordEvent({kind:'ai.assignment',severity:'notice',title:task+' 업무 지정 해제',body:'담당 AI 설정을 변경하여 역할 모델이 적용됩니다.'},c);
    }
    await c.query(`INSERT INTO ai_roles(role,model,updated_at) VALUES($1,$2,clock_timestamp())
      ON CONFLICT(role) DO UPDATE SET model=EXCLUDED.model,updated_at=EXCLUDED.updated_at`,[role,model]);
    await c.query('INSERT INTO activity(action,detail) VALUES($1,$2)',['ai.role.model',role+' → '+(model??'기본 모델')]);
  });
}
export async function assignedModel(task:Task,fallback:string){
  // Per-turn routing reads the current assignment without loading audit events or editable prompts.
  const {rows:[r]}=await db.query(`SELECT CASE WHEN h.action IN ('promote','rollback') THEN h.model ELSE COALESCE(a.model,$1::text) END AS model
    FROM (SELECT 1) s LEFT JOIN ai_roles a ON a.role=$2
    LEFT JOIN (SELECT model,action FROM ai_assignment_history WHERE task=$3 AND mode=$4 ORDER BY id DESC LIMIT 1) h ON true`,
    [fallback,scopes[task].role,task,mode]);
  return r.model as string;
}
export async function assignmentFailed(task:Task,model:string,error?:string){
  const {rows:[r]}=await db.query('SELECT * FROM ai_assignment_history WHERE mode=$1 AND task=$2 ORDER BY id DESC LIMIT 1',[mode,task]);
  if(!r||r.action==='role'||r.model!==model)return;
  const reason=/429|rate limit/i.test(error??'')?'요청 한도 오류':/401|403/.test(error??'')?'인증 또는 접근 권한 오류':
    /timeout|시간 초과/i.test(error??'')?'응답 시간 초과':'모델 호출 실패';
  await recordEvent({kind:'ai.assignment',severity:'warning',title:task+' · '+model+' · '+reason,
    body:scopes[task].role+' · 담당 AI 호출 기록에서 오류를 확인하세요. 이전 모델 '+r.previous_model+' · 자동 복구하지 않습니다.',
    dedupe:warningKey(r.id),data:{task,model,previousModel:r.previous_model,priorRevision:r.prior_revision}});
}
