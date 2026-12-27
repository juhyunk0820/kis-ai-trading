import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evidenceFrame,validateClaims} from '../src/graph-claims.ts';
import {fingerprint} from '../src/quality-cases.ts';
import type {Fact} from '../src/graph-facts.ts';
const at=new Date('2025-01-02T12:00:00Z');
const q:Fact={subject:'NVDA',field:'quantity',value:5,unit:'주',root:'order:A',path:['C','order:A'],knownAt:at.toISOString(),label:'주문',group:'outcome'};
const f:Fact={...q,field:'filled',value:2,path:[...q.path,'observation:1']};
test('G17–20 · 수치와 주문 경로, 지문, 중복과 반대 근거를 실제 전송 범위에서 검증',()=>{
 const facts=evidenceFrame([q,f,f],at);
 const hash=fingerprint(facts);
 assert.equal(facts.length,2);
 assert.deepEqual(validateClaims(facts,['F2','F1'],hash)[0].factIds,['F1','F2']);
 for(const ids of [['F1'],['F1','F3'],['F1','F1']])assert.throws(()=>validateClaims(facts,ids,hash));
 assert.throws(()=>validateClaims(facts,['F1','F2'],'stale'));
 for(const change of [{unit:'USD'},{root:'order:B'},{path:['C','order:B','observation:1']},{value:6},{subject:'AMD'}]){
   const x=evidenceFrame([q,{...f,...change}],at);
   assert.throws(()=>validateClaims(x,['F1','F2'],fingerprint(x)));
 }
 const conflict=evidenceFrame([q,{...q,root:'source:B',value:4}],at);
 assert.equal(validateClaims(conflict,['F2','F1'],fingerprint(conflict))[0].group,'limit');
 assert.throws(()=>evidenceFrame([q],new Date(+at-1)));
 assert.throws(()=>evidenceFrame([q,{...f,path:['x','x']}],at));
 assert.throws(()=>evidenceFrame(Array.from({length:25},(_,value)=>({...q,value})),at));
});
