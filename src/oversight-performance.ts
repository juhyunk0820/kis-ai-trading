import {join} from 'node:path';
import {dataDir,mode} from './config.ts';
import {bindScope,ontologyEnabled,type Reader} from './ontology.ts';
import {formula,horizons,summarize,type EvaluatedDecision,type EvaluationResult} from './evaluation.ts';
import {publicationReader} from './evaluation-store.ts';
import {loadPortfolio} from './evaluation-nav.ts';
import {evaluatePortfolio,reviewedPeriod,type PortfolioInput} from './evaluation-portfolio.ts';

type Line={label:string;value:string;note:string;state:'ok'|'pending'|'warning'};
const published=publicationReader(join(dataDir,'evaluations',mode),mode);
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
const pct=(n:number|null,suffix='%')=>finite(n)?n.toFixed(2)+suffix:'미확인';
const amount=(n:number,currency:string)=>n.toLocaleString('ko-KR',{maximumFractionDigits:currency==='원'?0:4})+currency;
const unavailable=(note:string,state:Line['state']='pending'):Line[]=>[
  {label:'성과 평가본',value:'미확인',note,state},
];

function execution(d:EvaluatedDecision){
  if(d.executionState==='unconfirmed'||d.executionState==='unlinked'||d.executionState==='unobserved')return 'unknown';
  const o=d.order;
  if(!o||o.status==='not_sent'||o.status==='rejected')return 'notFilled';
  if(!o.receipt||!o.observedAt||!o.quantity||!['filled','partial','open','cancelled'].includes(o.status??''))
    return 'unknown';
  if(o.filled===0)return o.status==='cancelled'||o.status==='open'?'empty':'unknown';
  return o.filled===o.quantity?'full':'partial';
}
const filled=(d:EvaluatedDecision)=>['full','partial'].includes(execution(d));

function marketLines(records:EvaluatedDecision[],market:'KR'|'US'):Line[]{
  const kr=market==='KR',name=kr?'국내':'미국',index=kr?'KOSPI·KOSDAQ':'S&P 500';
  const picks=records.filter(d=>d.market===market&&(d.kind==='buy'||d.kind==='sell'));
  const rows:Line[]=horizons.map((h,i)=>{
    // Revised price bases and missing indices must not silently enter either mean.
    const scored=picks.filter(d=>d.levels[i].state==='scored'&&finite(d.levels[i].relative));
    const s=summarize(scored,h);
    const marks=summarize(scored.filter(filled),h);
    const waiting=picks.filter(d=>d.levels[i].state==='waiting').length;
    const missing=picks.length-scored.length-waiting;
    return {label:name+' 방향 · '+h+'거래일',value:pct(s.mean,'%p'),
      note:index+' 대비 · 표본 '+s.scored+'/'+picks.length+'건 (매수 '+s.buy+' · 매도 '+s.sell+')'+
        ' · 대기 '+waiting+' · 미확인 '+missing+' · 체결가 기준 '+pct(marks.mark)+' ('+marks.marked+'건)',
      state:missing?'warning':waiting||!s.scored?'pending':'ok'};
  });
  const count=(key:ReturnType<typeof execution>)=>picks.filter(d=>execution(d)===key).length;
  const unknown=count('unknown'),partial=count('partial'),empty=count('empty');
  rows.push({label:name+' 주문 체결',value:picks.length?'전량 '+count('full')+' · 부분 '+partial+'건':'대상 없음',
    note:'접수 후 미체결 '+empty+' · 미주문·거절 '+count('notFilled')+' · 미확인 '+unknown+'건. 누적 체결은 주문당 한 번 집계합니다.',
    state:unknown?'warning':!picks.length||partial||empty?'pending':'ok'});
  const sales=picks.filter(d=>d.kind==='sell'&&filled(d));
  const known=sales.filter(d=>finite(d.realized));
  const total=known.reduce((sum,d)=>sum+d.realized!,0);
  const missing=known.length<sales.length||picks.some(d=>d.kind==='sell'&&execution(d)==='unknown');
  rows.push({label:name+' 매도 실현손익',value:!missing&&sales.length?amount(total,kr?'원':' USD'):'미확인',
    note:'비용 차감 전 · 원가와 체결금액 확인 '+known.length+'/'+sales.length+'건. 부분 체결은 체결분만 반영합니다.',
    state:missing?'warning':sales.length?'ok':'pending'});
  return rows;
}

