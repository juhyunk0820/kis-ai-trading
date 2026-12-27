import {allowedNews} from './news-permission.ts';
import {db} from './db.ts';
import {marketClock} from './market-calendar.ts';
import {replayHash} from './model.ts';
import {GrantError} from './quality-grants.ts';
import type {EvaluationCapture} from './strategy.ts';

type Article={id:string;title:string;date?:string;url?:string;summary?:string;symbols?:string[]};
type Input={market:string;day:string;news:Article[];articles:Article[];aiGate?:{status:string};
  inputs:{ref:string;symbol:string;company:string;close:number;closeDay?:string;held:number|null;
    buyAllowed?:boolean;brokerBuyableShares?:number|null;estimatedCashShares:number|null}[]};
type Pick={ref:string;side:string;quantity:number;reason:string;limitPct:number};
type Recording={
  marker:string;market:'KR'|'US';day:string;event:EvaluationCapture|null;matched:boolean;
  request:{model:string;input:Input;truncated?:boolean;tools?:unknown}|null;
  response:{status:string;output:{type:string;content?:{type:string;text:unknown}[]}[]}|null;
};
type Change={ref:string;symbol:string;original:string;simulated:string;quantityBefore:number;quantityAfter:number;
  risk:string|null;originalRisk:string|null};
function verify(ok:unknown,reason:string):asserts ok{if(!ok)throw new GrantError(409,reason);}

// One SQL snapshot, never search today's data for replacements. Only retrieve
// inputs from the original receipt, not post-decision outcomes or current quotes.
export async function recordings(marker:string|null,c:import('./ontology.ts').Reader=db) {
  return (await c.query<Recording>(String.raw`WITH plans AS (
    SELECT key AS marker,substring(key,6,2) AS market,right(key,10) AS day FROM worker_state
      WHERE key ~ '^plan-(KR|US)-[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    UNION SELECT marker,market,trading_date::text FROM evaluation_runs
  ), recent AS (SELECT * FROM plans WHERE $1::text IS NULL OR marker=$1 ORDER BY day DESC,market LIMIT 40)
  SELECT z.*,e.event,p.request,p.response,
    COALESCE(c.ok AND c.role='preopen' AND c.task='session_candidates'
      AND c.model=e.event#>>'{call,model}' AND c.trace_id=e.event#>>'{call,traceId}'
      AND c.prompt_version=e.event#>>'{call,promptVersion}'
      AND v.hash=e.event#>>'{call,promptHash}' AND v.task=c.task
      AND v.instructions=p.request->>'instructions' AND v.schema=p.request#>'{text,format,schema}'
      AND p.request#>>'{text,format,name}'=c.task AND cardinality(v.tools)=0
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(e.event->'inputs') AS i WHERE
          (SELECT pr.close::float8 FROM price_revisions pr
            WHERE pr.market=e.market AND pr.kind='stock' AND pr.symbol=i->>'symbol'
            AND pr.day=(i->>'closeDay')::date AND pr.observed_at<=(e.event#>>'{call,requestedAt}')::timestamptz
            ORDER BY pr.revision DESC LIMIT 1) IS DISTINCT FROM (i->>'close')::float8)
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements((p.request#>'{input,news}')||(p.request#>'{input,articles}')) AS doc
        WHERE NOT EXISTS(SELECT 1 FROM research r WHERE r.id=doc->>'id' AND ${allowedNews}
          AND r.title=doc->>'title' AND r.as_of<=(e.event#>>'{call,requestedAt}')::timestamptz
          AND r.received_at<=(e.event#>>'{call,requestedAt}')::timestamptz
          AND (NOT (doc ? 'url') OR (r.source_url=doc->>'url' AND r.summary=doc->>'summary'
            AND r.as_of=(doc->>'date')::timestamptz)))),false) AS matched
    FROM recent z LEFT JOIN evaluation_runs e ON e.marker=z.marker
    LEFT JOIN ai_calls c ON c.id::text=e.event#>>'{call,callId}'
    LEFT JOIN ai_payloads p ON p.call_id=c.id
    LEFT JOIN prompt_versions v ON v.id=c.prompt_version ORDER BY z.day DESC,z.market`,[marker])).rows;
}

