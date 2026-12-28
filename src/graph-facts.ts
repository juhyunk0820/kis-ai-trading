import {readDecision,readPlan} from './ontology-plan.ts';
import {executionFor} from './ontology-lineage.ts';
import {eligibleAt,type Target} from './graph-target.ts';
import type {Reader} from './ontology.ts';
import {graphDocs,type Doc} from './graph-docs.ts';
import {graphPortfolio} from './graph-portfolio.ts';
import {marketClock} from './market-calendar.ts';
import {verifiedOrderStatus} from './evaluation.ts';

export interface Fact {
  subject:string;field:string;value:string|number;unit:string;path:string[];root:string;knownAt:string;
  label:string;group:'then'|'outcome'|'document'|'limit';locator?:string;revision?:number;
}
const kindNames:Record<string,string>={buy:'매수',sell:'매도',hold:'개별 보류',unselected:'미선정',invalid:'판단 무효',market_hold:'시장 전체 보류'};
const statuses:Record<string,string>={unlinked:'연결 미확인',uncertain:'상태 미확인',not_observed:'접수 미확인',not_submitted:'미제출',blocked:'차단',
  no_candidate:'대상 후보 없음',pending:'처리 대기',dismissed:'거부',submitted:'접수',open:'접수',partial:'부분 체결',filled:'체결',rejected:'거절',cancelled:'취소',not_sent:'미전송',unknown:'미확인'};