function accountLines(saved:EvaluationResult['portfolio'],days:PortfolioInput):Line[]{
  // Reconcile the exact cutoff before showing amounts absent from the publication.
  const p=evaluatePortfolio(days);
  const segment=days.some(d=>d.review)?reviewedPeriod(days):null;
  const matched=p.observations===saved.observations&&p.days===saved.days&&p.returnPct===saved.returnPct&&
    p.drawdownPct===saved.drawdownPct&&p.reason===saved.reason&&p.reviewKey===saved.reviewKey&&
    JSON.stringify(segment)===JSON.stringify(saved.reviewed);
  if(!matched)return [{label:'계좌 순손익·최대 낙폭',value:'미확인',state:'warning',
    note:'평가본과 같은 기준 시각의 순자산 기록이 일치하지 않습니다. 환율·거래비용·입출금 대사가 필요합니다.'}];
  const exposure=days.filter(d=>d.usdExposure);
  const rates=days.length>0&&days.every(d=>d.usdExposure===false||
    (d.usdExposure===true&&finite(d.fx)&&d.fx>0&&!!d.fxSource?.trim()&&d.fxSource===exposure[0].fxSource));
  const costs=days.length>0&&days.every(d=>d.costsIncluded===true);
  const flows=days.slice(1);
  const reviewed=flows.filter(d=>finite(d.externalKrw)&&d.flowAtEnd!==false&&(d.externalKrw===0||d.flowAtEnd===true));
  const external=reviewed.length&&reviewed.length===flows.length?reviewed.reduce((sum,d)=>sum+d.externalKrw!,0):null;
  const net=finite(saved.returnPct)&&finite(external)?days.at(-1)!.navKrw!-days[0].navKrw!-external:null;
  const period=days.length?days[0].day+' ~ '+days.at(-1)!.day+' KST':'일별 기록 대기';
  return [
    {label:'계좌 전체 순손익',value:finite(net)?amount(net,'원'):'미확인',state:finite(net)?'ok':'pending',
      note:period+' · '+(finite(net)?'외부 순입출금 조정 수익률 '+pct(saved.returnPct)+' · 수동 거래 포함':saved.reason)},
    {label:'최대 낙폭',value:pct(saved.drawdownPct),state:finite(saved.drawdownPct)?'ok':'pending',
      note:finite(saved.drawdownPct)?'입출금 조정 후 일별 누적 수익의 고점 대비 하락 · '+saved.days+'일':
        saved.reason??'완료된 일별 계좌 평가 확인이 필요합니다.'},
    ...(segment?[{label:'명세 확인 구간 · 순손익',value:finite(segment.netPnlKrw)?amount(segment.netPnlKrw,'원'):'미확인',
      state:finite(segment.netPnlKrw)?'ok' as const:'pending' as const,
      note:segment.from+' ~ '+segment.to+' KST · '+(segment.reason??('수동 포함 '+pct(segment.returnPct)+
        ' · 수수료 '+amount(segment.feesKrw!,'원')+' · 세금 '+amount(segment.taxKrw!,'원')+
        ' · 외부 순입출금 '+amount(segment.externalKrw!,'원')))}]:[]),
    {label:'거래비용',value:costs?'순자산에 반영':'미확인',state:costs?'ok':'pending',
      note:'누적 미반영 잔액만 평가액에서 조정합니다. AI 사용료는 별도입니다.'},
    {label:'원·달러 환율',value:!rates?'미확인':exposure.length?amount(exposure.at(-1)!.fx!,'원'):'달러 노출 없음',
      state:rates?'ok':'pending',note:(rates&&exposure.length?'달러 자산 보유일 중 마지막 환율 · '+exposure.at(-1)!.day+' · ':'')+
        '원화 순자산에 포함된 해외 자산은 다시 환산하지 않습니다.'},
    {label:'외부 순입출금',value:finite(external)?amount(external,'원'):'미확인',state:finite(external)?'ok':'pending',
      note:'기말 금액 확인 '+reviewed.length+'/'+flows.length+'일 · 계좌 내부 환전은 제외합니다.'},
  ];
}

