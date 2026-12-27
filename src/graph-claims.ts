import {fingerprint} from './quality-cases.ts';
import {uniqueFacts,type Fact} from './graph-facts.ts';
import {eligibleAt} from './graph-target.ts';

export type Evidence=Fact & {id:string};
export type Claim={id:string;text:string;group:Fact['group'];factIds:string[]};
export function modelRows(facts:Evidence[]){
  return facts.map(({id,subject,label,value,unit,group})=>({id,subject,label,value,unit,group}));
}
export function evidenceFrame(facts:Fact[],at:Date){
  const rows:Evidence[]=[];
  for(const f of uniqueFacts(facts)){
    if(!eligibleAt(at.toISOString(),[f.knownAt])||!f.root||!f.subject||!f.field||!f.label||
       f.path.length<2||f.path.length>5||f.path.some(s=>!s)||new Set(f.path).size!==f.path.length||
       (typeof f.value!=='string'&&!Number.isFinite(f.value)))throw Error('invalid evidence');
    rows.push({...f,id:'F'+(rows.length+1)});
  }
  // Do not cut individual facts or drop a contradictory source to make a prompt fit.
  if(rows.length>24||Buffer.byteLength(JSON.stringify(modelRows(rows)))>12000||
    new Set(rows.flatMap(r=>r.path)).size>80||rows.reduce((n,r)=>n+r.path.length-1,0)>120)throw Error('narrow');
  return rows;
}
const amount=(f:Evidence)=>(typeof f.value==='number'?f.value.toLocaleString('ko-KR',{maximumFractionDigits:8}):f.value)+(f.unit?' '+f.unit:'');
export function validateClaims(facts:Evidence[],ordered:string[],digest:string){
  if(digest!==fingerprint(facts)||ordered.length!==facts.length||new Set(ordered).size!==facts.length||
    !facts.every(f=>ordered.includes(f.id)))throw Error('unverified selection');
  const claims:Claim[]=[],used=new Set<string>();
  const push=(rows:Evidence[],text:string,group:Claim['group'])=>{
    const factIds=rows.map(f=>f.id);
    claims.push({id:'S'+(claims.length+1),text,group,factIds});
    factIds.forEach(id=>used.add(id));
  };
  const subject=(f:Evidence)=>f.subject==='portfolio'?'계좌':f.subject==='US'?'미국':f.subject==='KR'?'국내':f.subject;
  const sorted=ordered.map(id=>facts.find(f=>f.id===id)!);
  for(const f of sorted){
    if(used.has(f.id))continue;
    const prefix=subject(f)+' · ';
    const others=facts.filter(o=>o.subject===f.subject&&o.field===f.field&&o.group===f.group&&o.unit===f.unit&&o.knownAt===f.knownAt);
    if(typeof f.value==='number'&&others.some(o=>o.value!==f.value)){
      push(others,prefix+f.label+' 자료 상충 · '+others.map(amount).join(' / ')+' · 확인 보류','limit');continue;
    }
    if(f.field==='filled'&&!f.subject.startsWith('order:')){
      const qty=facts.find(q=>q.subject===f.subject&&q.root===f.root&&q.field==='quantity'&&
        q.unit==='주'&&f.unit==='주'&&q.path.every((v,i)=>v===f.path[i]));
      if(!qty||!f.path.at(-1)?.startsWith('observation:')||!Number.isSafeInteger(f.value)||!Number.isSafeInteger(qty.value)||
          +f.value<0||+f.value>+qty.value||+qty.value<=0)throw Error('unlinked fill');
      push([qty,f],prefix+'주문 '+amount(qty)+' 중 누적 체결 '+amount(f),f.group);continue;
    }
    if(f.field==='quantity'&&facts.some(x=>x.field==='filled'&&x.subject===f.subject&&x.root===f.root))continue;
    if(f.field==='delivery'){
      const source=facts.find(o=>o.field==='edition'&&o.root===f.root&&o.subject===f.subject&&
        o.path[1]===f.path[2]&&o.path[2]===f.path[3]&&Date.parse(o.knownAt)<=Date.parse(f.knownAt));
      if(!source)throw Error('unlinked edition');
      push([f,source],prefix+f.label+' · '+f.value+' ('+source.revision+'판) · '+source.value,f.group);
      continue;
    }
    push([f],prefix+f.label+' · '+amount(f),f.group);
  }
  return claims;
}
