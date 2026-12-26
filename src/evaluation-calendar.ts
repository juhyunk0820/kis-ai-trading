import {marketClock} from './market-calendar.ts';
import type { EvaluationInput, Market } from './evaluation-types.ts';

export function freezeCalendar(asOf:string):EvaluationInput['calendar'] {
  const days=(market:Market)=>Array.from({length:225},(_,i)=>{
    const date=new Date(Date.parse(asOf)+(i-182)*86400000);
    const {date:day,open,close,phase}=marketClock(market,date);
    return {day,open,close,unknown:phase==='unknown'};
  });
  return {KR:days('KR'),US:days('US')};
}
