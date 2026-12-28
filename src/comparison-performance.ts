import {horizons} from './evaluation.ts';
import {shadowOutcomes} from './shadow-evaluation.ts';
import {replayHash} from './model.ts';
import type {CalendarDay} from './evaluation-types.ts';
import type {Reader} from './ontology.ts';
import type {FrozenSource,Verified} from './comparison-source.ts';

const kinds=['buy','sell','hold','unselected'] as const;
type Observation={
  marker:string;day:string;symbol:string;ref:string;kind:typeof kinds[number];benchmark:string;
  levels:Awaited<ReturnType<typeof shadowOutcomes>>[number]['levels'];
};
function average(values:number[]){
  return values.length?values.reduce((sum,v)=>sum+v,0)/values.length:null;
}
export function groups(rows:Observation[]){
  return kinds.flatMap(kind=>horizons.map((horizon,i)=>{
    const levels=rows.filter(r=>r.kind===kind).map(r=>r.levels[i]);
    const stock=levels.flatMap(l=>l.stockPct===null?[]:[l.stockPct]);
    const paired=levels.flatMap(l=>l.relativePct===null?[]:[l.relativePct]);
    return {kind,horizon,total:levels.length,stockCount:stock.length,paired:paired.length,
      stockPct:average(stock),relativePct:average(paired)};
  }));
}

type Split='review'|'holdout'|'pending';
type Version=Pick<FrozenSource,'model'|'prompt'|'strategy'|'strategyVersion'|'marker'>&{split:Split};
export function breakdowns(rows:Observation[],versions:Version[]){
  const byMarker=new Map<string,Observation[]>();
  for(const row of rows){
    if(!byMarker.has(row.marker))byMarker.set(row.marker,[]);
    byMarker.get(row.marker)!.push(row);
  }
  return (['model','prompt','strategy'] as const).flatMap(axis=>{
    const buckets=new Map<string,{key:string;label:string;split:Split;sessions:number;data:Observation[]}>();
    for(const v of versions){
      const {split,marker}=v;
      const version=v.strategyVersion===null?'기본': 'v'+v.strategyVersion;
      const key=axis==='strategy'?version+'@'+v.strategy:v[axis];
      const label=axis==='strategy'?version+' · '+v.strategy.slice(0,12):key;
      const id=JSON.stringify([key,split]);
      const bucket=buckets.get(id)??{key,label,split,sessions:0,data:[]};
      bucket.sessions++;
      bucket.data.push(...(byMarker.get(marker)??[]));
      buckets.set(id,bucket);
    }
    return [...buckets.values()].map(({data,...b})=>({axis,...b,groups:groups(data).filter(g=>g.total)}));
  });
}

// This compares prices following the decision, not trade P&L. Side never changes the sign.
export async function performance(c:Reader,verified:Verified[],calendar:CalendarDay[],now:Date,manifest:string,
  members:{marker:string;split:Split}[]=[]){
  const rows:Observation[]=[],marketHolds=[];
  for(const {source,event} of verified){
    const {market,day,marker,items,decisionTime}=source;
    const outcomes=await shadowOutcomes(c,market,day,items,now,{calendar,decisionTime});
    for(const [i,{symbol,exchange,ref,kind}] of items.entries()){
      if(kind==='invalid')continue;
      const benchmark=market==='US'?'SP500':exchange==='KOSDAQ'?'KOSDAQ':'KOSPI';
      rows.push({marker,day,ref,symbol,kind,benchmark,levels:outcomes[i].levels});
    }
    for(const side of ['buy','sell'] as const){
      const reason=event.holdReasons[side];
      if(reason)marketHolds.push({day,marker,side,reason});
    }
  }
  const splits=new Map(members.map(m=>[m.marker,m.split]));
  const versions=breakdowns(rows,verified.map(({source})=>({...source,split:splits.get(source.marker)??'pending'})));
  const digest=replayHash(['price-return-1',manifest,rows,marketHolds,versions]);
  return {asOf:now.toISOString(),digest,groups:groups(rows),rows,marketHolds,breakdowns:versions};
}
