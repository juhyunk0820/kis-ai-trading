// Offline evidence-only comparison. Neither answer keys nor provider clients cross into an arm.
import {fingerprint, questionInput, questionList, setVersion, type QuestionInput} from './quality-cases.ts';
import {resolveEvidence} from './quality-evidence.ts';
import {reportCaseIds, reportInput, reportSetVersion, type ReportInput} from './quality-report.ts';

export const graphBaseline = {
  commit:'ae9cefe3499a5dc3be3e38318b66d7a7fc594db0',
  questions:'156aea42d21f6a754066d24dfab85af5ad56aa0cba50977f14d196bb5f6a9f26',
  reports:'974e4b5cebeb69ddf7988153c6e534f6fd8adc6710fe03d16fdf362d905272b1',
  acceptance:'76a856fd1ea9df385ccf3bd2728d4b8e53ce014b60334c2a0c606d39f623830e'
} as const;

export type ReplayInput = QuestionInput | ReportInput;
type Acceptance = {id:string;question:string;family:string;arrange:string};

// G cases describe adversarial fixtures. Only the builder receives "arrange"; it must
// construct actual records before measuring retrieval. Do not score specifications.
export function graphPlan(specs:Acceptance[]) {
  if(setVersion!==graphBaseline.questions || reportSetVersion!==graphBaseline.reports ||
      specs.length!==24 || fingerprint(specs)!==graphBaseline.acceptance)throw Error('비교 자료 버전 불일치');
  const inputs:ReplayInput[]=[...questionList().map(q=>questionInput(q.id)),...reportCaseIds.map(reportInput)];
  return {inputs, fixtures:specs.map(({id,question,family,arrange})=>({id,question,family,arrange})),
    version:fingerprint([graphBaseline,inputs])};
}

export type BenchArm = 'A'|'B';
export function replayPair(input:ReplayInput, ordinal:number, repeat=0) {
  if(!Number.isSafeInteger(ordinal)||ordinal<0||!Number.isSafeInteger(repeat)||repeat<0) throw Error('잘못된 비교 순서');
  const asOf = Date.parse(input.asOf), cutoff='cutoff' in input ? Date.parse(input.cutoff) : asOf;
  if(!Number.isFinite(asOf)||!Number.isFinite(cutoff)||cutoff>asOf)throw Error('잘못된 시각');
  const sourceHash=fingerprint(input);
  const pairId=fingerprint([graphBaseline,sourceHash,repeat]);
  const arms:BenchArm[]=(ordinal+repeat)%2 ? ['B','A'] : ['A','B'];
  return arms.map(arm=>({
    arm, pairId, sourceHash, repeat, input:structuredClone(input),
    now:()=>new Date(asOf), cutoff:()=>new Date(cutoff)
  }));
}

// The same v0.6 resolver and supervisor serialization used by the locked evaluator.
// This feeds already selected fixtures. It cannot measure SQL retrieval or GPT accuracy.
type Serialize = (id:string,rows:unknown)=>{text:string;data:unknown};
export function baselineReceipt(input:ReplayInput,serialize:Serialize) {
  const denied='access' in input && input.access!=='owner';
  const selected=denied?[]:'records' in input?resolveEvidence(input).delivered:input.sources;
  const frame=denied?null:serialize(input.id,selected);
  const sent=Array.isArray(frame?.data)?frame.data:[];
  return {
    denied, selected:selected.map(r=>r.ref), delivered:sent.map(r=>r.ref as string),
    frameHash:frame?fingerprint(frame.text):null, truncated:sent.length!==selected.length,
    method:'fixed-source' as const
  };
}
