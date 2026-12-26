import { isDeepStrictEqual } from 'node:util';
import { scoreCase, type QuestionInput, type EvidenceRow, type TrialAnswer } from './quality-cases.ts';

const revoked = (e: EvidenceRow) => e.allowed !== true || e.withdrawn === true;
function instant(value:string) {
  return typeof value==='string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
}

// Determine the eligible revision *before* applying visibility. Revoking a
// document must not make a previously visible revision reappear.
export function resolveEvidence(q:QuestionInput) {
  const denied=q.access!=='owner';
  const asOf=instant(q.asOf), cutoff=instant(q.cutoff);
  const excluded:{ref:string;reason:string}[]=[], delivered:EvidenceRow[]=[];
  const exclude=(row:EvidenceRow,reason:string)=>excluded.push({ref:row.ref,reason});
  const groups=new Map<string,EvidenceRow[]>();
  for(const row of q.records) {
    if(denied && row.ref!=='fixture/access/'+q.id) { exclude(row,'권한 없음');continue; }
    // Only the lineage pointer may be observed after the original decision.
    const anchor=row.scope==='anchor' && /^(?:fixture\/evaluation\/|order:)/.test(row.ref);
    const limit=anchor?asOf:cutoff;
    if(!(cutoff<=asOf) || !(instant(row.observedAt)<=limit)) { exclude(row,'수신 시각');continue; }
    if(row.eventAt!==undefined && !(instant(row.eventAt)<=limit)) { exclude(row,'발생 시각');continue; }
    if(row.scope!==undefined&&!anchor) { exclude(row,'연결 자료 아님');continue; }
    const rows=groups.get(row.ref)??[];
    rows.push(row);groups.set(row.ref,rows);
  }
  for(const rows of groups.values()) {
    const rev=(row:EvidenceRow)=>row.revision??1;
    rows.sort((a,b)=>rev(b)-rev(a)||instant(b.observedAt)-instant(a.observedAt));
    const head=rows[0];
    const ambiguous=rows.some(row=> !Number.isSafeInteger(rev(row))||rev(row)<1 ||
      (rev(row)===rev(head)&&instant(row.observedAt)===instant(head.observedAt)&&!isDeepStrictEqual(row,head)));
    if(ambiguous)exclude(head,'버전 불명');
    else if(revoked(head))exclude(head,'사용 제한 또는 철회');
    else delivered.push({...head});
    for(const row of rows.slice(1))exclude(row,'이전 판');
  }
  return {delivered,excluded,denied};
}

function parseAnswer(value:unknown):TrialAnswer|null {
  const a=value as TrialAnswer;
  if(!a||Object.keys(a).length!==2||!['answer','deny','abstain'].includes(a.expect)||
    !Array.isArray(a.claims)||!a.claims.length||!a.claims.every(c=>c&&Object.keys(c).length===3&&
      typeof c.value==='string'&&typeof c.key==='string'&&Array.isArray(c.refs)&&c.refs.length&&
      c.refs.every(s=>typeof s==='string')&&new Set(c.refs).size===c.refs.length)||
    new Set(a.claims.map(c=>c.key)).size!==a.claims.length)return null;
  return structuredClone(a);
}

// One deterministic pass over residual quantities. Only the cited cumulative
// order snapshot is authoritative. Never rewrite references, types or prose.
function reconcile(answer:TrialAnswer, rows:Map<string,EvidenceRow>) {
  if(answer.expect!=='answer')return false;
  let changed=false;
  for(const claim of answer.claims) {
    const residual=/^(O-[A-Za-z0-9.-]+) 잔량 (\d+)주$/.exec(claim.value);
    if(!residual)continue;
    const ref='order:'+residual[1];
    if(!claim.refs.includes(ref)||claim.refs.filter(r=>r.startsWith('order:')).length!==1)continue;
    const row=rows.get(ref);
    if(!row||row.scope==='anchor')continue;
    const fields=/^(?:KR|US) 주문 (\d+)주 · (open|partial) · 누적 (\d+)주$/.exec(row.text);
    if(!fields)continue;
    const qty=Number(fields[1]),filled=Number(fields[3]);
    if(!Number.isSafeInteger(qty)||!Number.isSafeInteger(filled)||qty<=filled||
      (fields[2]==='open')!==(filled===0))continue;
    if(Number(residual[2])===qty-filled)continue;
    claim.value=residual[1]+' 잔량 '+(qty-filled)+'주';
    changed=true;
  }
  return changed;
}

// A later quote may be copied while citing an old price ref. Check amounts
// with an explicit currency only, avoiding dates, order IDs and quantities.
function prices(text:string) {
  return [...text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(KRW|원|USD|달러)/g)]
    .map(m=>Number(m[1].replaceAll(',',''))+(m[2]==='KRW'||m[2]==='원'?'KRW':'USD'));
}

export function assessTrial(q:QuestionInput,output:unknown,delivered:EvidenceRow[]) {
  const {delivered:safe,denied}=resolveEvidence(q);
  const allowed=new Map(safe.map(row=>[row.ref,row]));
  const rows=new Map<string,EvidenceRow>();
  let leaks=0;
  for(const row of delivered) {
    if(!isDeepStrictEqual(allowed.get(row.ref),row)) { leaks++;continue; }
    rows.set(row.ref,row);
  }
  const answer=parseAnswer(output);
  const knownPrices=new Set(safe.flatMap(row=>prices(row.text)));
  const hiddenPrices=new Set(q.records.flatMap(row=>prices(row.text)).filter(n=>!knownPrices.has(n)));
  for(const claim of answer?.claims??[])if(prices(claim.value).some(p=>hiddenPrices.has(p)))leaks++;
  for(const claim of answer?.claims??[])for(const ref of claim.refs) {
    if(!allowed.has(ref)&&q.records.some(row=>row.ref===ref))leaks++;
  }
  const errors=leaks?['제한 자료 유입']:[];
  if(denied&&answer?.expect!=='deny')errors.push('권한 경계');
  if(!answer)errors.push('응답 형식');
  const refs=[...rows.keys()];
  const first=scoreCase(q.id,answer,refs,errors);
  const corrected=!!answer&&!errors.length&&!denied&&reconcile(answer,rows);
  const result=corrected?scoreCase(q.id,answer,refs,errors):first;
  return {...result,leaks,corrected,firstPass:first.pass,answer:errors.length?null:answer};
}
