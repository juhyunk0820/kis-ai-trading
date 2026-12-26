import {db,transaction} from './db.ts';
import {mode} from './config.ts';
import {recordEvent} from './events.ts';
import type {PoolClient} from 'pg';

const roles=['supervisor','preopen','report','weekly_review','strategy_lab','knowledge','other'];
const today="(clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date";
type Scope='operation'|'experiment';
type Request={role:string;model:string;requestId:string;inputUpper:number;outputUpper:number;experimentId?:string};
type Usage={inputTokens:number;outputTokens:number;cachedTokens?:number};
export class BudgetError extends Error {
  status:number;
  constructor(message:string,status=429){super(message);this.name='BudgetError';this.status=status;}
}
const validTokens=(n:number)=>Number.isSafeInteger(n)&&n>=0;
const lock=(c:PoolClient,scope:Scope,role:string)=>c.query(
  'SELECT pg_advisory_xact_lock(4172523,hashtext($1))',[mode+'/'+scope+'/'+role]);

// Pending requests from a previous day remain encumbered until reconciled.
// Keep comparisons in PostgreSQL numeric. Conversion to float is for display only.
const totals=`
  SELECT count(*) FILTER(WHERE r.day=clock.day)::int AS calls,
    coalesce(sum(cost_usd) FILTER(WHERE state='settled'),0) AS spent,
    coalesce(sum(estimate_usd) FILTER(WHERE state='reserved'),0) AS reserved,
    coalesce(sum(estimate_usd) FILTER(WHERE state='held'),0) AS held,
    count(*) FILTER(WHERE estimate_usd IS NULL OR state='held')::int AS unknown,
    bool_or(estimate_usd IS NULL) AS unpriced
  FROM ai_cost_reservations r WHERE r.mode=$1 AND r.role=target.role AND r.scope=target.scope
    AND (r.day=clock.day OR state<>'settled')`;

export async function getBudgets(){
  const {rows}=await db.query(`WITH clock AS (SELECT ${today} AS day),
    targets AS (SELECT * FROM unnest($2::text[]) r(role) CROSS JOIN unnest(ARRAY['operation','experiment']) s(scope))
    SELECT clock.day::text,target.role,target.scope,coalesce(p.revision,0) AS revision,
      p.limit_usd::float8 AS "limitUsd",coalesce(p.warn_pct,80) AS "warnPct",
      coalesce(p.policy,CASE WHEN target.scope='experiment' THEN 'block' ELSE 'warn' END) AS policy,
      t.calls,t.spent::float8 AS "spentUsd",t.reserved::float8 AS "reservedUsd",t.held::float8 AS "heldUsd",t.unknown
    FROM targets target CROSS JOIN clock
    LEFT JOIN LATERAL (SELECT * FROM ai_budget_policies b WHERE b.mode=$1 AND b.role=target.role AND b.scope=target.scope
      ORDER BY revision DESC LIMIT 1) p ON true
    CROSS JOIN LATERAL (${totals}) t ORDER BY target.scope DESC,target.role`,[mode,roles]);
  return {day:String(rows[0].day),roles:rows};
}

