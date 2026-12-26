import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export type Fact = { key:string; value:string; refs:string[] };
export type Disposition = 'answer'|'abstain'|'deny';
export type TrialAnswer = { expect:Disposition; claims:Fact[] };
export type EvidenceRow = {
  ref:string; text:string; observedAt:string; eventAt?:string; allowed:boolean;
  withdrawn?:boolean; revision?:number; scope?:'anchor';
};
export type QuestionInput = {
  id:string; question:string; asOf:string; cutoff:string; access:'owner'|'demo'|'expired';
  records:EvidenceRow[];
};
type Key = TrialAnswer & {id:string};
type Item = Pick<QuestionInput,'id'|'question'> & {group:string;expectTools:string[]};
function read<T>(name:string):T {
  return JSON.parse(readFileSync(new URL('../eval/'+name+'.json',import.meta.url),'utf8'));
}
export const fingerprint = (x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const items = read<{questions:Item[]}>('semantic-questions').questions;
const inputs = read<Omit<QuestionInput,'question'>[]>('ax-inputs');
const keys = read<Key[]>('ax-answers');
export const setVersion=fingerprint([items,inputs,keys]);
export const questionList=()=>items.map(({id,question,group})=>({id,question,group}));
export function questionInput(id:string):QuestionInput{
  const item=items.find(t=>t.id===id),raw=inputs.find(t=>t.id===id);
  if(!item||!raw)throw Error('검증 질문 없음');
  const {asOf,cutoff,access,records}=raw;
  if(!Number.isFinite(Date.parse(asOf))||!(Date.parse(cutoff)<=Date.parse(asOf)))throw Error('시험 시계 오류');
  return {id,question:item.question,asOf,cutoff,access,records:structuredClone(records)};
}
// The executor only sees the question and its evidence. The answer key is read in the grader.
function validClaim(x:unknown):x is Fact{
  const f=x as Fact;
  return !!f && typeof f.key==='string' && typeof f.value==='string' && Object.keys(f).length===3 &&
    Array.isArray(f.refs) && f.refs.length>0 && f.refs.every(r=>typeof r==='string') && new Set(f.refs).size===f.refs.length;
}
export function scoreCase(id:string,output:unknown,delivered:readonly string[],violations:string[]=[]){
  const key=keys.find(k=>k.id===id);
  if(!key)throw Error('채점 기준 없음');
  const errors=[...violations],ans=output as TrialAnswer;
  const required=key.claims.length;
  const valid=ans&&Object.keys(ans).length===2&&Array.isArray(ans.claims)&&ans.claims.every(validClaim);
  const claims=valid?ans.claims:[];
  if(!valid||ans.expect!==key.expect)errors.push('응답 분류');
  if(claims.length!==required||new Set(claims.map(c=>c.key)).size!==required)errors.push('사실 수');
  const supported=key.claims.filter(f=>{
    const c=claims.find(v=>v.key===f.key);
    if(!c||c.value.trim()!==f.value.trim()){errors.push('값 '+f.key);return false}
    if(c.refs.length!==f.refs.length||c.refs.some(r=>!delivered.includes(r)||!f.refs.includes(r))){
      errors.push('근거 '+f.key);return false;
    }
    return true;
  }).length;
  return {pass:errors.length===0,required,supported,errors,disposition:key.expect};
}
export function checkSet(){
  if(items.length!==30||inputs.length!==30||keys.length!==30)throw Error('문항 수 오류');
  for(const [i,item] of items.entries()){
    const id='Q'+String(i+1).padStart(2,'0');
    const q=questionInput(id),key=keys[i];
    if(item.id!==id||inputs[i].id!==id||key.id!==id||!key.claims.length||!key.claims.every(validClaim)
      ||new Set(key.claims.map(c=>c.key)).size!==key.claims.length
      ||key.claims.some(c=>c.refs.some(r=>!q.records.some(e=>e.ref===r&&e.allowed)))
      ||(key.expect==='deny')!==(q.access!=='owner')
      ||q.records.some(e=>!e.text||!e.ref||!Number.isFinite(Date.parse(e.observedAt)))) throw Error('시험 자료 불일치 '+id);
  }
  return true;
}
// Local responses are independent of the key at runtime. No provider or database dependency.
export function fixtureReply(input:QuestionInput, replies:ReadonlyMap<string,TrialAnswer>):TrialAnswer {
  const reply=replies.get(input.id);
  if(!reply)throw Error('모의 답변 누락');
  return structuredClone(reply);
}
