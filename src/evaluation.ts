import { evaluatePortfolio, reviewedPeriod } from './evaluation-portfolio.ts';
import type { Bar, EvaluationInput, EvaluationRun, Execution, Kind, Market, Side } from './evaluation-types.ts';

export const formula = 'v2';
export const horizons = [1,5,20] as const;
type Horizon = typeof horizons[number];
type Candidate = EvaluationRun['inputs'][number];
const action = (kind:Kind) => kind === 'buy' || kind === 'sell';
// The evaluation, decision trace and closing check must agree on a cumulative
// observation. A partial cancellation retains the shares already executed.
export function verifiedOrderStatus(status:string|null,receipt:boolean|null,quantity:number|null,filled:number|null){
  if(!quantity||!Number.isSafeInteger(quantity)||quantity<0||filled==null||
      !Number.isSafeInteger(filled)||filled<0||filled>quantity)return null;
  if(!receipt)return (status==='rejected'||status==='not_sent')&&filled===0?status:null;
  switch(status){
    case 'open':return filled===0?status:null;
    case 'partial':return filled>0&&filled<quantity?status:null;
    case 'filled':return filled===quantity?status:null;
    case 'cancelled':return filled<quantity?status:null;
    default:return null;
  }
}
const certain = (o:Execution|null) => !!o && !o.directed && !!o.observedAt && o.filled>0 &&
  !!verifiedOrderStatus(o.status,o.receipt,o.quantity,o.filled);
const known = (x:number|null|undefined):x is number => x != null && Number.isFinite(x) && x>0;
const requireValid = (v:unknown) => { if (!v) throw Error('Invalid evaluation input or result'); };
const dayKey = (m:Market,day:string) => m+'/'+day;

// Keep the original recommendation even when its execution cannot be attributed.
// A reservation, an owner approval and a broker receipt are independent facts.
function execution(item:Candidate|null,o:Execution|null,decidedAt:string|null){
  const result=<T extends string>(executionState:T,executionIssue:string|null=null,order=o)=>
    ({executionState,executionIssue,order});
  if(!item||!action(item.kind))return result('no_order');
  if(item.executionIssue)return result('unlinked',item.executionIssue,null);
  if(!o){
    if(item.blocked||item.gate==='stopped')return result('no_order');
    return item.candidateId?result('unobserved','평가 시점까지 주문 기록을 확인할 수 없습니다.'):
      result('unlinked','판단에 연결된 장전 후보가 없습니다.');
  }
  if((o.observedAt && decidedAt && Date.parse(o.observedAt)<Date.parse(decidedAt)) ||
    (o.quantity!==null && o.quantity!==item.effectiveQuantity))
    return result('unlinked','주문 시각 또는 수량이 판단과 일치하지 않습니다.',null);
  if(o.directed)return result('directed');
  if(o.status==='pending')return result('awaiting');
  if(o.status==='dismissed')return result('no_order');
  const status=verifiedOrderStatus(o.status,o.receipt,o.quantity,o.filled);
  if(status==='not_sent')return result('no_order');
  if(status==='rejected')return result('rejected');
  if(!o.observedAt||!o.receipt)
    return result('unconfirmed','평가 시점의 증권사 접수 근거가 없습니다.');
  if(!status)return result('unconfirmed','최종 주문 상태와 누적 체결수량을 대사해야 합니다.');
  const state=status==='open'?'accepted':status;
  if(o.filled>0){
    const issue=!known(o.amount)?'누적 체결금액 확인이 필요합니다.':
      item.side==='sell'&&!known(o.basis)?'매도 실현손익 계산에 필요한 평균 매입단가가 없습니다.':null;
    return result(state,issue);
  }
  return result(state);
}

