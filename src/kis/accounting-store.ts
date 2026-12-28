import {createHmac} from 'node:crypto';
import {atomic} from '../db.ts';
import {mode as runtimeMode} from '../config.ts';
import {bindScope,ScopeError,validDay,type Reader} from '../ontology.ts';
import {lastClosedSession,marketClock} from '../market-calendar.ts';
import {kisSetKey,type BalanceEvidence,type ExecutionEvidence,type Observation} from './accounting.ts';
import type {KisClient} from './client.ts';
import type {Market,AccountMode} from './types.ts';
export {kisOrderKey,kisBranchKey} from './accounting.ts';

export type KisEvidenceRow = Observation & {
  scope:string; mode:AccountMode; revision:number; observed_at:string; recorded_at:string; valuation_at:string|null;
};
type PaperGateway=Pick<KisClient,'http'|'executionHistory'>;

// Never infer the brokerage account from local order numbers. Check both the
// configured identity and the identity attached to this particular HTTP client.
async function paperScope(c:Reader,gateway:PaperGateway) {
  if(runtimeMode!=='paper'||gateway.http.mode!=='paper')throw new ScopeError();
  const scope=await bindScope(c);
  const {CANO,ACNT_PRDT_CD}=gateway.http.account;
  const binding=createHmac('sha256',scope).update(JSON.stringify([CANO,ACNT_PRDT_CD])).digest('hex');
  if(!(await c.query("SELECT 1 FROM ontology_scope WHERE id=$1 AND mode='paper' AND binding=$2",[scope,binding])).rowCount)
    throw new ScopeError();
  return scope;
}

async function append(c:Reader,scope:string,rows:Observation[],observedAt:string,valuationAt:string|null) {
  if(!rows.length)return 0;
  return atomic(c,async tx=>{
    const lock=await tx.query("SELECT pg_try_advisory_xact_lock(hashtextextended('kis-accounting:'||$1::text,0)) AS ok",[scope]);
    if(!lock.rows[0].ok)throw new Error('계좌 증빙 갱신 중, 재조회 대기');
    // Every changed summary and cumulative order state is a new revision.
    // Repeated identical snapshots are cheap. Link the daily closing sample
    // even if KIS values have not moved since an earlier observation.
    const result=await tx.query(`
      INSERT INTO kis_accounting_evidence(scope,mode,market,day,source,tr_id,item_key,revision,observed_at,valuation_at,facts)
      SELECT $1,'paper',r.market,r.day,r.source,r.tr_id,r.item_key,COALESCE(prev.revision,0)+1,$3,$4,r.facts
      FROM jsonb_to_recordset($2::jsonb) r(market text,day date,source text,tr_id text,item_key text,facts jsonb)
      LEFT JOIN LATERAL (
        SELECT revision,observed_at,tr_id,facts FROM kis_accounting_evidence
        WHERE scope=$1 AND mode='paper' AND market=r.market AND day=r.day AND source=r.source AND item_key=r.item_key
        ORDER BY revision DESC LIMIT 1
      ) prev ON true
      WHERE prev.revision IS NULL OR (prev.observed_at<$3::timestamptz AND
        (prev.facts IS DISTINCT FROM r.facts OR prev.tr_id<>r.tr_id
         OR ($4::timestamptz IS NOT NULL AND ($4::timestamptz AT TIME ZONE 'Asia/Seoul')::time >= '23:57')))
      `,[scope,JSON.stringify(rows),observedAt,valuationAt]);
    return result.rowCount??0;
  });
}

export async function readKisEvidence(c:Reader,scope:string,mode:AccountMode,day:string,asOf:string):Promise<KisEvidenceRow[]> {
  if(!validDay(day)||!Number.isFinite(Date.parse(asOf)))throw new Error('조회 기준일 확인 필요');
  const result=await c.query(`
    SELECT DISTINCT ON (market,source,item_key) scope,mode,market,day::text,source,tr_id,item_key,revision,
           observed_at,recorded_at,valuation_at,facts
    FROM kis_accounting_evidence
    WHERE scope=$1 AND mode=$2 AND day=$3 AND observed_at<=$4 AND recorded_at<=$4 AND source<>'execution_range'
    ORDER BY market,source,item_key,revision DESC`,[scope,mode,day,asOf]);
  const rows:KisEvidenceRow[]=result.rows.map(r=>({...r,
    observed_at:new Date(r.observed_at).toISOString(),recorded_at:new Date(r.recorded_at).toISOString(),
    valuation_at:r.valuation_at?new Date(r.valuation_at).toISOString():null}));
  // Keep disappearing orders visible as unresolved. A successful but empty
  // later response must not certify an old order or imply it was cancelled.
  for(const scan of rows.filter(r=>r.source==='execution_scan')){
    const keys=rows.filter(r=>r.market===scan.market&&r.source==='execution').map(r=>r.item_key);
    if(scan.facts.set_key!==kisSetKey(scope,keys))scan.facts={...scan.facts,complete:false,ambiguous:true};
  }
  return rows;
}

export async function recordPaperBalance(c:Reader,gateway:PaperGateway,data:BalanceEvidence,receivedAt:string) {
  const scope=await paperScope(c,gateway);
  return append(c,scope,data.observations(receivedAt),receivedAt,receivedAt);
}
export async function recordPaperHistory(c:Reader,gateway:PaperGateway,history:ExecutionEvidence[],observedAt:string,expectedScope?:string){
  const scope=await paperScope(c,gateway);
  if(expectedScope&&expectedScope!==scope)throw new ScopeError();
  const results=history.map(h=>h.observations(scope));
  const inserted=await append(c,scope,results.flatMap(item=>item.rows),observedAt,null);
  return {inserted,count:results.reduce((sum,next)=>sum+next.count,0),
    complete:results.length>0&&results.every(r=>r.complete),ambiguous:results.some(r=>r.ambiguous)};
}

// The backfill path only knows the GET history surface. It does not reconcile,
// dispatch, create external orders or update worker/account state.
export async function collectPaperHistory(c:Reader,gateway:PaperGateway,market:Market,from:string,to=from,active?:()=>boolean) {
  if(!validDay(from)||!validDay(to)||from>to||Date.parse(to)-Date.parse(from)>30*86400000||!['KR','US'].includes(market))
    throw new Error('체결 조회는 최대 31일 단위입니다.');
  const scope=await paperScope(c,gateway);
  const {history,observedAt}=await gateway.executionHistory({market,from:from.replaceAll('-',''),to:to.replaceAll('-','')},active);
  if(active&&!active())throw new Error('모의 이력 수집 일시 중지');
  return recordPaperHistory(c,gateway,history,observedAt,scope);
}

export function quietHistoryWindow(now:Date) {
  const through=new Date(+now+10*60_000);
  return (['KR','US'] as const).every(m=>[now,through].every(t=>['closed','post'].includes(marketClock(m,t).phase)));
}
export function closedHistoryRange(market:Market,now:Date) {
  if(!quietHistoryWindow(now))return null;
  const last=lastClosedSession(market,now);
  if(!last)return null;
  const previous=lastClosedSession(market,new Date(Date.parse(last.close)-1));
  return {from:previous?.date??last.date,to:last.date};
}
