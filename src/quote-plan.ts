import type {Instrument,Market} from './kis/types.ts';
import {marketClock} from './market-calendar.ts';
import {tapeSymbols} from './market-tape.ts';

type Key = Pick<Instrument,'market'|'symbol'>;
export const quoteKey=(i:Key)=>i.market+':'+i.symbol;
const focused=new Map<string,{item:Instrument;until:number}>();
export function focusQuote(item:Instrument,now=Date.now()){
  const key=quoteKey(item);
  focused.delete(key);
  focused.set(key,{item,until:now+45_000});
  // One owner, up to four selected symbols across windows and tabs.
  if(focused.size>4)focused.delete(focused.keys().next().value!);
}
export function selectedQuotes(now:number){
  for(const [key,row] of focused)if(row.until<=now)focused.delete(key);
  return [...focused.values()].reverse().map(r=>r.item);
}

export function indexPollInterval(market: Market, now: Date) {
  const session=marketClock(market,now);
  if(session.phase==='open')return 15_000;
  if(session.phase==='pre'&&session.open)return Math.min(900_000,Date.parse(session.open)-+now);
  return 900_000;
}
const tape=tapeSymbols.map(i=>({market:i.market,symbol:i.symbol,exchange:i.exchange??'INDEX',name:i.label}));
export type QuoteUniverse={orders:Instrument[];holdings:Instrument[];candidates:Instrument[];watch:Instrument[]};
export type PollTarget={item:Instrument;interval:number;session:string;open:boolean;key:string};
export function quotePlan(now:Date,universe:QuoteUniverse,selected:Instrument[]){
  const sessions={KR:marketClock('KR',now),US:marketClock('US',now)};
  const activeMarkets=(['KR','US'] as const).filter(m=>sessions[m].phase==='open');
  const targets=new Map<string,PollTarget>();
  const streamable:Instrument[]=[];
  function add(item:Instrument,interval:number){
    const index=item.exchange==='INDEX', s=sessions[item.market], key=quoteKey(item);
    if(!s||targets.has(key)||!item.symbol||(!index&&s.phase!=='open'))return;
    if(!index&&item.market==='US'&&!['NASD','NYSE','AMEX'].includes(item.exchange))return;
    targets.set(key,{item,interval,session:s.date+':'+s.phase,open:s.phase==='open',key});
    if(s.phase==='open'&&(!index||item.market==='KR'))streamable.push(item);
  }
  for(const i of tape)if(i.exchange==='INDEX')add(i,indexPollInterval(i.market,now));
  for(const i of selected)add(i,8_000);
  for(const i of universe.orders)add(i,12_000);
  for(const i of universe.holdings)add(i,25_000);
  for(const i of tape)if(i.exchange!=='INDEX')add(i,25_000);
  for(const i of universe.candidates)add(i,90_000);
  for(const i of universe.watch)add(i,120_000);
  // One KIS connection, maximum 41 registrations including four demand-driven books.
  const stream=streamable.slice(0,37);
  return {activeMarkets,targets,stream,overflow:streamable.length-stream.length};
}
export type QuotePlan=ReturnType<typeof quotePlan>;

// A single REST slot rotates between due instruments. Delay grows the score so the
// tail cannot starve when a large holdings list shares the paper API budget.
export class QuotePolls {
  private records=new Map<string,{session:string;due:number;tick:number;failures:number}>();
  sync(plan:QuotePlan,now:number){
    for(const key of this.records.keys())if(!plan.targets.has(key))this.records.delete(key);
    for(const t of plan.targets.values()){
      const r=this.records.get(t.key);
      if(!r||r.session!==t.session)this.records.set(t.key,{session:t.session,due:now,tick:0,failures:0});
      else if(!r.failures)r.due=Math.min(r.due,now+t.interval);
    }
  }
  received(item:Key,at:number){
    const r=this.records.get(quoteKey(item));
    if(r) r.tick=Math.max(r.tick,at);
  }
  recent(key:string,now:number){
    const t=this.records.get(key)?.tick;
    return !!t&&t<=now&&now-t<30_000;
  }
  next(plan:QuotePlan,now:number){
    let best:PollTarget|undefined,score=-Infinity;
    for(const t of plan.targets.values()){
      const r=this.records.get(t.key)!;
      if(now<r.due||this.recent(t.key,now))continue;
      // Give the indices and focused symbols one polling period of head start.
      // A larger fixed boost can starve every other quote during a socket outage.
      const priority=(t.open&&t.interval<=15_000 ? 1 : 0)+(now-r.due+1000)/t.interval;
      if(priority>score){score=priority;best=t;}
    }
    return best;
  }
  completed(t:PollTarget,now:number,ok:boolean){
    const r=this.records.get(t.key);
    if(!r||r.session!==t.session)return;
    r.failures=ok?0:Math.min(5,r.failures+1);
    r.due=now+(ok?t.interval:Math.min(120_000,5000*2**r.failures));
  }
}
