// One frozen question set, one A/B run. Repetitions must be compared separately.
// No credential, provider, clock or production data dependency.
export type Attempt = {
  id:string; arm:'A'|'B'; pass:boolean; firstPass:boolean; leaks:number; corrected:boolean;
  required:number; supported:number; elapsedMs:number; costUsd:number|null; calls:number;
  error?:string; denied:boolean;
};

const sum = (xs:number[])=>xs.reduce((a,b)=>a+b,0);
const usd = (x:number)=>Number(x.toFixed(12));
const count = (x:number)=>Number.isSafeInteger(x) && x>=0;
function median(xs:number[]) {
  if (!xs.length) return null;
  const sorted=[...xs].sort((a,b)=>a-b), i=Math.floor(xs.length/2);
  return xs.length%2?sorted[i]:(sorted[i-1]+sorted[i])/2;
}
function passed(t:Attempt) {
  return t.pass && !t.error && !t.leaks && t.supported===t.required;
}
function summarize(rows:Attempt[], total:number) {
  // Wrong answers completed without transport errors count towards latency.
  const completed=rows.filter(t=>!t.error);
  const durations=completed.map(t=>t.elapsedMs).sort((a,b)=>a-b);
  const evidence=rows.filter(t=>!t.denied);
  const required=sum(evidence.map(t=>t.required)),supported=sum(evidence.map(t=>t.supported));
  const knownCostUsd=usd(sum(rows.map(t=>t.costUsd??0)));
  const unpriced=rows.filter(t=>t.costUsd===null).length;
  const pass=rows.filter(passed).length;
  return {
    total,attempted:rows.length,missing:total-rows.length,pass,failed:rows.length-pass,
    passRate:rows.length===total?pass/total:null,
    errors:rows.filter(t=>t.error).length,
    timeouts:rows.filter(t=>/timeout|timed?\s*out|시간\s*초과/i.test(t.error??'')).length,
    completed:completed.length,median:median(durations),p95:durations[Math.ceil(.95*durations.length)-1]??null,
    required,supported,coverage:required && rows.length===total?supported/required:null,
    denied:rows.filter(t=>t.denied).length,deniedPass:rows.filter(t=>t.denied && passed(t)).length,
    firstPass:rows.filter(t=>t.firstPass && !t.leaks && !t.error).length,
    corrected:rows.filter(t=>t.corrected).length,
    recovered:rows.filter(t=>t.corrected && !t.firstPass && passed(t)).length,
    correctionFailed:rows.filter(t=>t.corrected && !passed(t)).length,
    leaks:sum(rows.map(t=>t.leaks)),calls:sum(rows.map(t=>t.calls)),
    knownCostUsd,unpriced,costUsd:unpriced || !rows.length?null:knownCostUsd,
  };
}

export function compareMetrics(attempts:Attempt[],ids:string[]) {
  const requested=new Set(ids);
  if (!ids.length || requested.size!==ids.length || ids.some(id=>typeof id!=='string'||!id.trim()))
    throw Error('문항 ID 누락 또는 중복');
  const arms={A:new Map<string,Attempt>(),B:new Map<string,Attempt>()};
  for (const t of attempts) {
    if (!requested.has(t.id) || (t.arm!=='A' && t.arm!=='B')) throw Error('시험 범위 밖의 문항 또는 경로');
    if (arms[t.arm].has(t.id)) throw Error('같은 경로의 문항 중복');
    if (![t.pass,t.firstPass,t.corrected,t.denied].every(x=>typeof x==='boolean') ||
        ![t.leaks,t.required,t.supported,t.calls].every(count) || t.supported>t.required ||
        !Number.isFinite(t.elapsedMs) || t.elapsedMs<0 ||
        (t.costUsd!==null && (!Number.isFinite(t.costUsd)||t.costUsd<0)) ||
        (t.error!==undefined && (typeof t.error!=='string' || !t.error.trim()))) throw Error('시험 측정값 오류');
    arms[t.arm].set(t.id,t);
  }
  const bothPass:string[]=[],bothFail:string[]=[],regressions:string[]=[],improvements:string[]=[],missing:string[]=[];
  const latencyDiff:number[]=[],costDiff:number[]=[];
  for (const id of ids) {
    const left=arms.A.get(id),right=arms.B.get(id);
    if (!left || !right) {missing.push(id); continue;}
    if (left.required!==right.required || left.denied!==right.denied) throw Error('대조할 채점 기준이 다릅니다.');
    if (passed(left)) (passed(right)?bothPass:regressions).push(id);
    else (passed(right)?improvements:bothFail).push(id);
    if (!left.error && !right.error) {
      latencyDiff.push(right.elapsedMs-left.elapsedMs);
      if (left.costUsd!==null && right.costUsd!==null) costDiff.push(right.costUsd-left.costUsd);
    }
  }
  const a=summarize([...arms.A.values()],ids.length),b=summarize([...arms.B.values()],ids.length);
  const complete=missing.length===0;
  // Paired deltas are B minus A. Include every attempt in the arm totals, even timeouts.
  const paired={
    elapsedPairs:latencyDiff.length,medianDeltaMs:median(latencyDiff),
    pricedPairs:costDiff.length,costDeltaUsd:costDiff.length?usd(sum(costDiff)):null,
  };
  const reviewBlocks:string[]=[];
  if (!complete) reviewBlocks.push('미실행 문항');
  if (a.errors || b.errors) reviewBlocks.push('실행 오류');
  if (a.leaks || b.leaks) reviewBlocks.push('시점·권한 위반');
  if (a.unpriced || b.unpriced) reviewBlocks.push('비용 미확정');
  if (regressions.length) reviewBlocks.push('개별 문항 회귀');
  if (complete && b.pass<a.pass) reviewBlocks.push('통과 건수 감소');
  if (complete && b.supported<a.supported) reviewBlocks.push('근거 충족 감소');
  if (b.denied>b.deniedPass) reviewBlocks.push('권한 거부 시험 실패');
  // This module cannot certify the real model, owner thresholds or execution isolation.
  reviewBlocks.push('오프라인 비교 전용 · 실제 모델 검증 및 오너 승인 필요');
  return {a,b,complete,missing,bothPass,bothFail,regressions,improvements,paired,reviewBlocks,canPromote:false as const};
}
