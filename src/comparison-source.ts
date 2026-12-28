import {bindScope,ontologyEnabled,type Reader} from './ontology.ts';
import {goodCapture} from './ontology-plan.ts';
import {delivery} from './ontology-proof.ts';
import {recordings,inspectReplay} from './quality-replay.ts';
import {replayHash} from './model.ts';
import {marketClock} from './market-calendar.ts';
import type {EvaluationCapture} from './strategy.ts';

type Price={symbol:string;day:string;close:number;revision:number;observed:string;source:string};
export type FrozenSource={
  marker:string;day:string;market:'KR'|'US';eventHash:string;replay:string;cutoff:string;
  model:string;prompt:string;strategy:string;strategyVersion:number|null;
  inputHash:string;decisionTime:string;sessionClose:string;prices:Price[];
  docs:{edition:string;source:string;path:string;symbols:string[]}[];
  items:Pick<EvaluationCapture['inputs'][number],'symbol'|'ref'|'exchange'|'side'|'kind'>[];
};
export type Verified={ok:true;digest:string;source:FrozenSource;event:EvaluationCapture;archived:boolean};
export type SourceCheck=Verified|{ok:false;reason:string};
const fail=(reason:string):SourceCheck=>({ok:false,reason});
async function atDecision(c:Reader,e:EvaluationCapture){
  return (await c.query<Price>(`SELECT p.symbol,p.day::text,p.close::float8,p.revision,
      to_char(p.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed,p.source
    FROM jsonb_to_recordset($1::jsonb) s(symbol text,"closeDay" date)
    CROSS JOIN LATERAL (SELECT * FROM price_revisions
      WHERE market=$2 AND kind='stock' AND symbol=s.symbol AND day=s."closeDay"
        AND observed_at<=$3 AND session_close<=$3 ORDER BY revision DESC LIMIT 1) p
    ORDER BY p.symbol`,[JSON.stringify(e.inputs.map(i=>({symbol:i.symbol,closeDay:i.closeDay}))),e.market,e.marketCutoff])).rows;
}

// Called within one account-scoped transaction. Writes are explicit, never a side effect of reading a result.
export async function sourceCheck(c:Reader,scope:string,marker:string,now:Date,freeze:boolean|'inspect'=false):Promise<SourceCheck>{
  const row=(await c.query(`SELECT e.event,e.market,e.trading_date::text AS day,e.captured_digest,
      encode(sha256(convert_to(e.event::text,'UTF8')),'hex') AS hash,
      w.key IS NOT NULL AS committed,s.digest,s.snapshot,
      p.request IS NULL AND p.response IS NULL AND (p.archived_key IS NOT NULL OR p.purged_at IS NOT NULL) AS archived
    FROM evaluation_runs e LEFT JOIN worker_state w ON w.key=e.marker AND w.updated_at<=$3
    LEFT JOIN comparison_sources s ON s.scope=$1 AND s.marker=e.marker
    LEFT JOIN ai_payloads p ON p.call_id::text=e.event#>>'{call,callId}'
    WHERE e.marker=$2 AND e.recorded_at<=$3`,[scope,marker,now])).rows[0];
  if(!row)return fail('판단 원본 누락');
  if(!row.committed)return fail('장전 실행 기록 누락');
  const e:EvaluationCapture=row.event;
  if(!goodCapture(e,marker)||!e.marketCutoff||e.market!==row.market||e.day!==row.day||
     !e.strategyHash||!e.call.inputHash||!e.call.promptVersion||
     (row.captured_digest&&row.hash!==row.captured_digest))return fail('판단 원본 판본 불일치');
  const old:FrozenSource|undefined=row.snapshot;
  const sessionClose=old?.sessionClose??marketClock(e.market,new Date(e.day+'T12:00Z')).close;
  if(!sessionClose||!(Date.parse(sessionClose)<=+now))return fail('거래 종료 미확인');
  if(old){
    if(old.eventHash!==row.hash||row.digest!==replayHash(old)||old.marker!==marker)return fail('고정 원본 불일치');
    const ids=[...new Set(old.docs.map(d=>d.edition))];
    if(ids.length&&(await c.query(`SELECT 1 FROM ontology_permitted_editions
      WHERE id=ANY($1::uuid[]) AND known_at<=$2`,[ids,old.cutoff])).rowCount!==ids.length)return fail('근거 이용 철회 또는 판본 변경');
    if(!row.archived){
      const [record]=await recordings(marker,c);
      if(!record||!record.matched||replayHash(record)!==old.replay)return fail('전달 기록 변경 또는 누락');
    }
    if(replayHash(await atDecision(c,e))!==replayHash(old.prices))return fail('판단 당시 가격 판본 불일치');
    return {ok:true,digest:row.digest,source:old,event:e,archived:row.archived};
  }
  if(!freeze)return fail('원본 고정 전');
  const [record]=await recordings(marker,c);
  if(!record)return fail('전달 자료 미확인');
  const inspected=inspectReplay(record,now);
  if(!inspected.available)return fail(inspected.reason);
  const responseModel=record.response&&'model' in record.response?record.response.model:null;
  if((responseModel&&responseModel!==e.call.resolvedModel)||e.call.promptVersion!=='session_candidates@'+e.call.promptHash)
    return fail('모델 또는 프롬프트 판본 불일치');
  const proof=await delivery(c,e);
  if(proof.status!=='verified'||proof.docs.some(d=>!d.edition))return fail('당시 전달 근거 미확인');
  const prices=await atDecision(c,e);
  if(prices.length!==e.inputs.length)return fail('판단 당시 가격 누락');
  const source:FrozenSource={marker,day:e.day,market:e.market,eventHash:row.hash,replay:inspected.revision,
    cutoff:e.marketCutoff,model:e.call.resolvedModel||('요청 모델 '+e.call.model+' · 응답 판본 미확인'),prompt:e.call.promptVersion,
    strategy:e.strategyHash,strategyVersion:e.strategyVersion,inputHash:e.call.inputHash,decisionTime:e.decidedAt,
    sessionClose,prices,docs:proof.docs.map(d=>({edition:d.edition!.slice(8),source:d.source,path:d.path,symbols:d.symbols})),
    items:e.inputs.map(({ref,symbol,exchange,kind,side})=>({ref,symbol,exchange,kind,side}))};
  const digest=replayHash(source);
  if(freeze==='inspect')return {ok:true,digest,source,event:e,archived:false};
  const added=await c.query('INSERT INTO comparison_sources(scope,marker,digest,snapshot) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[scope,marker,digest,source]);
  if(!added.rowCount)return sourceCheck(c,scope,marker,now);
  return {ok:true,digest,source,event:e,archived:false};
}
export async function freezeSource(c:Reader,marker:string,now=new Date()){
  if(!ontologyEnabled())return fail('모의 환경 전용');
  return sourceCheck(c,await bindScope(c),marker,now,true);
}
