import {bindScope,decisionKey,ScopeError,type Reader} from './ontology.ts';
import {cohortApi} from './comparison-cohorts.ts';
import {sourceCheck} from './comparison-source.ts';
import type {Target} from './graph-target.ts';
import type {Fact} from './graph-facts.ts';

function pct(value:number|null,unit:string){
  return value===null?'미확인':value.toLocaleString('ko-KR',{maximumFractionDigits:4})+unit;
}

// Exact UI drill-down. A recalculated current result may only stand in for the same digest and clock.
export async function comparisonFacts(c:Reader,t:Target,id:string,digest:string){
  const decision=t.anchor?.decision,key=decisionKey(decision);
  if(!decision||!key||key.day!==t.day||key.market!==t.market)throw new ScopeError();
  const saved=await cohortApi(c,'GET',id,null,t.at,digest);
  const exact='cohort' in saved.body&&saved.body.performance.asOf===t.at.toISOString();
  const {body}=exact?saved:await cohortApi(c,'GET',id,null,t.at);
  if(!('cohort' in body)||body.cohort.market!==key.market||Date.parse(body.cohort.frozenAt)>+t.at||
    body.performance.digest!==digest||!body.sessions.some(s=>s.eligible&&s.marker===key.marker))throw new ScopeError();
  const source=await sourceCheck(c,await bindScope(c),key.marker,t.at);
  if(!source.ok)throw new ScopeError();
  const row=body.performance.rows.find(r=>r.marker===key.marker&&r.ref===key.input);
  const hold=body.performance.marketHolds.find(h=>h.marker===key.marker&&'market-'+h.side===key.input);
  if((!row&&!hold)||(row&&row.symbol!==t.anchor?.symbol))throw new ScopeError();
  const original=source.source;
  const subject=row?.symbol??(hold?.side==='buy'?'시장 매수':'시장 매도');
  const root='result:'+digest,path=[decision,'cohort:'+id,root],knownAt=t.at.toISOString();
  const facts:Fact[]=[{subject,field:'comparison',label:'비교 집단',unit:'',path,root,knownAt,group:'outcome',
    value:body.cohort.from+' ~ '+body.cohort.to+' · '+(body.cohort.kind==='auto'?'자동':'지정')+' · '+digest.slice(0,12)}];
  const proof='source:'+source.digest;
  facts.push({subject,field:'version',label:'판단 원본',unit:'',path:[decision,proof],root:proof,knownAt:original.decisionTime,
    group:'then',value:[original.model,original.prompt,'전략 '+(original.strategyVersion??'기본')+' · '+original.strategy.slice(0,12)].join(' · ')});
  const price=original.prices.find(p=>p.symbol===row?.symbol);
  if(price)facts.push({subject,field:'inputClose',label:price.day+' 장전 기준 종가',value:price.close,unit:t.market==='US'?'USD':'KRW',
    path:[decision,proof,'daily:'+t.market+':'+subject+':'+price.day+':'+price.revision],root:proof,
    knownAt:original.decisionTime,group:'then',revision:price.revision});
  if(source.archived){
    const reason=hold?.reason??source.event.inputs.find(i=>i.ref===key.input)?.reason;
    facts.push({subject,field:'archived',label:'전달 기록 보관 후 고정본',value:reason?.slice(0,320)||'개별 사유 없음',
      unit:'',group:'then',path:[decision,proof],root:proof,knownAt:original.decisionTime});
  }
  const docs=original.docs.filter(d=>!d.symbols.length||row&&d.symbols.includes(row.symbol));
  for(const d of docs.slice(0,3)){
    const doc=(await c.query('SELECT title FROM ontology_permitted_editions WHERE id=$1 AND known_at<=$2',
      [d.edition,original.cutoff])).rows[0];
    if(!doc)throw new ScopeError();
    facts.push({subject,field:'sentEdition',label:'당시 전달 자료 · 인과 미확인',value:doc.title.slice(0,180),unit:'',
      group:'then',path:[decision,d.path,'edition:'+d.edition,d.source],root:d.source,knownAt:original.decisionTime});
  }
  if(docs.length>3)facts.push({subject,field:'docLimit',label:'전달 자료 범위',value:docs.length+'건 중 3건만 표시',
    group:'limit',unit:'',root:proof,path:[decision,proof],knownAt:original.decisionTime});
  for(const l of row?.levels??[]){
    const value='시가 대비 '+pct(l.stockPct,'%')+' · '+row!.benchmark+' 대비 '+pct(l.relativePct,'%p')+
      (l.reason?' · '+l.reason:'');
    facts.push({subject,field:'return'+l.horizon,label:l.horizon+'거래일 가격 변화'+(l.day?' · '+l.day:''),
      value,unit:'',group:'outcome',root,path:[...path,'horizon:'+l.horizon],knownAt});
  }
  return facts;
}
