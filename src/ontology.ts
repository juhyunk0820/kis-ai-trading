import {createHmac} from 'node:crypto';
import {credentials, mode, production} from './config.ts';
import type {PoolClient} from 'pg';

export type Reader=Pick<PoolClient,'query'>;
export const ontologyEnabled=()=>mode!=='live' && process.env.ONTOLOGY_DISABLED!=='1';
export const ontologyKinds = {
  issuer:'발행사', listing:'상장 종목', edition:'자료 판', plan:'장전 회차', decision:'판단',
  power:'구매력 관측', check:'주문 전 검사', observation:'체결 관측'
} as const;
export const dayPattern=/^\d{4}-\d{2}-\d{2}$/;
export function validDay(day:string){
  return dayPattern.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day;
}
export function decisionKey(raw:unknown) {
  if(typeof raw!=='string')return null;
  const m=/^decision:(plan-(KR|US)-(\d{4}-\d{2}-\d{2})):(S[1-9]\d{0,6}|market-(?:buy|sell))$/.exec(raw);
  return m && validDay(m[3]) ? {marker:m[1],market:m[2],day:m[3],input:m[4]} : null;
}
// Private identifiers stay outside the shared catalog, generic MCP resources and reverse links.
export function privateRef(value:unknown) {
  if(typeof value!=='string')return null;
  const [kind,...rest]=value.split(':'),id=rest.join(':');
  if(!Object.hasOwn(ontologyKinds,kind))return null;
  const ok=kind==='decision'?decisionKey(value):kind==='plan'?decisionKey('decision:'+id+':S1'):
    kind==='observation'?/^[1-9]\d{0,18}$/.test(id):/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
  return ok?{kind:kind as keyof typeof ontologyKinds,id}:null;
}

export class ScopeError extends Error {
  constructor(){super('운용 환경과 계좌 연결을 확인하세요. 계좌를 변경했다면 별도 DB가 필요합니다.');}
}
export async function bindScope(c:Reader,initialize=false) {
  const identity=(await credentials()).kis;
  if(mode!=='fixture'&&(!identity?.account||!identity.product))throw new ScopeError();
  if(initialize)await c.query('INSERT INTO ontology_scope(mode,production) SELECT mode,$1 FROM account_environment WHERE mode=$2 ON CONFLICT DO NOTHING',[production,mode]);
  const row=(await c.query('SELECT s.* FROM ontology_scope s JOIN account_environment a ON s.mode=a.mode WHERE s.mode=$1 AND s.production=$2',[mode,production])).rows[0];
  if(!row)throw new ScopeError();
  // Detect a changed account/product, independent of API key rotation. Never expose the binding.
  const tag=identity?createHmac('sha256',row.id).update(JSON.stringify([identity.account,identity.product])).digest('hex'):'fixture';
  if(!row.binding&&initialize){
    const set=await c.query('UPDATE ontology_scope SET binding=$1 WHERE id=$2 AND (binding IS NULL OR binding=$1)',[tag,row.id]);
    if(!set.rowCount)throw new ScopeError();
  }else if(row.binding!==tag)throw new ScopeError();
  return String(row.id);
}