function decision(r:EvaluationRun, item:Candidate|null, side:Side|null, order:Execution|null) {
  const kind:Kind = item?.kind ?? 'market_hold';
  const ref = item?.ref ?? 'market-'+side;
  const reason = item ? item.reason : r.holdReasons[side!];
  return {
    id:dayKey(r.market,r.day)+'/'+ref, day:r.day,market:r.market,kind,side,reason,
    symbol:item?.symbol??null, name:item?.name??(r.market==='US'?'미국 시장':'국내 시장'),
    benchmark:r.market==='US'?'SP500':item?.exchange==='KOSDAQ'?'KOSDAQ':'KOSPI',
    legacy:r.legacy, decidedAt:r.decidedAt, model:r.call?.resolvedModel??r.call?.model??null,
    prompt:r.call?.promptVersion??null,strategy:r.strategyVersion,strategyHash:r.strategyHash,
    callId:r.call?.callId??null, traceId:r.call?.traceId??null,
    evidence:item?.evidence??[], rank:item?.rank??null,closeDay:item?.closeDay??null,
    changePct:item?.changePct??null,held:item?.held??null,buyable:item?.buyable??null,
    proposed:item?.quantity??null,allowed:item?.effectiveQuantity??null,limit:item?.price??null,
    blocked:item?.blocked??item?.gate??null,
    decisionRef:r.legacy||!r.marker.startsWith('plan-')?null:'decision:'+r.marker+':'+ref,eventHash:r.eventHash??null,
    ...execution(item,order,r.decidedAt),
  };
}

