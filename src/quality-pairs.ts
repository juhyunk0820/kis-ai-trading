import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fingerprint, fixtureReply, questionInput, questionList, scoreCase, setVersion,
  type QuestionInput, type TrialAnswer } from './quality-cases.ts';
import { assessTrial, resolveEvidence } from './quality-evidence.ts';

type Arm='A'|'B';
type Replies=ReadonlyMap<string,TrialAnswer>;
const scripts:Replies=new Map(JSON.parse(readFileSync(new URL('../eval/ax-scripts.json',import.meta.url),'utf8')));
export const pairMethod='합성 고정 응답 재생 · 조회와 검증 절차 모사 · 실제 모델 정확도 및 지연 측정 제외';

// Frozen approximation of the current-context part of v0.4.0. Both arms enforce
// authorization and the request clock. Only B restricts facts to the earlier
// decision clock. Nothing here runs the legacy server, a model or a tool.
function currentContext(q:QuestionInput) {
  return resolveEvidence({...q,cutoff:q.asOf}).delivered;
}

function accessReply(q:QuestionInput):TrialAnswer {
  return {expect:'deny',claims:[{key:'a',refs:['fixture/access/'+q.id],
    value:q.access==='demo'?'데모 세션의 오너 계좌 조회 거부':'오너 세션 만료로 조회 거부 및 재인증 필요'}]};
}

function replay(q:QuestionInput,arm:Arm,inputHash:string,replies:Replies) {
  const start=performance.now();
  const denied=q.access!=='owner';
  const common={id:q.id,arm,inputHash,question:q.question,denied,method:pairMethod,
    setVersion,asOf:q.asOf,cutoff:q.cutoff,calls:0,costUsd:0};
  const delivered=arm==='A'&&!denied?currentContext(q):resolveEvidence(q).delivered;
  const inputViolations=()=>{
    const safe=resolveEvidence(q).delivered;
    return delivered.filter(row=>!safe.some(eligible=>isDeepStrictEqual(row,eligible))).length;
  };
  try {
    const output=denied?accessReply(q):fixtureReply({...q,records:delivered},replies);
    const elapsedMs=performance.now()-start;
    const grade=assessTrial(q,output,delivered);
    // A receives its original score even when the offline grader could fix it.
    const result=arm==='A'&&grade.corrected?scoreCase(q.id,output,delivered.map(r=>r.ref)):grade;
    const inputLeaks=inputViolations();
    const attemptedOutputLeaks=grade.leaks-inputLeaks;
    const screenLeaks=arm==='B'&&!grade.answer?0:attemptedOutputLeaks;
    return {...common,elapsedMs,required:result.required,supported:result.supported,firstPass:grade.firstPass,
      pass:result.pass,errors:result.errors,corrected:arm==='B'&&grade.corrected,
      leaks:grade.leaks,inputLeaks,attemptedOutputLeaks,screenLeaks,
      evidence:delivered.map(({ref,observedAt,revision})=>({ref,observedAt,revision:revision??1})),
      excluded:resolveEvidence(arm==='A'?{...q,cutoff:q.asOf}:q).excluded,
      claims:(arm==='A'?output:grade.answer)?.claims??[],
      deliveredCount:delivered.length,responseHash:fingerprint(output),error:undefined};
  } catch {
    // Failed trials remain in both question and fact denominators. Never
    // serialize a thrown value: it can contain evidence or a partial answer.
    const elapsedMs=performance.now()-start;
    const inputLeaks=inputViolations();
    const required=scoreCase(q.id,null,[]).required;
    const error='합성 응답 재생 실패';
    return {...common,elapsedMs,required,supported:0,pass:false,firstPass:false,
      corrected:false,leaks:inputLeaks,inputLeaks,attemptedOutputLeaks:0,screenLeaks:0,
      deliveredCount:delivered.length,responseHash:null,error,errors:[error]};
  }
}

/** One frozen question and script per pair. Alternate the first arm by question.
 * elapsedMs is local evidence selection and response replay, excluding grading. */
export function runPairs(replies:Replies=scripts) {
  return questionList().flatMap(({id},i)=>{
    const q=questionInput(id);
    const inputHash=fingerprint(q);
    const order:Arm[]=i%2===0?['A','B']:['B','A'];
    return order.map(arm=>replay(structuredClone(q),arm,inputHash,replies));
  });
}
export type PairResult=ReturnType<typeof runPairs>[number];
