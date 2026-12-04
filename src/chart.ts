import { db } from './db.ts';
import { mode } from './config.ts';
import { fixtureAt } from './fixture.ts';
import { currentBroker } from './worker.ts';
import { instrument } from './market-detail.ts';
import { chartIntervals, exchangeStamp, kisChartPage, minuteCount, type Bar, type Interval } from './kis/chart.ts';
import type { Instrument, Market } from './kis/types.ts';
import { marketClock } from './market-calendar.ts';

const minute=60_000, day=86_400_000, pageSize=80;
export class ChartInputError extends Error {}
export function chartParams(params:URLSearchParams) {
  const unit=params.get('interval') ?? '1d', before=params.get('before');
  if (!chartIntervals.includes(unit as Interval)) throw new ChartInputError('지원하는 봉 간격을 선택해 주세요.');
  if (before!==null && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(before) ||
    !Number.isFinite(Date.parse(before))||new Date(before).toISOString()!==before||before<'1900'||
    Date.parse(before)>Date.now()+day)) throw new ChartInputError('차트 조회 시각이 올바르지 않습니다.');
  return {unit:unit as Interval,before};
}

export function barStart(stamp:string, interval:Interval, market:Market) {
  const d=new Date(stamp), minutes=minuteCount[interval];
  if (minutes) {
    // The US regular session opens on the half-hour under both standard time and DST.
    const offset=interval==='1h'&&market==='US'?30*minute:0,step=minutes*minute;
    return new Date(Math.floor((+d-offset)/step)*step+offset).toISOString();
  }
  d.setUTCHours(0,0,0,0);
  if (interval==='1w') d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
  if (interval==='1mo') d.setUTCDate(1);
  if (interval==='1y') d.setUTCMonth(0,1);
  return d.toISOString();
}
/** Group actual component bars only. A truncated leading component window cannot establish OHLC or volume. */
export function groupBars(rows:Bar[], unit:Interval, interval:Interval, market:Market, leadingMayBePartial=false) {
  const groups=new Map<string,Bar>();
  for (const b of rows) {
    const at=minuteCount[interval] && unit===interval?b.at:barStart(b.at,interval,market);
    const prior=groups.get(at);
    if (!prior) { groups.set(at,{...b,at}); continue; }
    prior.high=prior.high!==null&&b.high!==null?Math.max(prior.high,b.high):null;
    prior.low=prior.low!==null&&b.low!==null?Math.min(prior.low,b.low):null;
    prior.volume=prior.volume!==null&&b.volume!==null?prior.volume+b.volume:null;
    prior.close=b.close;
  }
  const out=[...groups.values()];
  if (out.length && leadingMayBePartial && unit!==interval && barStart(rows[0].at,unit,market)!==out[0].at) {
    // Leave the partial bucket for the next, overlapping request. Never place a guessed candle on the chart.
    if(out.length>1)out.shift();
    else out[0]={...out[0],open:null,high:null,low:null,volume:null};
  }
  return out;
}

function utcDay(stamp:string) {return new Date(stamp.slice(0,4)+'-'+stamp.slice(4,6)+'-'+stamp.slice(6,8)+'T00:00:00Z');}
function latestMinuteEnd(item:Instrument, at:Date) {
  // Start at the last regular session after holidays or before the open. Historical calendar gaps use the provider date.
  for(let i=0;i<=10;i++) {
    const d=new Date(+at-i*day), s=marketClock(item.market,d);
    if(s.phase==='unknown')break;
    if(s.open && s.close && +at>=Date.parse(s.open)) return new Date(Math.min(+at,Date.parse(s.close)));
  }
  return at;
}

