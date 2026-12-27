import {replayHash} from './model.ts';
import type {EvaluationCapture} from './strategy.ts';
import {validDay,type Reader} from './ontology.ts';

type Proof={
  status:'verified'|'missing'|'mismatch'|'restricted';
  items:{ref:string;close:number;buyable:number|null;held:number|null}[];
  docs:{source:string;edition:string|null;title:string;symbols:string[];path:string}[];
};
type Source={id:string;title:string;symbols?:string[];date?:string;url?:string;summary?:string};
const failure=(status:Exclude<Proof['status'],'verified'>):Proof=>({status,items:[],docs:[]});

// A delivery receipt proves only what went over the wire, not what influenced the model.
// Recheck current permission even for an older decision. Never expose raw request/response payloads.
export async function delivery(c:Reader,e:EvaluationCapture):Promise<Proof>{
  const a=e.call;
  if(!a?.callId||!a.traceId||!a.inputHash||!a.promptHash||!a.promptVersion)return failure('missing');
  const cutoff=e.marketCutoff??e.selectedAt;
  const times=[cutoff,e.selectedAt,a.requestedAt,a.respondedAt,e.decidedAt].map(Date.parse);
  if(!times.every((t,i)=>Number.isFinite(t)&&(!i||times[i-1]<=t)&&t<=Date.now())||
    !validDay(e.day)||!['KR','US'].includes(e.market)||a.promptVersion!=='session_candidates@'+a.promptHash||
    e.marker!=='plan-'+e.market+'-'+e.day||!Array.isArray(e.inputs)||
    !e.inputs.length||e.inputs.some(i=>!i||!validDay(i.closeDay)||i.closeDay>=e.day))return failure('mismatch');
  const receipt=(await c.query(`SELECT p.request, p.response->>'status' AS status,
      c.ok AND c.role='preopen' AND c.task='session_candidates'
      AND c.trace_id=$2 AND c.model=$3 AND c.prompt_version=$4
      AND v.hash=$5 AND v.task=c.task AND cardinality(v.tools)=0
      AND v.instructions=p.request->>'instructions' AND v.schema=p.request#>'{text,format,schema}'
      AND p.request#>>'{text,format,name}'=c.task AS matched
    FROM ai_calls c JOIN ai_payloads p ON p.call_id=c.id
    LEFT JOIN prompt_versions v ON v.id=c.prompt_version
    WHERE c.id::text=$1`,[a.callId,a.traceId,a.model,a.promptVersion,a.promptHash])).rows[0];
  const req=receipt?.request,x=req?.input;
  if(!x||req.truncated||!receipt.status)return failure('missing');
  if(!receipt.matched||receipt.status!=='completed'||req.model!==a.model||req.tools||
    x.market!==e.market||x.day!==e.day||replayHash(x)!==a.inputHash||
    !Array.isArray(x.inputs)||x.inputs.length!==e.inputs.length||
    !Array.isArray(x.news)||!Array.isArray(x.articles)||
    new Set(e.inputs.map(i=>i.symbol)).size!==e.inputs.length)return failure('mismatch');

  if(e.basket){
    const b=x.buyingPower;
    if(e.market!=='US'||!b||b.cashCurrency!=='USD'||
      (['cashKrw','cashUsd','budgetUsd','exchangeRate','checkedAt'] as const).some(k=>b[k]!==e.basket![k])||
      (b.checkedAt&&!(Date.parse(b.checkedAt)<=times[2])))return failure('mismatch');
  }
  const items:Proof['items']=[];
  for(const [n,s] of e.inputs.entries()){
    const i=x.inputs[n],at=s.buyingPowerCheckedAt;
    if(!i||s.ref!=='S'+(n+1)||s.ref!==i.ref||s.symbol!==i.symbol||s.name!==i.company||
      !(s.close>0)||s.close!==i.close||s.held!==i.held||s.estimatedCashShares!==i.estimatedCashShares||
      s.buyable!==(i.brokerBuyableShares??null)||at!==(i.buyingPowerCheckedAt??null)||
      (s.afterExchangeQuantity!==undefined&&s.afterExchangeQuantity!==(i.afterExchangeShares??null))||
      (s.buyable!=null&&(!at||!Number.isSafeInteger(s.buyable)||s.buyable<0))||
      (at&&!(Date.parse(at)<=times[2]))||(i.closeDay!=null&&i.closeDay!==s.closeDay)||
      (i.previousClose!=null&&s.previousClose!==i.previousClose)||
      (i.changePct!=null&&s.changePct!==i.changePct)||(i.volume!=null&&s.volume!==i.volume))
      return failure('mismatch');
    items.push({ref:s.ref,close:i.close,buyable:i.brokerBuyableShares??null,held:i.held});
  }
  const prices=(await c.query(`SELECT s.symbol,
    (SELECT p.close::float8 FROM price_revisions p
      WHERE p.kind='stock' AND p.market=$2 AND p.symbol=s.symbol AND p.day=s."closeDay"
      AND p.observed_at<=$3 AND p.session_close<=$3
      ORDER BY p.revision DESC LIMIT 1) AS price
    FROM jsonb_to_recordset($1::jsonb) AS s(symbol text,"closeDay" date)`,
    [JSON.stringify(e.inputs.map(i=>({symbol:i.symbol,closeDay:i.closeDay}))),e.market,cutoff])).rows;
  const closes=new Map(prices.map(p=>[p.symbol,p.price]));
  if(e.inputs.some(i=>closes.get(i.symbol)==null))return failure('missing');
  if(e.inputs.some(i=>closes.get(i.symbol)!==i.close))return failure('mismatch');

  const docs:Proof['docs']=[];
  const sources:{doc:Source;path:string;article:boolean}[]=[];
  for(const key of ['news','articles']){
    for(const [n,doc] of x[key].entries()){
      if(!doc||typeof doc.id!=='string'||!doc.id||typeof doc.title!=='string'||
         (doc.symbols!=null&&(!Array.isArray(doc.symbols)||doc.symbols.some((s:unknown)=>typeof s!=='string'))))
        return failure('mismatch');
      sources.push({doc,path:'input.'+key+'['+n+']',article:key==='articles'});
    }
  }
  if(sources.length){
    const evidence=(await c.query(`SELECT r.id,r.as_of,r.source_url,r.title,r.summary,r.model_allowed,
      greatest(r.received_at,r.as_of,r.source_updated_at)<=$2 AS timely,
      pe.id AS edition,EXISTS(SELECT 1 FROM ontology_editions seen WHERE seen.source_ref='news:'||r.id) AS indexed
      FROM research r LEFT JOIN ontology_permitted_editions pe ON pe.source_ref='news:'||r.id
      AND pe.known_at<=$2
      WHERE r.id=ANY($1::text[])`,[sources.map(s=>s.doc.id),cutoff])).rows;
    for(const {doc,path,article} of sources){
      const matches=evidence.filter(r=>r.id===doc.id);
      const r=matches[0];
      if(!r?.model_allowed)return failure('restricted');
      if(matches.length!==1||!r.timely||r.title!==doc.title||
        (article&&(r.source_url!==doc.url||r.summary!==doc.summary||+r.as_of!==Date.parse(doc.date??''))))
        return failure('mismatch');
      if(!r.edition)return failure(r.indexed?'restricted':'missing');
      docs.push({source:'news:'+doc.id,edition:'edition:'+r.edition,title:doc.title,symbols:doc.symbols??[],path});
    }
  }
  return {status:'verified',items,docs};
}
