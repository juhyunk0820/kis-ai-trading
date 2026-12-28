import {horizons,linkOutcomes,scoreOutcomes} from './evaluation.ts';
import {freezeCalendar} from './evaluation-calendar.ts';
import type {Bar,CalendarDay,EvaluationInput,EvaluationRun,Market} from './evaluation-types.ts';
import type {Reader} from './ontology.ts';

type Instrument={symbol:string;exchange:string};
type Level={horizon:typeof horizons[number];day?:string|null;revisions?:(number|null)[];stockPct:number|null;benchmarkPct:number|null;
  relativePct:number|null;reason:string|null};
type Outcome={symbol:string;levels:Level[]};
const reasons:Record<string,string>={
  calendar:'거래 일정 미확인',waiting:'평가 거래일 마감 대기',missing_close:'종목 종가 미확인',
  missing_open:'기준일 시가 미확인',missing_index:'기준 지수 시가 또는 종가 미확인',
  late:'장전 판단 시각 미확인',
};
const unscored=(reason:string):Level[]=>horizons.map(horizon=>({
  horizon,stockPct:null,benchmarkPct:null,relativePct:null,reason,
}));

/** Post-decision scoring only. Both arms share the same observed price revisions.
 * A synthetic long direction supplies the existing evaluator with every input,
 * including symbols neither arm selected. No broker quantity or order is linked. */
export async function shadowOutcomes(c:Reader,market:Market,day:string,symbols:Instrument[],now:Date,
  pinned?:{calendar:CalendarDay[];decisionTime:string}):Promise<Outcome[]>{
  if(!symbols.length)return [];
  const missing=(reason:string)=>symbols.map(({symbol})=>({symbol,levels:unscored(reason)}));
  const noon=new Date(day+'T12:00:00Z');
  if(!Number.isFinite(+now)||!Number.isFinite(+noon)||noon.toISOString().slice(0,10)!==day)return missing('기준일 미확인');
  // Anchor on the requested day so a long replay cannot run out of calendar history.
  const calendar=pinned?{KR:pinned.calendar,US:pinned.calendar}:freezeCalendar(noon.toISOString());
  const start=calendar[market].find(d=>d.day===day);
  if(!start?.open||!start.close||start.unknown)return missing(reasons.calendar);
  if(+now<Date.parse(start.close))return missing(reasons.waiting);
  const unique=new Map<string,Instrument>(),ambiguous=new Set<string>();
  for(const item of symbols){
    if(!item.symbol||market==='KR'&&!['KOSPI','KOSDAQ'].includes(item.exchange)||
      (unique.has(item.symbol)&&unique.get(item.symbol)!.exchange!==item.exchange))ambiguous.add(item.symbol);
    unique.set(item.symbol,item);
  }
  const wanted=[...unique.values()].filter(s=>!ambiguous.has(s.symbol));
  if(!wanted.length)return missing('거래소 식별 불가');
  const run:EvaluationRun={
    market,day,marker:'shadow-'+market+'-'+day,legacy:false,decidedAt:pinned?.decisionTime??new Date(Date.parse(start.open)-1).toISOString(),
    call:null,strategyVersion:null,strategyHash:null,holdReasons:{buy:'',sell:''},invalidHolds:0,
    inputs:wanted.map(({symbol,exchange},i)=>({ref:'S'+(i+1),symbol,name:symbol,exchange,kind:'buy',side:'buy',
      reason:null,quantity:null,effectiveQuantity:null,candidateId:null,gate:null,blocked:null,evidence:[],price:null})),
  };
  const input:EvaluationInput={schema:1,mode:'fixture',asOf:now.toISOString(),runs:[run],orders:[],prices:[],
    other:{owner:0,rule:0,external:0},calendar,portfolio:[]};
  const linked=linkOutcomes(input);
  const dates=calendar[market].filter(d=>d.day>=day&&d.open&&d.close).slice(0,Math.max(...horizons));
  const due=horizons.flatMap(h=>{
    const close=dates[h-1]?.close;
    return close&&Date.parse(close)<=+now?[dates[h-1].day]:[];
  });
  const {rows}=await c.query<Omit<Bar,'observedAt'|'sessionClose'>&{observedAt:Date;sessionClose:Date}>(`
    SELECT DISTINCT ON(kind,symbol,day) market,kind,symbol,day::text AS day,revision,
      session_close AS "sessionClose",observed_at AS "observedAt",open::float8,close::float8,source,adjustment
    FROM price_revisions
    WHERE market=$1 AND day=ANY($2::date[]) AND session_close<=observed_at AND observed_at<=$3
      AND ((kind='stock' AND symbol=ANY($4::text[])) OR (kind='index' AND symbol=ANY($5::text[])))
    ORDER BY kind,symbol,day,observed_at DESC,revision DESC`,
    [market,due,now,wanted.map(s=>s.symbol),[...new Set(linked.map(d=>d.benchmark))]]);
  input.prices=rows.filter(p=>p.adjustment===(p.kind==='stock'?'adjusted':'index')&&Number.isFinite(p.close)&&p.close>0&&(p.open===null||Number.isFinite(p.open)&&p.open>0))
    .map(p=>({...p,sessionClose:p.sessionClose.toISOString(),observedAt:p.observedAt.toISOString()}));
  const results=new Map(scoreOutcomes(input,linked).records.map(r=>[r.symbol,r.levels]));
  return symbols.map(({symbol})=>({symbol,levels:results.get(symbol)?.map(s=>({
    horizon:s.h,stockPct:s.stockPct,benchmarkPct:s.indexPct,relativePct:s.relative,
    ...(pinned?{day:s.day,revisions:s.revisions}:{}),
    reason:s.state==='scored'?null:reasons[s.state]??'평가 자료 미확인',
  }))??unscored('거래소 식별 불가')}));
}