async function storeOriginal(item:Instrument,unit:Interval,bars:Bar[]) {
  if(!bars.length)return;
  await db.query(`INSERT INTO chart_bars(market,symbol,unit,at,open,high,low,close,volume)
    SELECT $1,$2,$3,b.* FROM jsonb_to_recordset($4) b(at timestamptz,open numeric,high numeric,low numeric,close numeric,volume numeric)
    ON CONFLICT(market,symbol,unit,at) DO UPDATE SET (open,high,low,close,volume)=
    (excluded.open,excluded.high,excluded.low,excluded.close,excluded.volume)`,
    [item.market,item.symbol,unit,JSON.stringify(bars)]);
}
function originalUnit(market:Market,interval:Interval):Interval {
  if(market==='KR' && minuteCount[interval])return '1m';
  return market==='US' && interval==='1y'?'1mo':interval;
}
async function archived(item:Instrument,interval:Interval,until:string) {
  async function read(unit:Interval,limit:number):Promise<Bar[]> {
    const r=await db.query(`SELECT at,open::float8,high::float8,low::float8,close::float8,volume::float8 FROM chart_bars
    WHERE market=$1 AND symbol=$2 AND unit=$3 AND at<$4 ORDER BY at DESC LIMIT $5`,
      [item.market,item.symbol,unit,until,limit]);
    return r.rows.reverse().map(b=>({...b,at:b.at.toISOString()}));
  }
  const smaller=archiveComponent(interval);
  if(smaller===interval)return read(interval,pageSize+1);
  const width=minuteCount[interval]??({'1w':7,'1mo':31,'1y':12} as const)[interval as '1w'|'1mo'|'1y'];
  const [direct,components]=await Promise.all([read(interval,pageSize+1),read(smaller,(pageSize+1)*width)]);
  const groups=new Map<string,Bar[]>();
  for(const b of components) {
    const key=barStart(b.at,interval,item.market), parts=groups.get(key);
    if(parts)parts.push(b);else groups.set(key,[b]);
  }
  const result=new Map<string,Bar>();
  for(const [at,parts] of groups) {
    // Archived slices may contain gaps between previous downloads. Only a complete set proves the high and low.
    const complete=parts.length===width && parts.every((bar,i)=>{
      const start=new Date(at);
      if(smaller==='1mo') start.setUTCMonth(start.getUTCMonth()+i);
      else if(smaller==='1m') start.setUTCMinutes(start.getUTCMinutes()+i);
      else start.setUTCDate(start.getUTCDate()+i);
      return bar.at===start.toISOString();
    });
    result.set(at,complete?groupBars(parts,smaller,interval,item.market)[0]:
      {at,open:null,high:null,low:null,close:parts[parts.length-1].close,volume:null});
  }
  for (const b of direct) result.set(b.at,b);
  return [...result.values()];
}
function archiveComponent(interval:Interval):Interval {
  return minuteCount[interval]?'1m':interval==='1y'?'1mo':'1d';
}
async function observed(item:Instrument,interval:Interval,until:string) {
  const m=minuteCount[interval], offset=item.market==='US' && interval==='1h'?'00:30:00':'00:00:00';
  const period=({'1d':'day','1w':'week','1mo':'month','1y':'year'} as const)[interval as '1d'|'1w'|'1mo'|'1y'];
  // Choose the last actual sample in each occupied bucket. Unknown extrema and tape volume stay null.
  const r= m ? await db.query(`WITH last_sample AS (
      SELECT as_of FROM quotes WHERE market=$1 AND symbol=$2 AND as_of<$3 ORDER BY as_of DESC LIMIT 1
    ) SELECT DISTINCT ON(at) date_bin($4::interval,coalesce(source_time,as_of),$5::timestamptz) AS at,price::float8 AS close
    FROM quotes WHERE market=$1 AND symbol=$2 AND price>0 AND as_of<$3 AND coalesce(source_time,as_of)<$3
      AND as_of >= (SELECT as_of FROM last_sample) - interval '14 days'
    ORDER BY at DESC,coalesce(source_time,as_of) DESC,as_of DESC,tick_no DESC LIMIT $6`,
    [item.market,item.symbol,until,m+' minutes','2000-01-01T'+offset+'Z',pageSize+1]) :
    await db.query(`SELECT DISTINCT ON(at) date_trunc($4,day::timestamp) AT TIME ZONE 'UTC' AS at,close::float8
      FROM daily_prices WHERE market=$1 AND symbol=$2 AND day<($3::timestamptz AT TIME ZONE 'UTC')::date
      ORDER BY at DESC,day DESC LIMIT $5`,[item.market,item.symbol,until,period,pageSize+1]);
  return r.rows.reverse().map(b=>({at:b.at.toISOString(),open:null,high:null,low:null,close:b.close,volume:null} as Bar));
}