// A plan, not a ticker, is the unit of attribution. No matches on symbol/date alone.
export function linkOutcomes(input:EvaluationInput) {
  requireValid(input.schema===1 && ['fixture','paper','live'].includes(input.mode) && Number.isFinite(Date.parse(input.asOf)));
  const orders=new Map<string,Execution>(),observations=new Set<string>(),candidates=new Set<string>();
  for (const o of input.orders) {
    requireValid(o.candidateId && !orders.has(o.candidateId) && Number.isInteger(o.filled) && o.filled>=0 &&
      o.filled<=(o.quantity??0) && (!o.observedAt || Date.parse(o.observedAt)<=Date.parse(input.asOf)));
    if(o.observationRef){
      requireValid(/^observation:[1-9]\d{0,18}$/.test(o.observationRef)&&!observations.has(o.observationRef));
      observations.add(o.observationRef);
    }
    orders.set(o.candidateId,o);
  }
  const seen = new Set<string>();
  const links:ReturnType<typeof decision>[]=[];
  for(const r of input.runs){
    const run=dayKey(r.market,r.day);
    // Isolated comparison arms reuse price scoring but have no executable identity.
    const shadow=input.mode==='fixture'&&r.marker==='shadow-'+r.market+'-'+r.day&&!r.call&&
      !input.orders.length&&r.inputs.every(i=>!i.candidateId&&i.effectiveQuantity===null);
    requireValid(!seen.has(run) && (r.market==='KR'||r.market==='US') && (r.marker==='plan-'+r.market+'-'+r.day||shadow) &&
      (!r.decidedAt||Date.parse(r.decidedAt)<=Date.parse(input.asOf)));
    seen.add(run);
    const refs=new Set<string>(), symbols=new Set<string>();
    for(const item of r.inputs) {
      requireValid(item.ref && item.symbol && !refs.has(item.ref) && !symbols.has(item.symbol) &&
        ['buy','sell','hold','invalid','unselected'].includes(item.kind));
      refs.add(item.ref); symbols.add(item.symbol);
      if (item.kind==='hold') requireValid(item.reason?.trim() && (item.side==='buy'||item.side==='sell'));
      if (action(item.kind)) requireValid(item.side===item.kind);
      if(item.candidateId){
        requireValid(action(item.kind)&&!candidates.has(item.candidateId));
        candidates.add(item.candidateId);
      }
      const o=item.candidateId?orders.get(item.candidateId)??null:null;
      if (o) {
        requireValid(action(item.kind) && o.market===r.market && o.day===r.day && o.symbol===item.symbol && o.side===item.side);
        orders.delete(o.candidateId);
      }
      links.push(decision(r,item,item.side,o));
    }
    for(const side of ['buy','sell'] as const) {
      if(!r.holdReasons[side]?.trim())continue;
      requireValid(!r.inputs.some(i=>i.kind===side));
      links.push(decision(r,null,side,null));
    }
  }
  requireValid(!orders.size);
  return links;
}
type Decision=ReturnType<typeof decision>;
const priceKey=(m:Market,k:Bar['kind'],s:string,day:string)=>[m,k,s,day].join('/');
function priceMap(input:EvaluationInput) {
  const prices=new Map<string,Bar>();
  for(const p of input.prices){
    requireValid(known(p.close)&& (p.open===null||known(p.open)) && p.revision>=1 &&
      p.adjustment===(p.kind==='stock'?'adjusted':'index') &&
      Date.parse(p.sessionClose)<=Date.parse(p.observedAt) && Date.parse(p.observedAt)<=Date.parse(input.asOf));
    const key=priceKey(p.market,p.kind,p.symbol,p.day);
    requireValid(!prices.has(key));
    prices.set(key,p);
  }
  return prices;
}
function scoreOne(d:Decision,input:EvaluationInput,prices:Map<string,Bar>){
  const sessions=input.calendar[d.market];
  const start=sessions.findIndex(s=>s.day===d.day);
  const first=sessions[start];
  const preopen=!!(first?.open && d.decidedAt && Date.parse(d.decidedAt)<Date.parse(first.open));
  const usable:typeof sessions=[];
  for(let i=start;i>=0 && i<sessions.length && usable.length<20;i++){
    if(sessions[i].unknown)break;
    if(sessions[i].open&&sessions[i].close)usable.push(sessions[i]);
  }
  const price=(kind:Bar['kind'],s:string|null,day:string)=>{
    const p=s&&prices.get(priceKey(d.market,kind,s,day));
    return p&&p.sessionClose===sessions.find(v=>v.day===day)?.close?p:null;
  };
  const o=d.order;
  const avg=certain(o)&&known(o?.amount)?o.amount/o.filled:null;
  const realized=d.kind==='sell'&&avg&&o&&known(o.basis)?o.amount!-o.basis*o.filled:null;
  const levels=horizons.map(h=>{
    const target=first?.open?usable[h-1]:null;
    const day=target?.day??null;
    const mature=target?.close && Date.parse(target.close)<=Date.parse(input.asOf);
    const observe=d.kind!=='unselected'&&d.kind!=='invalid';
    const a=observe&&mature?price('stock',d.symbol,d.day):null;
    const b=observe&&mature?price('index',d.benchmark,d.day):null;
    const last=observe&&mature?price('stock',d.symbol,day!):null;
    const index=observe&&mature?price('index',d.benchmark,day!):null;
    const stockPct=preopen&&last&&a?.open?100*(last.close/a.open-1):null;
    const indexPct=preopen&&index&&b?.open?100*(index.close/b.open-1):null;
    const sign=d.side==='sell'?-1:1;
    const relative=action(d.kind)&&stockPct!==null&&indexPct!==null?sign*(stockPct-indexPct):null;
    // KIS daily series may be split-adjusted. A rewritten or late first bar
    // cannot prove that the historical execution price is on the same basis.
    const uncertainBasis=avg!==null&&last&&(!a||a.revision>1||
      Date.parse(a.observedAt)-Date.parse(a.sessionClose)>86400000||
      last.revision>1);
    const mark=last&&avg!==null&&!uncertainBasis?sign*100*(last.close/avg-1):null;
    const state=!observe?'excluded':!target?'calendar':!mature?'waiting':!d.decidedAt?'unknown_time':!preopen?'late':
      d.symbol&&!last?'missing_close':d.symbol&&!a?.open?'missing_open':indexPct===null?'missing_index':
      uncertainBasis?'adjustment':action(d.kind)?'scored':'observed';
    return {h,day,state,stockPct,indexPct,relative,mark,open:a?.open??null,close:last?.close??null,
      indexOpen:b?.open??null,indexClose:index?.close??null,
      revisions:[a,b,last,index].map(p=>p?.revision??null)};
  });
  return {...d,preopen,avg,realized,levels};
}
export type EvaluatedDecision=ReturnType<typeof scoreOne>;
const mean=(a:number[])=>a.length?a.reduce((s,n)=>s+n,0)/a.length:null;
function median(a:number[]) {
  const sorted=[...a].sort((x,y)=>x-y), m=Math.floor(a.length/2);
  return a.length?(sorted[m]+sorted[a.length-1-m])/2:null;
}
export function summarize(rows:EvaluatedDecision[],h:Horizon){
  const proposals=rows.filter(r=>action(r.kind)&&!r.order?.directed);
  const scores=proposals.map(d=>d.levels.find(v=>v.h===h)!);
  const relative=scores.flatMap(s=>s.relative===null?[]:[s.relative]);
  const marks=scores.flatMap(s=>s.mark===null?[]:[s.mark]);
  const count=(k:Kind)=>rows.filter(d=>d.kind===k).length;
  const complete=!rows.some(d=>d.legacy||d.kind==='invalid');
  return {
    inputs:complete?rows.filter(d=>d.symbol).length:null,
    proposals:complete?rows.filter(r=>action(r.kind)).length:null, auto:proposals.length,
    directed:rows.filter(r=>r.order?.directed).length,
    passed:proposals.filter(d=>d.allowed!==null&&d.allowed>0).length,
    unlinked:proposals.filter(d=>d.executionState==='unlinked').length,
    unconfirmed:proposals.filter(d=>d.executionState==='unconfirmed').length,
    sent:proposals.filter(d=>d.order?.quantity && (d.order.receipt||d.order.status==='rejected')).length,
    accepted:proposals.filter(d=>d.order?.receipt).length,
    filled:proposals.filter(d=>certain(d.order)).length,
    full:proposals.filter(d=>certain(d.order)&&d.order?.quantity===d.order?.filled).length,
    buy:proposals.filter(d=>d.kind==='buy').length,sell:proposals.filter(d=>d.kind==='sell').length,
    marketHolds:count('market_hold'),holds:count('hold'),unselected:count('unselected'),invalid:count('invalid'),
    scored:relative.length,mean:mean(relative),median:median(relative),marked:marks.length,mark:mean(marks),
    waiting:scores.filter(s=>s.state==='waiting').length,unscored:scores.length-relative.length,
    days:new Set(proposals.map(d=>d.day)).size,
  };
}
export function scoreOutcomes(input:EvaluationInput, linked:Decision[]){
  const prices=priceMap(input);
  const records=linked.map(d=>scoreOne(d,input,prices)).sort((a,b)=>b.day.localeCompare(a.day)||a.id.localeCompare(b.id));
  const byVersion=new Map<string,EvaluatedDecision[]>();
  for(const d of records){
    if (!d.model||!d.prompt||d.legacy||!action(d.kind)||d.order?.directed)continue;
    const key=JSON.stringify([d.market,d.side,d.model,d.prompt,d.strategy,d.strategyHash]);
    if(!byVersion.has(key))byVersion.set(key,[]);
    byVersion.get(key)!.push(d);
  }
  const aggregate=(rows:EvaluatedDecision[])=>horizons.map(h=>({h,...summarize(rows,h)}));
  const groups=[...byVersion.values()].map(g=>{
    const {market,side,model,prompt,strategy,strategyHash}=g[0];
    return {market,side,model,prompt,strategy,strategyHash,from:g.at(-1)!.day,to:g[0].day,stats:aggregate(g)};
  });
  const legacyRuns=input.runs.filter(r=>r.legacy).length;
  return {formula,mode:input.mode,asOf:input.asOf,other:input.other,runCount:input.runs.length,legacyRuns,
    invalidHolds:input.runs.reduce((n,r)=>n+r.invalidHolds,0),
    portfolio:{...evaluatePortfolio(input.portfolio),
      reviewed:input.portfolio.some(d=>d.review)?reviewedPeriod(input.portfolio):null},records,groups,
    stats:aggregate(records.filter(d=>!d.legacy)),legacyStats:aggregate(records.filter(d=>d.legacy))};
}
export type EvaluationResult=ReturnType<typeof scoreOutcomes>;
export function validateResults(input:EvaluationInput,result:EvaluationResult){
  const ids=new Set<string>();
  requireValid(result.asOf===input.asOf && result.mode===input.mode && result.formula===formula);
  for(const r of result.records){
    requireValid(!ids.has(r.id)&&r.levels.length===3);
    ids.add(r.id);
    for(const [i,l] of r.levels.entries()){
      requireValid(l.h===horizons[i] && [l.mark,l.relative,l.stockPct,l.indexPct,r.realized].every(n=>n===null||Number.isFinite(n)));
      if(!action(r.kind))requireValid(!r.order&&l.relative===null&&l.mark===null);
      if(l.mark!==null)requireValid(certain(r.order));
    }
  }
  requireValid(JSON.stringify(scoreOutcomes(input,linkOutcomes(input)))===JSON.stringify(result));
}
