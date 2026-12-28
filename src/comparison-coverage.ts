import type {Reader} from './ontology.ts';
import {bindScope} from './ontology.ts';
import {calendarDay} from './comparison-cohorts.ts';
import {marketClock} from './market-calendar.ts';
import {sourceCheck} from './comparison-source.ts';
import {missingReason} from './comparison-reasons.ts';
import {shadowOutcomes} from './shadow-evaluation.ts';
import type {CalendarDay,Market} from './evaluation-types.ts';

type Metric={label:string;value:string;note:string;state:'ok'|'pending'|'warning'};
type Window={period:string;market:Market|'ALL'};
const shift=(day:string,n:number)=>new Date(Date.parse(day)+86400000*n).toISOString().slice(0,10);

// Select expected dates before reading any trading record. Holidays and unfinished sessions are not gaps.
export function scheduled(market:Market,now:Date,window?:Window){
  const today=marketClock(market,now).date;
  const end=window?shift(window.period,window.market==='ALL'?6:0):today;
  const first=window?.period??shift(today,-60);
  const days:string[]=[],unknown:string[]=[];
  for(let day=end;day>=first&&days.length<20;day=shift(day,-1)){
    if(day>today)continue;
    const d=calendarDay(market,day);
    if(d.unknown)unknown.push(day);
    else if(d.close&&Date.parse(d.close)<=+now)days.push(day);
  }
  return {days,unknown};
}

export async function coverageReview(c:Reader,now:Date,window?:Window):Promise<Metric[]>{
  const scope=await bindScope(c);
  const metrics:Metric[]=[],prices:Metric[]=[];
  for(const market of ['KR','US'] as const){
    if(window&&window.market!=='ALL'&&market!==window.market)continue;
    const {days,unknown}=scheduled(market,now,window),name=market==='KR'?'국내':'미국';
    const gaps:string[]=[],missing:string[]=[];
    let verified=0,holds=0,idle=0,blocked=0,pairs=0,due=0,unchecked=0;
    if(days.length){
      // A 20-session result due today can come from a decision before the review window.
      const calendar:CalendarDay[]=[];
      for(let day=shift(days.at(-1)!,-45);day<=shift(days[0],45);day=shift(day,1))calendar.push(calendarDay(market,day));
      const sessions=calendar.filter(d=>d.close&&d.open&&d.day<=days[0]).map(d=>d.day);
      const range=sessions.slice(Math.max(0,sessions.indexOf(days.at(-1)!)-19)).reverse();
      const markers=range.map(d=>'plan-'+market+'-'+d);
      const records=(await c.query<{marker:string;committed:boolean;captured:boolean}>(`
        SELECT marker,w.key IS NOT NULL AS committed,e.event IS NOT NULL AS captured
        FROM unnest($1::text[]) a(marker)
        LEFT JOIN worker_state w ON w.key=a.marker AND w.updated_at<=$2
        LEFT JOIN (SELECT marker AS key,event FROM evaluation_runs WHERE recorded_at<=$2) e ON e.key=a.marker`,[markers,now])).rows;
      const found=new Map(records.map(p=>[p.marker,p]));
      const deadline=performance.now()+3200;
      for(const day of range){
        const marker='plan-'+market+'-'+day,p=found.get(marker),current=days.includes(day);
        const pos=sessions.indexOf(day);
        const horizons=[1,5,20].filter(h=>days.includes(sessions[pos+h-1]));
        if(!horizons.length)continue;
        if(!p?.committed||!p.captured){
          if(current){
            const reason=!p?.committed&&!p?.captured?await missingReason(c,market,day,now):null;
            gaps.push(day+' '+(reason??(!p?.committed&&!p?.captured?'실행·원본 미확인':p.committed?'원본 미확인':'실행 기록 누락')));
          }
          continue;
        }
        if(performance.now()>deadline){
          if(current)gaps.push(day+' 확인 대기');
          unchecked++;continue;
        }
        const source=await sourceCheck(c,scope,marker,now,'inspect');
        if(!source.ok){
          if(current)gaps.push(day+' 원본 미확인 · '+source.reason);
          else unchecked++;
          continue;
        }
        const {event:e}=source;
        if(current){
          verified++;
          holds+=e.inputs.filter(i=>i.kind==='hold').length;
          idle+=e.inputs.filter(i=>i.kind==='unselected').length;
          blocked+=e.inputs.filter(i=>i.blocked||i.gate==='stopped').length;
        }
        const values=await shadowOutcomes(c,market,day,source.source.items,now,{calendar,decisionTime:e.decidedAt});
        for(const row of values)for(const l of row.levels){
          if(!horizons.includes(l.horizon))continue;
          due++;
          if(l.relativePct!==null)pairs++;
          else if(missing.length<5)missing.push(day+' '+row.symbol+' '+l.horizon+'일 '+(l.reason??'미확인'));
        }
      }
    }
    if(unknown.length)gaps.push('거래 일정 미확정 '+unknown.length+'일 · '+unknown[0]);
    if(verified)gaps.push('확인된 회차의 종목 보류 '+holds+' · 미선정 '+idle+' · 제한 차단 '+blocked);
    metrics.push({label:name+' 장전 입력·전달 확인',value:days.length?verified+' / '+days.length+'회':'마감 거래일 없음',
      state:verified<days.length||unknown.length?'warning':!days.length?'pending':'ok',
      note:gaps.join(' · ')||'확정된 거래일이 없습니다.'});
    if(unchecked)missing.push('판단 확인 대기 '+unchecked+'회');
    prices.push({label:name+' 만기 종목·지수 대조',value:due?pairs+' / '+due+'건':'대상 미확인',
      state:missing.length?'warning':due?'ok':'pending',note:'원본 확인 회차 중 기간 내 만기가 된 1·5·20거래일 결과'+
        (missing.length?' · '+missing.join(' · '):'')});
  }
  return [...metrics,...prices];
}