function docFact(doc:Doc):Fact{
  return {subject:doc.symbol||'시장',field:'edition',value:doc.title.slice(0,180),unit:'',path:[doc.symbol||'시장',doc.edition,doc.source],
    root:doc.root,knownAt:new Date(Math.max(Date.parse(doc.knownAt),Date.parse(doc.linkAt))).toISOString(),
    label:'관련 자료 · '+doc.revision+'판',group:'document',revision:doc.revision,locator:doc.locator??undefined};
}
export function uniqueFacts(input:Fact[]){
  const seen=new Set<string>();
  return input.filter(f=>{
    const k=JSON.stringify([f.subject,f.field,f.root,f.revision,f.value]);
    if(seen.has(k))return false;
    seen.add(k);return true;
  });
}
export async function gatherFacts(c:Reader,t:Target,vector?:number[],comparison?:Fact[]){
  const facts:Fact[]=[];
  const session=marketClock(t.market,new Date(t.day+'T12:00:00Z'));
  if(t.purpose==='market_brief'){
    if(!session.open)return graphPortfolio(c,t);
    t={...t,at:new Date(Math.min(+t.at,Date.parse(session.open)-1))};
  }
  const add=(f:Fact)=>{if(eligibleAt(t.at.toISOString(),[f.knownAt]))facts.push(f);};
  if(t.anchor&&!t.anchor.decision){
    const a=t.anchor;
    if(!a.order)return [];
    const row=(await c.query(`SELECT o.id,o.quantity,o.created_at,r.status,r.has_receipt,r.filled::float8 AS filled,r.observed_at,r.sequence
      FROM orders o LEFT JOIN LATERAL (SELECT * FROM report_order_states s WHERE s.order_id=o.id AND s.origin='app'
        AND s.observed_at BETWEEN o.created_at AND $2 AND ($3::text IS NULL OR 'observation:'||s.sequence=$3)
        ORDER BY observed_at DESC,sequence DESC LIMIT 1) r ON true
      WHERE o.id=$1 AND o.created_at<=$2`,[a.order,a.observedAt??t.at,a.observation??null])).rows[0];
    if(!row)return [];
    const path=['candidate:'+a.candidate,'order:'+a.order],subject=a.symbol!,root=path[1],knownAt=row.created_at.toISOString();
    add({subject,field:'origin',value:'별도 주문 · 장전 AI 판단에서 제외',path,root,knownAt,label:'출처',unit:'',group:'outcome'});
    add({subject,field:'quantity',value:row.quantity,path,root,knownAt,label:'주문 수량',unit:'주',group:'outcome'});
    if(row.observed_at&&row.has_receipt&&verifiedOrderStatus(row.status,row.has_receipt,row.quantity,row.filled))add({subject,field:'filled',value:row.filled,
      path:[...path,'observation:'+row.sequence],root,knownAt:row.observed_at.toISOString(),label:'누적 체결',unit:'주',group:'outcome'});
    else add({subject,field:'fillGap',value:'관측 미확인',path,root,knownAt:t.at.toISOString(),label:'체결',unit:'',group:'limit'});
    return facts;
  }
  if(t.purpose==='portfolio'||t.purpose==='trade_review'){
    for(const f of await graphPortfolio(c,t))add(f);
    if(t.purpose==='portfolio')return uniqueFacts(facts);
  }
  const plan=await readPlan(c,t.market,t.day);
  const committed=plan.capture==='present'&&!!plan.decidedAt&&Date.parse(plan.decidedAt)<=+t.at&&
    !!(await c.query(`SELECT 1 FROM evaluation_runs r JOIN worker_state w ON w.key=r.marker
      WHERE r.marker=$1 AND r.recorded_at<=$2 AND w.updated_at<=$2`,[plan.marker,t.at])).rowCount;
  const entries=committed?plan.entries.filter(e=>t.anchor?.decision?e.ref===t.anchor.decision:
    e.symbol?t.symbols.includes(e.symbol)||(!t.symbols.length&&t.purpose==='trade_review'):true):[];
  const historical=/당시|장전|판단|사용|전달|근거|영향/.test(t.question)||t.purpose==='market_brief'||!!t.anchor;
  // Calendar arithmetic in the exchange zone includes US daylight-saving changes.
  // Cap market facts separately. A later outcome clock must not update the decision inputs.
  const dayEnd=(await c.query<{at:Date}>(`SELECT (($1::date+1)::timestamp AT TIME ZONE $2)
    - interval '1 millisecond' AS at`,[t.day,t.market==='KR'?'Asia/Seoul':'America/New_York'])).rows[0].at;
  const marketAt=new Date(Math.min(+t.at,+dayEnd));
  const cutoff=!historical?marketAt:committed&&plan.marketCutoff?
    new Date(Math.min(+marketAt,Date.parse(plan.marketCutoff))):t.purpose==='market_brief'?marketAt:
      /장전/.test(t.question)&&session.open?new Date(Math.min(+marketAt,Date.parse(session.open)-1)):null;
  if(cutoff&&(t.purpose==='market_brief'||(t.purpose==='graph_read'&&/자산|포트폴리오|비중|잔고|예수금|지수/.test(t.question)))){
    for(const f of await graphPortfolio(c,{...t,at:cutoff}))add(f);
  }
  const wantsDocs=/기사|보도|뉴스|근거|자료|공시|재무|영향/.test(t.question)||t.purpose==='market_brief'||(!entries.length&&!facts.length);
  const decisions=[];
  for(const e of entries.slice(0,7)){
    const d=await readDecision(c,e.ref);
    if(d&&d.decidedAt===plan.decidedAt)decisions.push(d);
  }
  // Prefer the exact authorised inputs, even when many newer mentions exist.
  const priority=[...new Set(decisions.flatMap(d=>d.documents.flatMap(doc=>doc.edition?[doc.edition]:[])))];
  const docs=!comparison&&wantsDocs&&cutoff?await graphDocs(c,t,cutoff,vector,priority):[];
  if(plan.screen&&Date.parse(plan.screen.at)<=+t.at){
    for(const s of t.symbols){
      const record=plan.screen.items.find(v=>v.symbol===s);
      if(record)add({subject:s,field:'screen',value:record.reason,unit:'',label:'1차 선별',knownAt:plan.screen.at,
        path:[plan.marker,'screen',s],root:plan.marker,group:'then'});
    }
  }
  for(const d of decisions){
    const e=d;
    const subject=d.symbol??(d.side==='buy'?'시장 매수':'시장 매도');
    function record(field:string,label:string,value:unknown,unit='',group:Fact['group']='then',
      path=[plan.marker,e.ref],knownAt=plan.decidedAt!,root=e.ref){
      if(typeof value!=='string'&&typeof value!=='number'||value==='')return;
      add({subject,field,label,value,unit,group,path,knownAt,root});
    }
    record('decision','장전 판단',kindNames[d.kind]);
    if(comparison)for(const f of comparison)add(f);
    record('proposed','제안 수량',d.proposed,'주');
    if(d.blocked)record('constraint','제한',({risk:'위험 한도',unknown:'검사 미확인',quantity:'수량 제한',budget:'구매 예산',reduced:'감축',stopped:'중지'})[d.blocked]);
    if(d.delivery==='verified'){
      if(d.reason)record('reason','당시 응답에 기록된 사유',d.reason.slice(0,320));
      if(!comparison&&d.power?.at&&d.sent&&eligibleAt(d.requestedAt,[d.power.at])){
        record('buyable','당시 주문 가능 수량',d.sent.buyable,'주','then',[e.ref,'input:'+e.input,'power'],d.power.at);
        const b=d.power.basket;
        if(b?.checkedAt&&eligibleAt(d.requestedAt,[b.checkedAt])){
          const path=[e.ref,'input','buyingPower'];
          record('cashUsd','달러 현금',b.cashUsd,'USD','then',path,b.checkedAt);
          record('cashKrw','원화 현금',b.cashKrw,'KRW','then',path,b.checkedAt);
        }
        if(d.power.afterExchangeShares!=null)record('exchange','자동환전 후 가능 수량',d.power.afterExchangeShares,'주','then',[e.ref,'input:'+e.input,'power'],d.power.at);
      }
      if(!comparison&&wantsDocs&&d.symbol){
        const matched=new Set<string>();
        for(const doc of docs.filter(a=>a.symbol===d.symbol)){
          if(!eligibleAt(d.marketCutoff,[doc.knownAt,doc.linkAt]))continue;
          const sent=d.documents.find(a=>a.edition===doc.edition&&a.source===doc.source&&a.title===doc.title);
          if(sent)matched.add(doc.edition);
          record('delivery','장전 입력 대조',sent?'해당 판본의 전달 확인':'해당 종목의 전달 목록에서 확인되지 않음','',
            'then',[e.ref,sent?.path??'input',doc.edition,doc.source],d.requestedAt,doc.root);
        }
        if(d.documents.some(item=>item.symbols.includes(d.symbol!)&&(!item.edition||!matched.has(item.edition))))
          record('deliveryGap','장전 자료 일부 미확인','일부 전달 판본의 당시 종목 연결 또는 조회 범위를 확인하세요.','','limit');
        record('influence','판단에 미친 영향','장전 응답의 문서별 명시 인용 미지원 · 인과 미확인','','limit');
      }
    }else if(d.symbol||t.anchor){
      record('deliveryGap','장전 원본',d.delivery==='restricted'?'이용 제한':d.delivery==='missing'?'전달 기록 미확인':'전달 기록 불일치','','limit');
    }
    if(!e.candidateId)continue;
    const x=await executionFor(c,d,t.at,t.anchor);
    const parent=[e.ref,'candidate:'+e.candidateId];
    const check=x.checks[0];
    if(check)record('check','마지막 제출 검사',check.detail||check.status,'','outcome',[...parent,'check:'+check.id],check.at);
    const path=x.order?[...parent,x.order]:parent;
    const last=x.observations[0];
    const statePath=last?[...path,last.ref]:path;
    record('state','주문 상태',statuses[x.status]??x.status,'','outcome',statePath,last?.at.toISOString()??t.at.toISOString(),x.order??e.ref);
    if(x.order&&x.quantity!=null){
      record('quantity','전략 주문',x.quantity,'주','outcome',path,last?.at.toISOString()??t.at.toISOString(),x.order);
      if(last?.receipt&&x.filled!=null&&verifiedOrderStatus(last.status,last.receipt,x.quantity,x.filled))
        record('filled','누적 체결',x.filled,'주','outcome',statePath,last.at.toISOString(),x.order);
      else record('fillGap','체결','관측 미확인','','limit',path,t.at.toISOString(),x.order);
    }
  }
  if(entries.length>7)add({subject:t.market,field:'selectionLimit',label:'조회 범위',value:'일부 판단만 표시 · 종목을 지정하세요.',
    unit:'',path:[t.market,plan.marker],root:plan.marker,knownAt:plan.decidedAt!,group:'limit'});
  for(const doc of docs)add(docFact(doc));
  if(!comparison&&historical&&wantsDocs&&!docs.length&&facts.length) add({subject:t.market,field:'documentGap',value:'해당 시점의 관련 판본을 확인하지 못했습니다.',
    group:'limit',path:[plan.marker,'cutoff'],knownAt:t.at.toISOString(),root:plan.marker,label:'문서',unit:''});
  if(t.purpose==='graph_read'&&historical&&docs.length&&cutoff&&+cutoff<+t.at){
    for(const later of await graphDocs(c,t,t.at,vector,docs.map(doc=>doc.root))){
      if(docs.some(doc=>doc.root===later.root&&doc.revision<later.revision)&&Date.parse(later.knownAt)>+cutoff){
        add({...docFact(later),group:'outcome',field:'correction',label:'이후 정정 · 장전 자료에서 제외'});
      }
    }
  }
  return uniqueFacts(facts);
}
