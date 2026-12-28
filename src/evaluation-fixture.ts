import {freezeCalendar} from './evaluation-calendar.ts';
import type { EvaluationInput, EvaluationRun } from './evaluation-types.ts';

// Frozen offline cases from the reviewed design. Never included in paper/live results.
export function syntheticEvaluation():EvaluationInput {
  const asOf='2026-12-05T00:00:01.000Z', day='2026-11-02';
  const calendar=freezeCalendar(asOf);
  const run:EvaluationRun={
    market:'US',day,marker:'plan-US-'+day,legacy:false,decidedAt:'2026-11-02T14:12:00Z',
    call:{model:'example',resolvedModel:'example-A',callId:'demo',traceId:'demo',promptHash:'p3',promptVersion:'example@p3',
      requestedAt:'2026-11-02T14:11:00Z',respondedAt:'2026-11-02T14:12:00Z'},
    strategyVersion:1,strategyHash:'demo',holdReasons:{buy:'',sell:''},invalidHolds:0,inputs:[],
  };
  const symbols=['NVDA','AAPL','AMD','TSLA'];
  run.inputs=symbols.map((symbol,i)=>({
    ref:'S'+(i+1),symbol,name:['엔비디아','애플','AMD','테슬라'][i],exchange:'NASD',
    kind: i===0?'buy':i===1?'sell':i===2?'hold':'unselected',side:i===3?null:i===1?'sell':'buy',
    reason:['거래대금과 상승 추세','보유 비중 축소','실적 발표 대기',null][i],
    quantity:[5,2,null,null][i],effectiveQuantity:[5,2,null,null][i],
    candidateId:i<2?symbol:null,gate:null,blocked:null,price:i===0?103:i===1?202:null,evidence:['demo:daily'],
  }));
  const korea:EvaluationRun={...run,market:'KR',marker:'plan-KR-'+day,decidedAt:'2026-11-01T23:50:00Z',
    call:null,inputs:[],holdReasons:{buy:'발표 대기',sell:'추세 유지'}};
  const input:EvaluationInput={schema:1,mode:'fixture',asOf,calendar,runs:[run,korea],
    orders:[],prices:[],other:{owner:0,rule:0,external:0},portfolio:[]};
  for(const [i,symbol] of symbols.slice(0,2).entries())input.orders.push({
    candidateId:symbol,market:'US',day,symbol,side:i?'sell':'buy',directed:false,status:i?'filled':'cancelled',
    receipt:true,quantity:i?2:5,filled:i?2:3,amount:i?404:303,basis:i?215:null,observedAt:'2026-11-02T21:05:00Z',
    observationRef:'observation:'+(i+1),
  });
  for(const [symbol,open,d1,d5,d20] of [['NVDA',100,101,106,112],['AAPL',200,198,190,220],
    ['AMD',150,153,160.5,163.5],['SP500',5000,5025,5100,5250],['KOSPI',3000,3030,3030,3030]] as const){
    const market=symbol==='KOSPI'?'KR':'US', index=market==='KR'||symbol==='SP500';
    const dates=calendar[market].filter(s=>s.open&&s.day>=day);
    for(const [i,close] of [[0,d1],[4,d5],[19,d20]]){
      const s=dates[i];
      input.prices.push({market,kind:index?'index':'stock',symbol,day:s.day,revision:1,observedAt:s.close!,sessionClose:s.close!,
        open,close,adjustment:index?'index':'adjusted',source:'synthetic'});
    }
  }
  return input;
}
