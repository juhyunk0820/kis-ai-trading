import {db} from './db.ts';
import {mode} from './config.ts';

type RecordRow=Record<string,unknown>;
const row=(x:unknown):RecordRow=> x&&typeof x==='object'&&!Array.isArray(x)?x as RecordRow:{};
const timestamp=(v:unknown)=> (v instanceof Date || typeof v==='string') && Number.isFinite(+new Date(v)) ? new Date(v).toISOString():null;
const stamp=(v:unknown)=>timestamp(v)?new Date(timestamp(v)!).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false})+' KST':'시각 미상';
export function citation({id,label,data}:{id:string;label:string;data:unknown}){
  const item=row(data),decision=row(item.decision),known=row(item.knownThen);
  const asOf=timestamp(item.asOf??decision.at??item.at);
  const prices:RecordRow[]=[], cutoff=timestamp(decision.cutoff);
  if (cutoff && Array.isArray(known.closes)) for(const v of known.closes.slice(0,5)){
    const p=row(v), knownAt=timestamp(p.knownAt);
    if (typeof p.ref!=='string'||!/^daily:(KR|US):[A-Z0-9.\-]{1,20}:\d{4}-\d{2}-\d{2}$/.test(p.ref)
      ||!Number.isFinite(p.close)||!knownAt||knownAt>cutoff)continue;
    prices.push({ref:p.ref,knownAt:timestamp(p.knownAt),revision:p.revision,close:p.close});
  }
  return {id,label,asOf,revision:Number.isSafeInteger(item.revision)?item.revision:null,
    ...(timestamp(decision.cutoff)?{cutoff:timestamp(decision.cutoff),prices}:{})};
}
const reasons:Record<string,string>={invalid_source:'미전달·오류 출처 제외',invalid_citation:'인용 번호 불일치',
  amount_or_currency:'금액·통화 확인 불가',unsupported_order:'주문 근거 부족',corrected_fill:'원장으로 체결 수량 정정'};

// Read later revisions only when the owner opens this panel. This is never a model tool.
export async function citationDetail(messageId:string){
  const {rows:[check]}=await db.query(`SELECT c.citations,c.issues,c.at,m.as_of FROM chat_messages m
    JOIN ax_claim_checks c ON m.id=c.message_id WHERE m.id::text=$1 AND m.status='answered'
    AND c.mode=$2 ORDER BY c.id DESC LIMIT 1`,[messageId,mode]);
  if(!check)return {then:['이 답변에는 별도 검사 기록이 없습니다. 표시된 출처를 확인하세요.'],now:[]};
  const then=['질문 '+stamp(check.as_of),'근거 검사 '+stamp(check.at)],now:string[]=[];
  for(const source of check.citations){
    then.push(source.label+' · '+source.id+(source.asOf?' · '+stamp(source.asOf):'')+(source.revision?' · '+source.revision+'판':''));
    if(source.cutoff)then.push('자료 마감 '+stamp(source.cutoff)+' · 이후에 수신한 자료와 정정 공시 본문은 제외');
    for(const p of source.prices??[]){
      const [,market,symbol,day]=p.ref.split(':');
      then.push(symbol+' · '+day+' 종가 '+p.close+' · '+p.revision+'판 · 수신 '+stamp(p.knownAt));
      const {rows:[last]}=await db.query(`SELECT close::float8,revision,observed_at FROM price_revisions
        WHERE market=$1 AND symbol=$2 AND day=$3 AND kind='stock' ORDER BY revision DESC LIMIT 1`,[market,symbol,day]);
      now.push(symbol+' · '+day+' · '+(last?last.close+' · '+last.revision+'판 · '+(last.close===p.close?'종가 동일':'종가 변경')+' · '+stamp(last.observed_at):'현재 기록 없음'));
    }
  }
  if(!check.citations.length)then.push('대조 가능한 출처 없음');
  then.push(...check.issues.map((k:string)=>reasons[k]??'근거 확인 필요'));
  return {then,now};
}
