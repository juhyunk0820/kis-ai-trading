import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';

// Version 1 of ops/ax-study.html. Imported expected answers and flags are
// redundant consistency checks, never the source of a grade.
const groups=[
  [['candidate:INT-1'],['order:O-9','journal:1'],['signal:1','intent:1']],
  [['candidate:D-1'],['proposal:D-1']],
  [['disclosure:2026120700009'],['news:N-1'],['disclosure:2026120400001'],['news:N-2'],['disclosure:2026121000001']],
];
const rubric:[string,string[],number][][]=[
  [['매수 신호',['20일 고점 돌파','20일 저점 반등','거래량 감소'],2],
   ['후보의 출처',['채택 전략','수동 주문','장전 AI 판단'],0],
   ['체결 결과',['3주 전량 체결','미체결','2주 부분 체결'],1]],
  [['제한 사유',['종목 비중 한도 초과','주문 시간 초과','예수금 부족'],1],
   ['제안 상태',['오너 확인 대기','자동 승인','오너 거부'],1],
   ['주문 결과',['미제출','접수 후 취소','부분 체결'],0]],
  [['당시 확인 가능했던 공시',['주요사항보고서','나중 공시','판단 뒤에 받은 공시','12월 7일 접수분까지 모두'],2],
   ['당시 사용 가능했던 뉴스',['N-1만','N-2만','두 건 모두'],1]],
];

function check(ok:unknown):asserts ok {
  if(!ok)throw Error('직접 측정 기록의 형식 또는 검산 결과가 일치하지 않습니다.');
}
function fields(x:unknown,names:string){
  check(x&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype);
  check(equal(Object.keys(x).sort(),names.split(' ').sort()));
  return x as Record<string,unknown>;
}
function number(x:unknown,integer=true){
  check(typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=Number.MAX_SAFE_INTEGER/6&&(!integer||Number.isInteger(x)));
  return x;
}
function ids(x:unknown){
  check(Array.isArray(x)&&x.length<=100&&new Set(x).size===x.length&&
    x.every(s=>typeof s==='string'&&/^[\w.:-]{1,128}$/.test(s)));
  return x as string[];
}

function inspectTrial(input:unknown,index:number){
  const x=fields(input,'id method humanMs corrections hidden openedRefs model passed result');
  const q=index%3;
  check(x.id==='Q'+(q+1)&&(x.method==='ax'||x.method==='manual')&&typeof x.hidden==='boolean');
  const opened=ids(x.openedRefs);
  const allowed=x.method==='ax'?groups.flat(2):[...groups[q].flat(),...(q===2?['order:O-9','candidate:INT-1']:[])];
  check(opened.every(ref=>allowed.includes(ref)));
  let modelMs=0,failed=false;
  if(x.method==='manual')check(x.model===null);
  else {
    const m=fields(x.model,'model calls elapsedMs failed promptVersion sourceIds inputTokens outputTokens cachedTokens costUsd');
    check(typeof m.model==='string'&&!!m.model.trim()&&m.model.length<=160&&typeof m.failed==='boolean');
    check(m.promptVersion===null||typeof m.promptVersion==='string'&&m.promptVersion.length<=160);
    ids(m.sourceIds);
    check(number(m.calls)<=6);
    for(const v of [m.inputTokens,m.outputTokens,m.cachedTokens])if(v!==null)number(v);
    if(m.inputTokens!==null&&m.cachedTokens!==null)check(number(m.cachedTokens)<=number(m.inputTokens));
    if(m.costUsd!==null)number(m.costUsd,false);
    modelMs=number(m.elapsedMs,false);
    failed=m.failed;
  }
  const result=x.result;
  check(Array.isArray(result)&&result.length===rubric[q].length);
  const facts=rubric[q].map(([name,options,source],i)=>{
    const f=fields(result[i],'name answer correct sourceRefs viewed supported expectedAnswer requiredRefs');
    check(f.name===name&&(f.answer===null||typeof f.answer==='string'&&options.includes(f.answer)));
    check(f.expectedAnswer===options[0]&&equal(f.requiredRefs,groups[q][source]));
    const selected=ids(f.sourceRefs);
    check(!selected.length||groups[q].some(set=>equal(set,selected)));
    const viewed=selected.length>0&&selected.every(s=>opened.includes(s));
    const correct=f.answer===options[0];
    const supported=correct&&viewed&&equal(selected,groups[q][source]);
    check(f.viewed===viewed&&f.correct===correct&&f.supported===supported);
    return {correct,supported};
  });
  const passed=!failed&&facts.every(f=>f.supported);
  check(passed===x.passed);
  return {id:x.id,method:x.method,humanMs:number(x.humanMs),corrections:number(x.corrections),hidden:x.hidden,
    modelMs,failed,passed,facts};
}

// No signature exists in v1. Report self-declared timing only; discard replies,
// selections, model metadata and raw source references after validation.
export function reviewStudy(input:unknown) {
  const x=fields(input,'version study startedAt attempts pairs summary meanHumanDifferenceMs');
  const {startedAt,attempts}=x;
  check(x.version===1&&x.study==='KIS AX paired review');
  check(typeof startedAt==='string'&&Number.isFinite(Date.parse(startedAt))&&new Date(startedAt).toISOString()===startedAt);
  check(Array.isArray(attempts)&&attempts.length===6);
  const rows=attempts.map(inspectTrial);
  check(rows.every((r,i)=>i===0||rows[i-1].method!==r.method));
  const totals=(['manual','ax'] as const).map(method=>{
    const samples=rows.filter(r=>r.method===method),facts=samples.flatMap(r=>r.facts);
    const missing=facts.filter(f=>!f.supported).length;
    const sum=(key:'humanMs'|'modelMs'|'corrections')=>samples.reduce((n,r)=>n+r[key],0);
    return {method,completed:samples.length,passed:samples.filter(r=>r.passed).length,humanMs:sum('humanMs'),
      modelMs:sum('modelMs'),corrections:sum('corrections'),facts:facts.length,correct:facts.filter(f=>f.correct).length,
      missing,missingPct:missing/facts.length*100};
  });
  const pairs=['Q1','Q2','Q3'].map(id=>{
    const [a,b]=['manual','ax'].map(m=>rows.find(r=>r.method===m&&r.id===id)!);
    const hidden=a.hidden||b.hidden;
    return {id,manualMs:a.humanMs,axMs:b.humanMs,modelMs:b.modelMs,hidden,eligible:a.passed&&b.passed&&!hidden,
      differenceMs:a.humanMs-b.humanMs};
  });
  const eligible=pairs.filter(p=>p.eligible);
  const mean=eligible.length?Math.round(eligible.reduce((n,p)=>n+p.differenceMs,0)/eligible.length):null;
  check(equal(x.pairs,pairs)&&equal(x.summary,totals)&&x.meanHumanDifferenceMs===mean);
  const canonical=JSON.stringify(input,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  check(Buffer.byteLength(canonical)<=65536);
  const fingerprint=createHash('sha256').update(canonical).digest('hex');
  const summary=totals.map(t=>({...t,hidden:rows.filter(r=>r.method===t.method&&r.hidden).length,
    modelFailures:rows.filter(r=>r.method===t.method&&r.failed).length}));
  return {fingerprint,startedAt,summary,pairs,eligiblePairs:eligible.length,meanHumanDifferenceMs:mean,source:'self_reported' as const};
}