// Old publications have no scope column. Match each captured run against the
// bound account and count each pre-open call once, regardless of symbol count.
async function runCheck(c:Reader,data:EvaluationResult){
  const runs=new Map<string,EvaluatedDecision>();
  for(const d of data.records){
    if(d.legacy)continue;
    runs.set(d.market+'/'+d.day,d);
  }
  const inputs=[...runs.values()].map(d=>({market:d.market,day:d.day,at:d.decidedAt,
    call:d.callId,trace:d.traceId,strategy:d.strategyHash,prompt:d.prompt,hash:d.eventHash}));
  const {rows:[row]}=await c.query<{matched:number;priced:number;usd:number|null}>(`
    WITH refs AS (SELECT * FROM jsonb_to_recordset($1::jsonb)
      AS t(market text,day date,at timestamptz,call text,trace text,strategy text,prompt text,hash text))
    SELECT count(e.marker)::int matched,count(DISTINCT a.id) FILTER(WHERE a.cost_usd>=0)::int priced,
      sum(a.cost_usd)::float8 usd
    FROM refs r LEFT JOIN evaluation_runs e ON e.market=r.market AND e.trading_date=r.day
      AND date_trunc('milliseconds',greatest(e.recorded_at,(e.event->>'decidedAt')::timestamptz))=r.at
      AND e.event#>>'{call,traceId}'=r.trace AND e.event#>>'{call,callId}'=r.call
      AND e.event->>'strategyHash'=r.strategy
      AND encode(sha256(convert_to(e.event::text,'UTF8')),'hex')=r.hash
      AND e.recorded_at<=$2
    LEFT JOIN ai_calls a ON a.id::text=r.call AND a.trace_id=r.trace AND a.prompt_version=r.prompt
      AND a.ok AND a.role='preopen' AND a.task='session_candidates' AND a.at<=$2`,
    [JSON.stringify(inputs),data.asOf]);
  const all=inputs.length>0&&row.priced===inputs.length&&finite(row.usd);
  const cost:Line={label:'장전 AI 호출 비용',value:all?row.usd!.toFixed(6)+' USD':'미확인',
    note:'단가와 사용량 확인 '+row.priced+'/'+inputs.length+'회 · 평가에 연결된 장전 판단만 포함합니다.',
    state:all?'ok':'pending'};
  return {verified:inputs.length>0&&row.matched===inputs.length,cost};
}

/** Read-only. This view cannot run the evaluator, launch a job or call a provider. */
export async function performanceReview(c:Reader,now:Date):Promise<Line[]>{
  if(!ontologyEnabled()||!finite(+now))return unavailable('모의 환경과 평가 시각을 확인하세요.','warning');
  const pub=await published().catch(()=>null);
  if(!pub||pub.result.mode!==mode||pub.result.formula!==formula||!(Date.parse(pub.result.asOf)<=Math.min(+now,Date.now())))
    return unavailable('이 시점에 사용할 수 있는 검증본이 없습니다. 체결과 손익은 미확인입니다.');
  const scope=await bindScope(c);
  const {result,stale}=pub;
  const {verified,cost}=await runCheck(c,result);
  if(!verified&&mode!=='fixture')return unavailable('평가본과 현재 계좌의 장전 판단을 대조할 수 없습니다.','warning');
  const automatic=result.records.filter(d=>!d.legacy&&!d.order?.directed);
  const portfolio=await loadPortfolio(c,result.asOf,mode==='paper'?scope:undefined);
  return [
    {label:'성과 평가본',value:mode==='fixture'?'합성 자료':stale?'이전 검증본':'모의계좌',state:stale?'warning':'ok',
      note:result.asOf+' · 오너 지시 및 불완전 과거 기록 제외 · 매도는 하락이 양수입니다.'},
    ...marketLines(automatic,'KR'),...marketLines(automatic,'US'),
    ...accountLines(result.portfolio,portfolio),cost,
  ];
}