type Provider={bars:Bar[]; source:boolean; error:boolean};
const cache=new Map<string,{until:number;result:Promise<Provider>}>();
const active=new Set<string>();
async function fromKis(item:Instrument,interval:Interval,until:string,first:boolean,now:Date):Promise<Provider> {
  const broker=currentBroker();
  if (!broker || mode==='fixture') return {bars:[],source:false,error:false};
  const minutes=minuteCount[interval];
  let end=new Date(Date.parse(until)-(minutes && !first?minute:1));
  if(minutes) {
    end=latestMinuteEnd(item,end);
    if(mode==='paper' && (item.market==='US'|| exchangeStamp('KR',end).slice(0,8)!==exchangeStamp('KR',now).slice(0,8)))
      return {bars:[],source:false,error:false};
  }
  const key=[item.market,item.symbol,interval,first?'latest':until].join(':');
  const found=cache.get(key);
  if (found && (found.until>Date.now()||active.has(key))) return found.result;
  if(active.size>=3) return {bars:[],source:false,error:true};
  active.add(key);
  const task=(async () => {
    try {
      const originals=new Map<string,Bar>(), maxPages=item.market==='KR' && minutes===60 && mode==='paper'?3:1;
      const unit=originalUnit(item.market,interval);
      for(let i=0;i<maxPages;i++) {
        const result=await kisChartPage(broker.http,item,interval,end,first&&i===0);
        const valid=result.bars.filter(b=>Date.parse(b.at)<=+end);
        if(!valid.length)break;
        valid.forEach(b=>originals.set(b.at,b));
        const previous=new Date(Date.parse(valid[0].at)-minute);
        if(!minutes || +previous>=+end || exchangeStamp(item.market,previous).slice(0,8)!==exchangeStamp(item.market,end).slice(0,8))break;
        end=previous;
      }
      const raw=[...originals.values()].sort((a,b)=>a.at.localeCompare(b.at));
      const bars=groupBars(raw,unit,interval,item.market,true);
      if(unit!==interval) await storeOriginal(item,unit,groupBars(raw,unit,unit,item.market));
      await storeOriginal(item,interval,bars);
      return {bars,source:true,error:false};
    } catch {return {bars:[],source:false,error:true};}
    finally {active.delete(key);}
  })();
  if(cache.size>=200) for(const k of cache.keys())if(!active.has(k)){cache.delete(k);break;}
  cache.set(key,{result:task,until:Date.now()+(first?(minutes?12_000:70_000):300_000)});
  const result=await task;
  if(result.error)cache.delete(key);
  return result;
}

export async function chartPage(market:Market,symbol:string,params:URLSearchParams) {
  const {unit:interval,before}=chartParams(params);
  const item=await instrument(market,symbol);
  if(!item)return null;
  const now=mode==='fixture'?new Date(fixtureAt):new Date(), intraday=!!minuteCount[interval];
  const end=before ?? new Date(intraday?+now+1:+utcDay(exchangeStamp(market,now))+day).toISOString();
  const fetched=await fromKis(item,interval,end,before===null,now);
  let bars=fetched.bars.filter(b=>b.at<end), local=false, usedArchive=false;
  if (!bars.length) {
    const [original,samples]=await Promise.all([archived(item,interval,end),observed(item,interval,end)]);
    const all=new Map(samples.map(b=>[b.at,b]));
    original.forEach(b=>all.set(b.at,b));
    bars=[...all.values()].filter(b=>b.at<end).sort((a,b)=>a.at.localeCompare(b.at));
    local=samples.some(s=>!original.some(o=>o.at===s.at));usedArchive=original.length>0;
  }
  const limited=bars.slice(-pageSize), constraints=[];
  if (mode==='paper' && market==='US' && intraday)constraints.push('미국 모의 분봉은 저장된 시세 관측 구간을 표시합니다.');
  else if(mode==='paper' && intraday)constraints.push('국내 모의 분봉은 당일 조회 및 이전에 저장한 구간을 제공합니다.');
  if(fetched.error)constraints.push('KIS 자료 재조회 대기.');
  if(!bars.length)constraints.push('이 구간에 확인된 자료가 없습니다.');
  else if(bars.some(b=>b.open===null||b.high===null||b.low===null))constraints.push('가격만 확인된 구간은 마지막 관측점으로 표시합니다.');
  const source=mode==='fixture'?'검증용 합성 자료':fetched.bars.length?'한국투자증권 봉 데이터':
    usedArchive?(local?'저장한 KIS 봉 · 시세 관측':'저장한 KIS 봉'):'저장된 시세 관측';
  let nextBefore:string|null=limited[0]?.at ?? null;
  if(nextBefore && !fetched.bars.length && bars.length<=pageSize) {
    const older=await db.query(`SELECT 1 WHERE EXISTS (SELECT FROM chart_bars WHERE market=$1 AND symbol=$2 AND unit IN ($3,$5) AND at<$4)
      OR (${intraday?'EXISTS (SELECT FROM quotes WHERE market=$1 AND symbol=$2 AND as_of<$4 AND price>0)':
      "EXISTS (SELECT FROM daily_prices WHERE market=$1 AND symbol=$2 AND day<($4::timestamptz AT TIME ZONE 'UTC')::date)"})`,
      [market,symbol,interval,nextBefore,archiveComponent(interval)]);
    if(!older.rowCount)nextBefore=null;
  }
  return {market,symbol,interval,bars:limited,nextBefore,asOf:now.toISOString(),source,notice:constraints.join(' ')||null};
}
