import {db} from './db.ts';
import {runTool} from './ax-registry.ts';
import {mode} from './config.ts';
import {parseRef} from './semantic/refs.ts';

export function atDecision(q:string) {
  return /그\s*때|그\s*당시|판단\s*(할\s*때|당시|시점|전[에의 ]|재현)|당시|이미\s*알려|그날.*(공시|뉴스|알던)|과거.*(정보|자료|판단)|장전.*(다시|알던)|시점.*(알던|자료)|(?:candidate|order|signal|proposal):[a-zA-Z0-9._:-]+.*재현/u.test(q);
}
export async function replayInput(question:string){
  const typed=question.match(/(?:candidate|signal|order|proposal):[A-Za-z0-9_.:-]{1,80}/g)??[];
  if(typed.length>1)return {note:'한 번에 하나의 후보 또는 주문 참조를 지정하세요.'};
  let ref:string|undefined=typed[0];
  if(!ref){
    const m=/미국|해외/.test(question)?'US':/국내|한국/.test(question)?'KR':null;
    const day=question.match(/\d{4}-\d\d-\d\d/)?.[0];
    const latest=/최근|마지막/.test(question);
    const buy=/매수|샀/.test(question)?'buy':/매도|팔았/.test(question)?'sell':null;
    const orders=/주문|샀|팔았/.test(question);
    const {rows}=await db.query(`SELECT c.id,c.market,c.symbol,c.name,c.trading_date::text AS day
      FROM candidates c WHERE ($1::text IS NULL OR c.market=$1) AND ($2::text IS NULL OR c.side=$2)
      AND ($3::text IS NULL OR c.trading_date::text=$3)
      AND (NOT $4 OR c.trading_date=(now() AT TIME ZONE CASE c.market WHEN 'KR' THEN 'Asia/Seoul' ELSE 'America/New_York' END)::date-1)
      AND (NOT $5 OR EXISTS(SELECT 1 FROM orders o WHERE o.candidate_id=c.id))
      AND (NOT $6 OR c.source='preopen')
      ORDER BY c.created_at DESC,c.id LIMIT 100`,[m,buy,day??null,/어제/.test(question),orders,/장전/.test(question)]);
    const choices=rows.filter(r=>question.toUpperCase().includes(r.symbol)||question.includes(r.name));
    const candidates=choices.length?choices:rows;
    if(!candidates.length)return {note:'조건에 맞는 판단을 확인할 수 없습니다. 거래일과 후보 참조를 확인하세요.'};
    if(!choices.length||(!latest&&choices.length>1)){
      return {note:'재현할 판단을 지정해 주세요. 예시 중 한 건의 참조를 붙여 “당시 자료로 재현해 줘”라고 입력하세요.\n'+
        candidates.slice(0,6).map(c=>'- '+c.day+' '+c.name+' · candidate:'+c.id).join('\n')};
    }
    ref='candidate:'+candidates[0].id;
  }
  if(!parseRef(ref))return {note:'후보 또는 주문 참조를 확인하세요.'};
  const r=await runTool('decision_replay',{ref},{owner:true,ownerChat:true,strictReplay:true,mode,now:()=>new Date()});
  if(!r||typeof r!=='object'||!('knownThen' in r)||'learnedLater' in r||'error' in r)
    return {note:'당시 자료 또는 판단 시각이 확인되지 않습니다. 현재 자료를 대입하지 않았습니다.'};
  const when=(r as {decision?:{at?:string}}).decision?.at;
  return {source:{id:ref,label:'판단 당시 조회 · '+ref+(when?' · '+new Date(when).toISOString():''),data:r}};
}
