import {transaction} from './db.ts';
import {bindScope,ontologyEnabled,type Reader} from './ontology.ts';
import {delivery} from './ontology-proof.ts';
import {goodCapture} from './ontology-plan.ts';
import type {EvaluationCapture} from './strategy.ts';
import {GrantError} from './quality-grants.ts';
import {performanceReview} from './oversight-performance.ts';
import {riskReview,unresolvedOrders} from './oversight-risk.ts';

type Metric={label:string;value:string;note:string;state:'ok'|'pending'|'warning'};
type Window={period:string;market:'KR'|'US'|'ALL'};
type Plan={marker:string;event:EvaluationCapture|null};
const iso=(d:Date)=>d.toISOString().slice(0,10);
const area=(m:string)=>m==='US'?'미국':'국내';

async function review<T>(fn:(c:Reader)=>Promise<T>){
  if(!ontologyEnabled())throw new GrantError(403,'모의 환경에서만 제공됩니다.');
  return transaction(async c=>{
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await c.query("SET LOCAL statement_timeout='4s'");
    await bindScope(c);
    return fn(c);
  });
}

// Count only sessions that have a marker or an original. No assumption that
// a missing trade implies an abstention, or that an old order has expired.
export async function coverageReview(c:Reader,now:Date,window?:Window):Promise<Metric[]>{
  const deadline=performance.now()+1800;
  const end=window?iso(new Date(Date.parse(window.period)+(window.market==='ALL'?6:0)*86400000)):null;
  const plans=await c.query<Plan>(`WITH markers AS (
      SELECT key AS marker FROM worker_state WHERE key ~ '^plan-(KR|US)-[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND updated_at<=$1
      UNION SELECT marker FROM evaluation_runs WHERE recorded_at<=$1
    ) SELECT m.marker,e.event FROM markers m LEFT JOIN evaluation_runs e
      ON m.marker=e.marker AND e.recorded_at<=$1
    WHERE ($2::text IS NULL OR right(m.marker,10) BETWEEN $2 AND $3)
      AND ($4='ALL' OR substring(m.marker,6,2)=$4)
    ORDER BY right(m.marker,10) DESC,m.marker LIMIT 40`,[now,window?.period??null,end,window?.market??'ALL']);
  const metrics:Metric[]=[];
  for(const market of ['KR','US']){
    if(window&&window.market!=='ALL'&&market!==window.market)continue;
    const group=plans.rows.filter(p=>p.marker.startsWith('plan-'+market+'-'));
    const gaps:string[]=[];
    let holds=0,idle=0,blocked=0;
    for(const {event:e,marker} of group){
      const day=marker.slice(-10);
      if(!goodCapture(e,marker)||!e.marketCutoff||!(Date.parse(e.decidedAt)<=+now)){
        gaps.push(day+' 원본 미확인');continue;
      }
      if(performance.now()>deadline){gaps.push(day+' 확인 대기');continue;}
      const proof=await delivery(c,e);
      if(proof.status!=='verified'){
        gaps.push(day+' '+({missing:'자료 누락',mismatch:'판본 불일치',restricted:'이용 제한'} as const)[proof.status]);
        continue;
      }
      holds+=e.inputs.filter(i=>i.kind==='hold').length;
      idle+=e.inputs.filter(i=>i.kind==='unselected').length;
      blocked+=e.inputs.filter(i=>i.blocked||i.gate==='stopped').length;
    }
    const verified=group.length-gaps.length;
    const note=[...gaps];
    if(verified)note.push('확인된 회차의 종목 보류 '+holds+' · 미선정 '+idle+' · 제한 차단 '+blocked);
    metrics.push({label:area(market)+' 장전 입력·전달 확인',
      value:group.length?verified+' / '+group.length+'회':'회차 미확인',
      state:!group.length?'pending':gaps.length?'warning':'ok',
      note:note.join(' · ')||'확정된 회차가 없어 확인할 수 없습니다.'});
  }
  return metrics;
}

const failure=(label:string):Metric=>({label,state:'warning',value:'조회 실패',note:'자료 연결을 확인한 뒤 다시 조회하세요.'});
// Savepoints let unaffected sections render even after a PostgreSQL query error.
async function section<T>(c:Reader,read:()=>Promise<T>,fallback:T){
  await c.query('SAVEPOINT section_read');
  try{return await read();}
  catch{await c.query('ROLLBACK TO SAVEPOINT section_read');return fallback;}
  finally{await c.query('RELEASE SAVEPOINT section_read');}
}
export async function oversight(now=new Date()){
  return review(async c=>{
    const risk=await section(c,()=>riskReview(c,now),null);
    const unresolved=risk?.unresolved??await section(c,()=>unresolvedOrders(c,now),null);
    const performance=await section(c,()=>performanceReview(c,now),[failure('평가본')]);
    const coverage=await section(c,()=>coverageReview(c,now),[failure('장전 입력')]);
    return {asOf:now.toISOString(),coverage,performance,risk:risk?.metrics??[failure('위험 점검')],unresolved};
  });
}

// Enrich only the existing owner checkpoint. No second scheduler or order writer.
export async function oversightLines(w:Window,now:Date):Promise<string[]>{
  if(!ontologyEnabled())return [];
  return review(async c=>{
    const coverage=await section(c,()=>coverageReview(c,now,w),[failure('장전 입력')]);
    const lines=coverage.map(m=>[m.label,m.value,m.note].join(' · '));
    const pending=await section(c,()=>unresolvedOrders(c,now),null);
    if(!pending)return [...lines,'미해결 대사 목록 확인 실패 · 자동 점검에서 재확인 필요'];
    const items=pending.filter(o=>w.market==='ALL'||o.market===w.market);
    lines.push('점검 시점 미해결 대사 · 이전 거래일 포함 '+items.length+'건');
    for(const o of items)lines.push(area(o.market)+' '+o.day+' '+o.symbol+' · '+o.note+' · order:'+o.id);
    return lines;
  }).catch(()=>['장전 자료·대사 점검 실패 · 계좌 연결 확인 후 재점검 필요']);
}
