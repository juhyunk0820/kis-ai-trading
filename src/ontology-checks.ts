import {transaction} from './db.ts';
import {bindScope,ontologyEnabled,type Reader} from './ontology.ts';
import type {OrderRequest,Quote} from './kis/types.ts';

type Attempt=OrderRequest&{id:string;exchange:string;tradingDate:string};
type Step={stage:string;at:string};
type Facts={
  available:number|null;quote:Pick<Quote,'price'|'sourceTime'|'receivedAt'>|null;
  mandateVersion:number|null;detail:string|null;steps:Step[];sent:boolean|null;
};
type Result=Facts&{id:string;at:string;status:string;attempts:number|null;quantity:number;limitPrice:number};
const messages:Record<string,string>={
  paused:'자율 주문 일시중지',aigate:'AI 매수 제한',risk:'위험 공시 또는 거래소 제한',mandate:'위임 한도 확인 대기',
  invalid:'주문 조건 오류',closed:'정규장 외',quote:'주문 직전 시세 확인 실패',submitted:'증권사 접수',
  rejected:'증권사 거절',uncertain:'접수 확인 중',error:'주문 전 검사 오류'
};
export function beginCheck(){
  const facts:Facts={available:null,quote:null,mandateVersion:null,detail:null,steps:[],sent:false};
  const step=(stage:string)=>facts.steps.push({stage,at:new Date().toISOString()});
  step('start');
  return {facts,step};
}
export type Check=ReturnType<typeof beginCheck>;
export function finishCheck(intent:Attempt,result:string,check=beginCheck()){
  const {facts,step}=check;
  const previous=facts.steps.at(-1)?.stage;
  if(result==='power'||(result==='error'&&previous==='power')){
    facts.detail=(intent.side==='buy'?'주문 가능 수량':'매도 가능 수량')+(facts.available===null?' 미확인':' 부족');
  }
  if(result==='error'&&previous==='quote')facts.detail='주문 직전 시세 조회 실패';
  if(result==='error'&&facts.sent===null)facts.detail='전송 결과 확인 필요';
  if(result==='submitted'||result==='rejected')facts.sent=true;
  step(result);
  const at=facts.steps.at(-1)!.at;
  // Only coalesce identical short-circuits in a minute. Actual broker observations stay separate.
  const repeat=['paused','aigate','risk','mandate'].includes(result)&&facts.steps.length===2
    ? [at.slice(0,16),result,facts.mandateVersion,facts.detail].join('|'):null;
  return {...facts,candidate:intent.id,market:intent.market,day:intent.tradingDate,symbol:intent.symbol,
    exchange:intent.exchange,side:intent.side,quantity:intent.quantity,price:intent.price,
    at,result,repeat,detail:facts.detail??messages[result]??null};
}
export type FinishedCheck=ReturnType<typeof finishCheck>;

// Diagnostics run only after the quote/claim/send section. They cannot cause a retry.
export async function saveChecks(checks:FinishedCheck[]){
  if(!checks.length||!ontologyEnabled())return;
  try{
    await transaction(async c=>{
      await c.query("SET LOCAL lock_timeout='100ms'; SET LOCAL statement_timeout='800ms'");
      await bindScope(c,true);
      await c.query(`INSERT INTO ontology_checks(candidate_id,observed_at,last_seen,status,sent,available,
          detail,mandate_version,quote,steps,quantity,limit_price,repeat_key)
        SELECT c.id,t.at,t.at,t.result,t.sent,t.available,t.detail,t."mandateVersion",t.quote,t.steps,t.quantity,t.price,t.repeat
        FROM jsonb_to_recordset($1::jsonb) AS t(candidate text,market text,day date,symbol text,exchange text,
          side text,quantity integer,price numeric,at timestamptz,result text,sent boolean,available numeric,
          detail text,"mandateVersion" integer,quote jsonb,steps jsonb,repeat text)
        JOIN candidates c ON (c.id,c.market,c.symbol,c.exchange,c.trading_date,c.side,c.quantity,c.price)=
          (t.candidate,t.market,t.symbol,t.exchange,t.day,t.side,t.quantity,t.price)
        ON CONFLICT(candidate_id,repeat_key) DO UPDATE SET
        last_seen=greatest(ontology_checks.last_seen,excluded.last_seen),attempts=ontology_checks.attempts+1`,
        [JSON.stringify(checks)]);
    });
  }catch{console.warn('주문 검사 이력 저장 대기');}
}

export async function readChecks(c:Reader,candidateId:string,asOf:Date){
  return (await c.query<Result&{at:Date|string}>(`SELECT id,
      CASE WHEN last_seen<=$2 THEN last_seen ELSE observed_at END AS at,
      CASE WHEN last_seen<=$2 THEN attempts END attempts,
      status,sent,available::float8,detail,mandate_version AS "mandateVersion",quote,steps,quantity,limit_price::float8 AS "limitPrice"
    FROM ontology_checks WHERE candidate_id=$1 AND observed_at<=$2
    ORDER BY at DESC,seq DESC LIMIT 100`,[candidateId,asOf])).rows.map(r=>({...r,at:new Date(r.at).toISOString()}));
}
