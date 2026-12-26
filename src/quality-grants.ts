import type {PoolClient} from 'pg';
import { randomUUID } from 'node:crypto';
import { db } from './db.ts';
import { mode } from './config.ts';
import { fingerprint, setVersion } from './quality-cases.ts';
import { reportSetVersion } from './quality-report.ts';

export class GrantError extends Error {
  readonly status:number;
  constructor(status:number,message:string){super(message);this.name='GrantError';this.status=status;}
}
const specs={
  ax:{role:'supervisor',calls:56,revision:setVersion},
  report:{role:'report',calls:12,revision:reportSetVersion},
  smoke:{role:'report',calls:1,revision:reportSetVersion},
  study:{role:'supervisor',calls:18,revision:'study-v1'}
};
export type GrantScope=keyof typeof specs;
export function grantPlan(data:Record<string,unknown>){
  if(typeof data.scope!=='string'||!Object.hasOwn(specs,data.scope))throw new GrantError(422,'허용된 합성 시험을 선택하세요.');
  const scope=data.scope as GrantScope, spec=specs[scope];
  const models=data.models, count=['study','smoke'].includes(scope)?1:2;
  if(!Array.isArray(models)||models.length!==count||new Set(models).size!==count||
    !models.every(x=>typeof x==='string'&&/^[a-zA-Z0-9._:-]{1,64}$/.test(x)))
    throw new GrantError(422,'비교할 서로 다른 모델 ID를 확인하세요.');
  const maxUsd=data.maxUsd;
  if(typeof maxUsd!=='number'||!(maxUsd>=0.000001&&maxUsd<=1000000)||Number(maxUsd.toFixed(6))!==maxUsd)
    throw new GrantError(422,'실험 상한을 USD 단위로 입력하세요. 소수점 6자리까지 허용합니다.');
  return {scope,role:spec.role,models:models as string[],maxCalls:spec.calls,maxUsd,datasetRev:spec.revision};
}
export async function priceRevision(models:string[],c:Pick<PoolClient,'query'>=db){
  const rows=(await c.query(`SELECT model,input_per_m,cached_per_m,output_per_m,updated_at
    FROM ai_prices WHERE model=ANY($1::text[]) ORDER BY model`,[models])).rows;
  if(rows.length!==models.length||rows.some(p=>!(Number(p.input_per_m)>0&&Number(p.output_per_m)>0)))
    throw new GrantError(409,'모델 ID와 정확히 일치하는 입력·출력 단가를 먼저 등록하세요.');
  return fingerprint(rows);
}
export async function approveGrant(data:Record<string,unknown>){
  if(mode!=='paper')throw new GrantError(403,'유료 시험은 모의 환경에서만 승인할 수 있습니다.');
  const plan=grantPlan(data);
  if(data.confirm!=='유료 합성 시험 승인'||data.maxCalls!==plan.maxCalls||
    typeof data.requestKey!=='string'||!/^[\w.-]{8,90}$/.test(data.requestKey))
    throw new GrantError(422,'예산과 최대 호출 수를 확인하고 승인하세요.');
  const priceRev=await priceRevision(plan.models);
  const inserted=await db.query(`INSERT INTO ax_experiment_grants
    (id,mode,role,models,scope,dataset_rev,price_rev,request_key,expires_at,max_calls,max_usd,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '1 hour',$9,$10,'approved')
    ON CONFLICT DO NOTHING RETURNING id,expires_at AS "expiresAt"`,
    [randomUUID(),mode,plan.role,plan.models,plan.scope,plan.datasetRev,priceRev,data.requestKey,plan.maxCalls,plan.maxUsd]);
  if(!inserted.rowCount)throw new GrantError(409,'이미 처리한 승인 요청입니다.');
  return {...inserted.rows[0],...plan};
}
export async function grantState(){
  return (await db.query(`SELECT id,scope,models,max_usd::float8 AS "maxUsd",max_calls AS "maxCalls",
    CASE WHEN status='approved' AND expires_at<=now() THEN 'expired' ELSE status END AS status,
    claimed_at AS "claimedAt",expires_at AS "expiresAt" FROM ax_experiment_grants
    WHERE mode=$1 ORDER BY created_at DESC LIMIT 20`,[mode])).rows;
}
export async function cancelGrant(id:string){
  const r=await db.query("UPDATE ax_experiment_grants SET status='cancelled' WHERE mode=$1 AND id::text=$2 AND status='approved' RETURNING id",[mode,id]);
  if(!r.rowCount)throw new GrantError(409,'이미 닫힌 승인입니다.');
  return {cancelled:true};
}
export async function claimGrant(id:string){
  if(mode!=='paper')throw new GrantError(403,'유료 시험은 모의 환경에서만 가능합니다.');
  const r=await db.query(`UPDATE ax_experiment_grants SET claimed_at=now()
    WHERE mode=$1 AND id::text=$2 AND scope<>'study' AND status='approved' AND claimed_at IS NULL AND expires_at>now()
    RETURNING *`,[mode,id]);
  const row=r.rows[0];
  if(!row)throw new GrantError(409,'실험 승인 만료 또는 이미 시작한 실행입니다.');
  const plan=grantPlan({scope:row.scope,models:row.models,maxUsd:Number(row.max_usd)});
  if(row.dataset_rev!==plan.datasetRev||row.price_rev!==await priceRevision(plan.models)||row.max_calls!==plan.maxCalls)
    throw new GrantError(409,'단가나 자료 판이 변경됐습니다. 다시 승인하세요.');
  return plan;
}
