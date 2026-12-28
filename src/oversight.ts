import {transaction} from './db.ts';
import {bindScope,ontologyEnabled,type Reader} from './ontology.ts';
import {coverageReview} from './comparison-coverage.ts';
export {coverageReview};
import {GrantError} from './quality-grants.ts';
import {performanceReview} from './oversight-performance.ts';
import {riskReview,unresolvedOrders} from './oversight-risk.ts';

type Metric={label:string;value:string;note:string;state:'ok'|'pending'|'warning'};
type Window={period:string;market:'KR'|'US'|'ALL'};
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