export async function setBudget(role:string,input:Record<string,unknown>){
  const {scope='operation',expectedRevision,limitUsd,policy,warnPct=80}=input;
  if(!roles.includes(role) || !Number.isSafeInteger(expectedRevision) ||
    (scope!=='operation' && scope!=='experiment') || (policy!=='warn'&&policy!=='block') ||
    (scope==='experiment'&&policy!=='block') ||
    (limitUsd===null ? scope==='operation'&&policy==='block'
      : typeof limitUsd!=='number'||!Number.isFinite(limitUsd)||limitUsd<1e-10||limitUsd>=1e12||Number(limitUsd.toFixed(10))!==limitUsd) ||
    typeof warnPct!=='number'||!Number.isInteger(warnPct)||warnPct<1||warnPct>99)
    throw new BudgetError('한도·정책·경고 비율을 확인하세요.',422);
  await transaction(async c=>{
    await lock(c,scope,role);
    const {rows:[p]}=await c.query('SELECT coalesce(max(revision),0) AS current FROM ai_budget_policies WHERE mode=$1 AND scope=$2 AND role=$3',[mode,scope,role]);
    if(p.current!==expectedRevision)throw new BudgetError('예산 정책이 바뀌었습니다. 새로고침하세요.',409);
    await c.query(`INSERT INTO ai_budget_policies(mode,scope,role,revision,limit_usd,policy,warn_pct)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[mode,scope,role,p.current+1,limitUsd,policy,warnPct]);
  });
  return getBudgets();
}

export async function reserveCost(req:Request):Promise<void|{uncapped:true}>{
  const {role,model,inputUpper,outputUpper,requestId,experimentId}=req;
  const scope=experimentId===undefined?'operation':'experiment';
  if(!roles.includes(role)||!model||!requestId||!validTokens(inputUpper)||!validTokens(outputUpper)||
    (scope==='experiment'&&(!experimentId||!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(experimentId))))
    throw new BudgetError('요청 식별자와 토큰 상한을 확인하세요.',422);
  const blocked=await transaction(async c=>{
    // Always serialize by role before locking a grant. Release both before network I/O.
    await lock(c,scope,role);
    if(scope==='operation'){
      const policy=await c.query('SELECT limit_usd FROM ai_budget_policies WHERE mode=$1 AND scope=$2 AND role=$3 ORDER BY revision DESC LIMIT 1',[mode,scope,role]);
      if(policy.rows[0]?.limit_usd==null)return {uncapped:true as const};
    }
    if((await c.query('SELECT 1 FROM ai_cost_reservations WHERE mode=$1 AND request_id=$2',[mode,requestId])).rowCount)
      throw new BudgetError('이미 예약한 요청입니다.',409);
    const {rows:[p]}=await c.query(`SELECT *,updated_at::text AS price_stamp, (greatest(input_per_m,cached_per_m)*$2::numeric+output_per_m*$3::numeric)/1000000 AS estimate
      FROM ai_prices WHERE model=$1 FOR SHARE`,[model,inputUpper,outputUpper]);
    const {rows:[check]}=await c.query(`WITH clock AS (SELECT ${today} AS day), target AS (SELECT $2::text role,$3::text scope)
      SELECT clock.day::text,coalesce(b.revision,0) AS revision,b.policy,b.warn_pct,t.unpriced,
        (t.spent+t.reserved+t.held+$4::numeric)>b.limit_usd AS exceeds,
        (t.spent+t.reserved+t.held+$4::numeric)>=b.limit_usd AS reached,
        (t.spent+t.reserved+t.held+$4::numeric)*100>=b.limit_usd*b.warn_pct AS warn
      FROM target CROSS JOIN clock CROSS JOIN LATERAL (${totals}) t
      LEFT JOIN (SELECT * FROM ai_budget_policies WHERE mode=$1 AND role=$2 AND scope=$3 ORDER BY revision DESC LIMIT 1) b ON true`,
      [mode,role,scope,p?.estimate??null]);
    const notify=(reason:string,title:string)=>recordEvent({kind:'ai.budget',severity:'warning',title:role+' · '+title,
      dedupe:['ai.budget',mode,scope,role,check.day,reason].join(':'),data:{role,scope,day:check.day}},c);
    if(experimentId){
      const {rows:[grant]}=await c.query(`SELECT * FROM ax_experiment_grants WHERE id=$1 AND mode=$2 AND role=$3
        AND status='approved' AND expires_at>clock_timestamp() AND $4=ANY(models) FOR UPDATE`,[experimentId,mode,role,model]);
      if(!grant)throw new BudgetError('유효한 실험 승인이 없습니다.',403);
      const {priceRevision}=await import('./quality-grants.ts');
      await c.query('SELECT model FROM ai_prices WHERE model=ANY($1::text[]) ORDER BY model FOR SHARE',[grant.models]);
      const current=await priceRevision(grant.models,c).catch(()=>null);
      if(!current||current!==grant.price_rev)throw new BudgetError('실험 단가 변경 또는 누락으로 재승인이 필요합니다.',409);
      const {rows:[used]}=await c.query(`SELECT count(*) >= $2::int AS exhausted,
        coalesce(sum(coalesce(cost_usd,estimate_usd)),0)+$3::numeric>$4::numeric AS exceeds,
        bool_or(state='held') AS unresolved,
        bool_or(model=$5 AND price_at IS DISTINCT FROM $6::timestamptz) AS changed
        FROM ai_cost_reservations WHERE experiment_id=$1`,
      [experimentId,grant.max_calls,p?.estimate??null,grant.max_usd,model,p?.price_stamp??null]);
      if(used.exhausted||used.exceeds||used.changed||used.unresolved||!(grant.max_usd>0)||!(grant.max_calls>0)){
        await notify(experimentId,'실험 한도·단가 변경 또는 미확정 요청 확인 필요');
        return '실험 한도·단가·미확정 요청을 확인하세요.';
      }
    }
    const unknown=!p||check.unpriced||inputUpper===0||(outputUpper===0&&role!=='knowledge');
    if(unknown)await notify('unknown','단가 또는 비용 상한 미확정');
    if(check.reached)await notify('100','일별 AI 비용 한도 도달 예상');
    else if(check.warn)await notify(String(check.warn_pct),'일별 AI 비용 한도 '+check.warn_pct+'% 도달 예상');
    if((scope==='experiment'||check.policy==='block')&&(unknown||check.exceeds))
      return unknown?'AI 비용 미확정으로 보류했습니다.':'AI 일별 비용 한도 초과로 보류했습니다.';
    const inserted=await c.query(`INSERT INTO ai_cost_reservations
      (mode,scope,role,request_id,day,revision,model,input_upper,output_upper,experiment_id,
        input_per_m,cached_per_m,output_per_m,price_at,state,estimate_usd)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'reserved',$15) ON CONFLICT DO NOTHING`,
      [mode,scope,role,requestId,check.day,check.revision,model,inputUpper,outputUpper,experimentId??null,
        p?.input_per_m,p?.cached_per_m,p?.output_per_m,p?.price_stamp,p?.estimate]);
    if(!inserted.rowCount)throw new BudgetError('요청 식별자가 중복됩니다.',409);
    return null;
  });
  // Persist deduplicated alerts even if the projected request was refused.
  if(typeof blocked==='string')throw new BudgetError(blocked);
  if(blocked)return blocked;
}

export async function settleCost(requestId:string,usage:Usage|null):Promise<void>{
  const cached=usage?.cachedTokens??0;
  const known=usage && validTokens(usage.inputTokens)&&validTokens(usage.outputTokens)&&validTokens(cached)&&cached<=usage.inputTokens;
  await db.query(`UPDATE ai_cost_reservations SET state=CASE WHEN $3::bigint IS NULL THEN 'held' ELSE 'settled' END,
    input_tokens=$3::bigint,output_tokens=$4::bigint,cached_tokens=$5::bigint,
    cost_usd=((($3::numeric-$5::numeric)*input_per_m)+$5::numeric*cached_per_m+$4::numeric*output_per_m)/1000000,
    settled_at=CASE WHEN $3::bigint IS NULL THEN NULL ELSE clock_timestamp() END
    WHERE mode=$1 AND request_id=$2 AND state<>'settled'`,
    [mode,requestId,known?usage.inputTokens:null,known?usage.outputTokens:null,known?cached:null]);
}