export function inspectReplay(r:Recording,now=new Date()){
  const {marker,market,day,event:e,request:req,response:res}=r;
  const revision=replayHash(r);
  const base={marker,market,day,revision,simulated:true,orders:0,canPromote:false};
  try{
    const session=marketClock(market,new Date(day+'T12:00:00Z'));
    verify(session.close&&session.open&&Date.parse(session.close)<=+now,'거래일 종료 미확인');
    verify(e&&e.call?.inputHash&&req?.input&&!req.truncated&&res?.status==='completed',
      '원본 입력·응답 또는 입력 지문이 없습니다.');
    const x=req.input;
    verify(e.day===day&&e.market===market&&e.marker===marker&&marker==='plan-'+market+'-'+day&&
      x.day===day&&x.market===market&&req.model===e.call.model&&!req.tools&&
      Date.parse(e.selectedAt)<=Date.parse(e.call.requestedAt)&&Date.parse(e.call.requestedAt)<=Date.parse(e.call.respondedAt)&&
      Date.parse(e.call.respondedAt)<=Date.parse(e.decidedAt)&&Date.parse(e.decidedAt)<Date.parse(session.open),
      '장전 판단의 시각 또는 출처를 확인할 수 없습니다.');
    verify(r.matched&&replayHash(x)===e.call.inputHash,'입력·프롬프트·허용 자료의 판이 일치하지 않습니다.');
    verify(Array.isArray(x.inputs)&&x.inputs.length>0&&x.inputs.length===e.inputs.length&&
      Array.isArray(x.news)&&Array.isArray(x.articles)&&new Set(x.inputs.map(i=>i.symbol)).size===x.inputs.length,
      '후보 또는 자료 목록 누락');
    // The redacted trace store converts JSON in text fields to an object.
    const texts=res.output.filter(o=>o.type==='message').flatMap(o=>o.content??[]).filter(t=>t.type==='output_text');
    verify(texts.length===1,'원본 응답 누락');
    const raw=texts[0].text;
    const out=(typeof raw==='string'?JSON.parse(raw):raw) as {picks:Pick[];holds:Pick[];holdReasons:{buy:string;sell:string}};
    verify(Array.isArray(out.picks)&&Array.isArray(out.holds)&&!e.invalidHolds&&
      out.picks.length===e.inputs.filter(i=>i.kind==='buy'||i.kind==='sell').length&&
      out.holds.length===e.inputs.filter(i=>i.kind==='hold').length,'원제안 또는 보류 자료 불완전');
    for(const side of ['buy','sell'] as const){
      const expected=out.picks.some(p=>p.side===side)?'':out.holdReasons?.[side]?.trim().slice(0,250);
      verify(typeof expected==='string'&&expected===e.holdReasons[side],'시장 보류 사유 불일치');
    }
    const changes:Change[]=x.inputs.map((i,n)=>{
      const old=e.inputs[n],p=out.picks.find(a=>a.ref===i.ref),hold=out.holds.find(a=>a.ref===i.ref);
      const evidence=['daily:'+market+':'+i.symbol+':'+old.closeDay,...x.news.map(a=>a.id),
        ...x.articles.filter(a=>!a.symbols?.length||a.symbols.includes(i.symbol)).map(a=>a.id)];
      verify(i.ref==='S'+(n+1)&&old.ref===i.ref&&old.symbol===i.symbol&&old.close===i.close&&i.close>0&&
        old.closeDay<day&&(!i.closeDay||old.closeDay===i.closeDay)&&old.held===i.held&&
        replayHash(old.evidence)===replayHash(evidence),'종목 또는 당시 근거 불일치');
      verify(old.kind===(p?.side??(hold?'hold':'unselected'))&&old.quantity===(p?.quantity??null)&&
        old.limitPct===(p?.limitPct??null)&&old.side===(p?.side??hold?.side??null)&&
        old.reason===(p?.reason.slice(0,2500)??hold?.reason.trim().slice(0,250)??null),'원제안 불일치');
      // A fixed one-share probe exercises changes in direction/size and vetoes.
      // No trade instruction, model client, broker, fill or P&L computation.
      const sell=(i.held??0)>0;
      const power=market==='US'?i.brokerBuyableShares:i.estimatedCashShares;
      const risk=i.held==null?'보유량 미확인':sell?null:i.buyAllowed===false?'위험 공시':x.aiGate?.status==='stopped'?'매수 중지':
        power==null?'구매력 미확인':power<1?'구매력 부족':null;
      return {ref:i.ref,symbol:i.symbol,original:old.kind,simulated:risk?'hold':sell?'sell':'buy',
        quantityBefore:old.quantity??0,quantityAfter:risk?0:1,risk,originalRisk:old.blocked??old.gate??null};
    });
    return {...base,available:true,reason:'보유 시 매도·미보유 시 매수 1주를 가정한 조건 비교',changes,
      priority:out.picks.map(p=>p.ref)};
  }catch(e){
    return {...base,available:false,reason:'재생 불가 · '+(e instanceof GrantError?e.message:'원본 형식 불일치'),changes:[] as Change[]};
  }
}

export async function replayList(){
  return (await recordings(null)).map(r=>{
    const {marker,market,day,available,reason,revision}=inspectReplay(r);
    return {marker,market,day,available,reason,revision};
  });
}
export async function replayDecision(data:Record<string,unknown>){
  if(Object.keys(data).length!==2||typeof data.marker!=='string'||!/^plan-(KR|US)-\d{4}-\d\d-\d\d$/.test(data.marker)||
    typeof data.revision!=='string'||!/^[0-9a-f]{64}$/.test(data.revision))
    throw new GrantError(422,'회차와 자료 판을 선택하세요.');
  const [r]=await recordings(data.marker);
  if(!r)throw new GrantError(404,'장전 판단 회차가 없습니다.');
  const result=inspectReplay(r);
  if(result.revision!==data.revision)throw new GrantError(409,'자료가 변경됐습니다. 회차를 다시 조회하세요.');
  return result;
}
