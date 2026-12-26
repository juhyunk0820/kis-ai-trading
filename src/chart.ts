import { db } from './db.ts';
import { mode } from './config.ts';
import { fixtureAt } from './fixture.ts';
import { currentBroker } from './worker.ts';
import { instrument } from './market-detail.ts';
import { chartIntervals, exchangeStamp, kisChartPage, minuteCount, type Bar, type Interval } from './kis/chart.ts';
import type { Instrument, Market } from './kis/types.ts';
import type { KisHttp } from './kis/http.ts';
import { lastClosedSession, marketClock } from './market-calendar.ts';
export { lastClosedSession } from './market-calendar.ts';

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

async function storeOriginal(item:Instrument,unit:Interval,bars:Bar[],now:Date) {
  // A daily candle of a session that has not closed yet is still forming: it stays out of both stores, so the
  // settled close later written for that day is the only version signals, backtests and saved charts ever read.
  if(unit==='1d')bars=settledBars(item.market,bars,now);
  if(!bars.length)return;
  await db.query(`INSERT INTO chart_bars(market,symbol,unit,at,open,high,low,close,volume,stored_at)
    SELECT $1,$2,$3,b.*,now() FROM jsonb_to_recordset($4) b(at timestamptz,open numeric,high numeric,low numeric,close numeric,volume numeric)
    ON CONFLICT(market,symbol,unit,at) DO UPDATE SET (open,high,low,close,volume,stored_at)=
    (excluded.open,excluded.high,excluded.low,excluded.close,excluded.volume,excluded.stored_at)`,
    [item.market,item.symbol,unit,JSON.stringify(bars)]);
  // Daily candles are the same adjusted series the scanner and backtests read: keep one daily store.
  if(unit==='1d')await db.query(`INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume,stored_at)
    SELECT $1,$2,(b.at AT TIME ZONE 'UTC')::date,
      CASE WHEN b.open>0 THEN b.open END,CASE WHEN b.high>0 THEN b.high END,CASE WHEN b.low>0 THEN b.low END,b.close,b.volume,now()
    FROM jsonb_to_recordset($3) b(at timestamptz,open numeric,high numeric,low numeric,close numeric,volume numeric) WHERE b.close>0
    ON CONFLICT(market,symbol,day) DO UPDATE SET close=excluded.close,volume=coalesce(excluded.volume,daily_prices.volume),
      open=coalesce(excluded.open,daily_prices.open),high=coalesce(excluded.high,daily_prices.high),
      low=coalesce(excluded.low,daily_prices.low),stored_at=excluded.stored_at`,
    [item.market,item.symbol,JSON.stringify(bars)]);
}
/** Daily candles up to the last session that has closed at `now` (all of them when the calendar is unknown). */
export function settledBars<T extends {at:string}>(market:Market,bars:T[],now:Date):T[] {
  const last=lastClosedSession(market,now);
  return last?bars.filter(b=>b.at.slice(0,10)<=last.date):bars;
}
function originalUnit(market:Market,interval:Interval):Interval {
  if(market==='KR' && minuteCount[interval])return '1m';
  return market==='US' && interval==='1y'?'1mo':interval;
}
async function archived(item:Instrument,interval:Interval,until:string) {
  async function read(unit:Interval,limit:number):Promise<Bar[]> {
    const r=await db.query(`SELECT at,open::float8,high::float8,low::float8,close::float8,volume::float8,coalesce(stored_at,'epoch') AS stored FROM chart_bars
    WHERE market=$1 AND symbol=$2 AND unit=$3 AND at<$4 ORDER BY at DESC LIMIT $5`,
      [item.market,item.symbol,unit,until,limit]);
    const stamp=new Map<string,number>();
    const bars=new Map<string,Bar>(r.rows.map(({stored,...b})=>{const at=b.at.toISOString();stamp.set(at,+stored);return [at,{...b,at}];}));
    if(unit==='1d') {
      // Days the scanner or the history backfill stored count as saved candles too. Of two versions of a day the
      // newer one wins (a full candle over a close-only one when both are as new), so the candle served is the
      // same row version the settlement check in savedWindowSettled looks at.
      const d=await db.query(`SELECT day::timestamp AT TIME ZONE 'UTC' AS at,open::float8,high::float8,low::float8,close::float8,volume::float8,coalesce(stored_at,'epoch') AS stored
        FROM daily_prices WHERE market=$1 AND symbol=$2 AND day<($3::timestamptz AT TIME ZONE 'UTC')::date ORDER BY day DESC LIMIT $4`,
        [item.market,item.symbol,until,limit]);
      for(const {stored:when,...b} of d.rows) {
        const at=b.at.toISOString(), stored=bars.get(at), mine=+when, theirs=stamp.get(at) ?? -Infinity;
        if(!stored || mine>theirs || (mine===theirs && stored.open===null && b.open!==null))bars.set(at,ohlcBar({...b,at}));
      }
    }
    return [...bars.values()].sort((a,b)=>a.at.localeCompare(b.at)).slice(-limit);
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
  for (const b of direct) {
    const fromComponents=result.get(b.at);
    if(!fromComponents || (fromComponents.open===null && fromComponents.close===b.close))result.set(b.at,b);
  }
  return [...result.values()];
}
function archiveComponent(interval:Interval):Interval {
  return minuteCount[interval]?'1m':interval==='1y'?'1mo':'1d';
}
/** Keeps stored daily extrema only when they are consistent with the bar; otherwise the bar shows as a close-only point. */
export function ohlcBar(b:{at:string;open:number|null;high:number|null;low:number|null;close:number;volume:number|null}):Bar {
  const {open,high,low,close}=b;
  const whole=open!==null && high!==null && low!==null && low<=Math.min(open,close) && high>=Math.max(open,close);
  return whole ? {...b} as Bar : {at:b.at,open:null,high:null,low:null,close,volume:b.volume} as Bar;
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
    // Daily and longer buckets: the first open, last close and the extrema only when every day in the bucket has them.
    await db.query(`SELECT date_trunc($4,day::timestamp) AT TIME ZONE 'UTC' AS at,
        ((array_agg(open ORDER BY day))[1])::float8 AS open,
        (CASE WHEN count(high)=count(*) THEN max(high) END)::float8 AS high,
        (CASE WHEN count(low)=count(*) THEN min(low) END)::float8 AS low,
        ((array_agg(close ORDER BY day DESC))[1])::float8 AS close,
        (CASE WHEN count(volume)=count(*) THEN sum(volume) END)::float8 AS volume
      FROM daily_prices WHERE market=$1 AND symbol=$2 AND day<($3::timestamptz AT TIME ZONE 'UTC')::date
      GROUP BY 1 ORDER BY 1 DESC LIMIT $5`,[item.market,item.symbol,until,period,pageSize+1]);
  return r.rows.reverse().map(b=>m ? {at:b.at.toISOString(),open:null,high:null,low:null,close:b.close,volume:null} as Bar :
    ohlcBar({at:b.at.toISOString(),open:b.open,high:b.high,low:b.low,close:b.close,volume:b.volume}));
}

// KIS paper returns at most 30 one-minute candles in each domestic request. Align older pages
// to the same session grid so changes between 1m/5m/15m/1h reuse the identical source pages.
export function minutePageEnds(open:number,end:number,interval:Interval,latest=end) {
  const chunk=30*minute, start=Math.max(open,end-(pageSize+1)*(minuteCount[interval]??1)*minute);
  const head=Math.min(latest,open+Math.ceil((end-open)/chunk)*chunk);
  const ends=[head];
  for(let edge=open+Math.floor((head-open-1)/chunk)*chunk; edge>=open; edge-=chunk) {
    if(ends.at(-1)!-29*minute<=start)break;
    ends.push(edge);
  }
  return ends;
}

type ProviderPage = {bars:Bar[]; expires:number; pending?:Promise<void>; error:boolean};
const pageCache=new Map<string,ProviderPage>();
let pendingPages=0;

function requestPage(key:string,ttl:number,load:()=>Promise<Bar[]>):ProviderPage {
  const cached=pageCache.get(key);
  if(cached && (cached.pending || cached.expires>Date.now()))return cached;
  if(pendingPages>=3)return {bars:cached?.bars??[],expires:0,error:false};
  for(const [id,page] of pageCache){
    if(pageCache.size<240)break;
    if(!page.pending && id!==key)pageCache.delete(id);
  }
  const page:ProviderPage={bars:cached?.bars??[],expires:0,error:false};
  pageCache.set(key,page);
  pendingPages++;
  page.pending=load().then(bars=>{
    page.bars=bars;
    page.expires=Date.now()+ttl;
  },()=>{
    page.error=true;
    page.expires=Date.now()+30_000;
  }).finally(()=>{pendingPages--;delete page.pending;});
  return page;
}

type WindowResult={bars:Bar[]; loading:boolean; error:boolean; wait?:Promise<void>};
type ChartFeed=Pick<KisHttp,'mode'|'request'>;
function fromKis(feed:ChartFeed|undefined,item:Instrument,interval:Interval,until:string,first:boolean,now:Date):WindowResult {
  const blank={bars:[],loading:false,error:false};
  if (!feed || mode==='fixture')return blank;
  const minutes=minuteCount[interval], domesticMinutes=item.market==='KR' && !!minutes;
  let end = new Date(Date.parse(until)-1);
  if(minutes) {
    // KIS can return 120 US bars all after the regular close (including short
    // sessions). Clamping the cursor to that close would discard the entire
    // page and its continuation. Retain observed extended-hours bars.
    end=domesticMinutes?latestMinuteEnd(item,end):new Date(Math.min(+end,+now));
    end=new Date(Math.floor(+end/minute)*minute);
    if(mode==='paper' && domesticMinutes && exchangeStamp('KR',end).slice(0,8)!==exchangeStamp('KR',now).slice(0,8))return blank;
  }
  const session=marketClock(item.market,end);
  const latest=first || !session.close ? +end : Math.min(Math.floor(+now/minute)*minute,Date.parse(session.close));
  const ends=domesticMinutes && session.open ? minutePageEnds(Date.parse(session.open),+end,interval,latest) : [+end];
  const unit=originalUnit(item.market,interval), raw=new Map<string,Bar>();
  let loading=false, error=false, wait:Promise<void>|undefined;
  let coveredFrom=Infinity;
  for(const [index,edge] of ends.entries()) {
    if(index>0 && coveredFrom<=Math.max(edge-29*minute,Date.parse(session.open!)))continue;
    const date=new Date(edge), current=first && index===0;
    // A forming minute has a stable key throughout that minute. Non-intraday latest pages use
    // the exchange date. A historical US continuation and latest use different KIS parameters.
    const stamp=minutes ? date.toISOString() : date.toISOString().slice(0,10);
    const key=[item.market,item.exchange,item.symbol,unit,stamp,item.market==='US'&&minutes?current:''].join(':');
    const forming=minutes ? edge>=+now-minute : current;
    const page=requestPage(key,forming?(minutes?12_000:70_000):6*3_600_000,async()=>{
      const result=await kisChartPage(feed,item,unit,date,current);
      const valid=result.bars.filter(b=>Date.parse(b.at)<=edge &&
        (!domesticMinutes || !session.open || Date.parse(b.at)>=Date.parse(session.open)));
      const originals=groupBars(valid,unit,unit,item.market);
      await storeOriginal(item,unit,originals,now);
      return originals;
    });
    // Newer (including live) windows win at their overlapping edge.
    for(const b of page.bars)if(b.at<until && !raw.has(b.at))raw.set(b.at,b);
    if(page.bars.length)coveredFrom=Math.min(coveredFrom,Date.parse(page.bars[0].at));
    if(page.error){error=true;break;}
    if(page.pending || !page.expires){loading=true;wait=page.pending;break;}
    if(!page.bars.length && !raw.size)break;
  }
  const bars=groupBars([...raw.values()].sort((a,b)=>a.at.localeCompare(b.at)),unit,interval,item.market,true);
  return {bars,loading,error,wait};
}

/** Largest calendar gap between consecutive stored bars that still means "nothing missing" (holidays included). */
const settledGapDays:Partial<Record<Interval,number>>={'1d':12,'1w':21,'1mo':62,'1y':400};
/**
 * True when the saved bars already fill a whole page: complete candles, no hole wider than a holiday break,
 * reaching up to the requested edge. The newest daily page also needs today's (or the last session's) candle
 * written after that session closed, and the market must not be trading.
 */
export async function savedWindowSettled(item:Instrument,interval:Interval,end:string,before:string|null,saved:Bar[],now:Date) {
  const gap=settledGapDays[interval];
  if(!gap || saved.length<=pageSize || saved.some(b=>b.open===null||b.high===null||b.low===null))return false;
  const window=saved.slice(-(pageSize+1));
  for(let i=1;i<window.length;i++)if(Date.parse(window[i].at)-Date.parse(window[i-1].at)>gap*day)return false;
  if(before!==null)return Date.parse(end)-Date.parse(window.at(-1)!.at)<=gap*day;
  if(interval!=='1d' || marketClock(item.market,now).phase==='open')return false;
  const last=lastClosedSession(item.market,now);
  if(!last || window.at(-1)!.at.slice(0,10)<last.date)return false;
  const r=await db.query(`SELECT 1 WHERE EXISTS (SELECT FROM daily_prices WHERE market=$1 AND symbol=$2 AND day=$3::date AND stored_at>=$4)
    OR EXISTS (SELECT FROM chart_bars WHERE market=$1 AND symbol=$2 AND unit='1d' AND at=($3::date)::timestamp AT TIME ZONE 'UTC' AND stored_at>=$4)`,
    [item.market,item.symbol,window.at(-1)!.at.slice(0,10),last.close]);
  return !!r.rowCount;
}

export async function chartPage(market:Market,symbol:string,params:URLSearchParams,feed:ChartFeed|undefined=currentBroker()?.http) {
  const {unit:interval,before}=chartParams(params);
  const item=await instrument(market,symbol);
  if(!item)return null;
  const now=mode==='fixture'?new Date(fixtureAt):new Date(), intraday=!!minuteCount[interval];
  const end=before ?? new Date(intraday?+now+1:+utcDay(exchangeStamp(market,now))+day).toISOString();
  const saved=await archived(item,interval,end);
  // A window the database already holds whole is served without asking KIS again.
  const settled=!intraday && mode!=='fixture' && await savedWindowSettled(item,interval,end,before,saved,now);
  const blank:WindowResult={bars:[],loading:false,error:false};
  const fetchWindow=()=>settled?blank:fromKis(feed,item,interval,end,before===null,now);
  let fetched=fetchWindow();
  // Serve persisted candles immediately while fresh KIS data or the next source page is in flight.
  const needSamples=(!saved.length && !fetched.bars.length) || (!fetched.loading && !fetched.bars.length);
  const samples=needSamples ? await observed(item,interval,end) : [];
  if(fetched.wait && !saved.length && !samples.length && !fetched.bars.length) {
    let timer:NodeJS.Timeout|undefined;
    try {await Promise.race([fetched.wait,new Promise<void>(resolve=>{timer=setTimeout(resolve,650);})]);}
    finally {clearTimeout(timer);}
  }
  if(fetched.loading)fetched=fetchWindow();
  const all=new Map<string,Bar>();
  for(const bar of [...samples,...saved])if(bar.at<end)all.set(bar.at,bar);
  for(const bar of fetched.bars) {
    const stored=all.get(bar.at);
    if(bar.at<end && (bar.open!==null || !stored || stored.close!==bar.close || stored.open===null))all.set(bar.at,bar);
  }
  const bars=[...all.values()].sort((a,b)=>a.at.localeCompare(b.at));
  const limited=bars.slice(-pageSize), constraints=[];
  if (market==='US' && intraday && mode!=='fixture') {
    const sessions=limited.map(b=>marketClock('US',new Date(b.at)));
    const outOfHours=sessions.some(s=>s.phase!=='open' && s.phase!=='unknown');
    const gap=limited.some((b,i)=>i>0 && sessions[i].date===sessions[i-1].date &&
      Date.parse(b.at)-Date.parse(limited[i-1].at)>minuteCount[interval]!*minute);
    constraints.push(['뉴욕 현지 시간',mode==='paper'?'모의 시세 지연 가능':null,
      outOfHours?'정규장 외 포함':null,gap?'자료가 없는 구간은 생략':null].filter(Boolean).join(' · '));
    if (samples.some(b=>all.get(b.at)===b))constraints.push('저장된 시세는 구간별 마지막 관측점만 표시합니다.');
  } else if(mode==='paper' && intraday)constraints.push('국내 모의 분봉은 당일 조회 및 이전에 저장한 구간을 제공합니다.');
  if(fetched.error)constraints.push('KIS 자료 재조회 대기.');
  if(!bars.length && !fetched.loading)constraints.push('이 구간에 확인된 자료가 없습니다.');
  if(bars.some(b=>b.open===null||b.high===null||b.low===null))constraints.push('가격만 확인된 구간은 마지막 관측점으로 표시합니다.');
  const source=mode==='fixture'?'검증용 합성 자료':fetched.bars.length?'한국투자증권 봉 데이터':
    saved.length?'저장한 KIS 봉':samples.length?'저장된 시세 관측':fetched.loading?'KIS 조회 중':'한국투자증권';
  let nextBefore:string|null=limited[0]?.at ?? null;
  if(nextBefore && bars.length<=pageSize) {
    const canAskProvider=fetched.bars.length>0 && (!intraday || mode!=='paper' || market==='US' ||
      (market==='KR'&& exchangeStamp('KR',new Date(nextBefore)).slice(0,8)===exchangeStamp('KR',now).slice(0,8) &&
        Date.parse(nextBefore)>Date.parse(marketClock('KR',new Date(nextBefore)).open??'')));
    if(!canAskProvider) {
      const older=await db.query(`SELECT 1 WHERE EXISTS (SELECT FROM chart_bars WHERE market=$1 AND symbol=$2 AND unit IN ($3,$5) AND at<$4)
        OR (${intraday?'EXISTS (SELECT FROM quotes WHERE market=$1 AND symbol=$2 AND as_of<$4 AND price>0)':
        "EXISTS (SELECT FROM daily_prices WHERE market=$1 AND symbol=$2 AND day<($4::timestamptz AT TIME ZONE 'UTC')::date)"})`,
        [market,symbol,interval,nextBefore,archiveComponent(interval)]);
      if(!older.rowCount)nextBefore=null;
    }
  }
  return {market,symbol,interval,bars:limited,nextBefore,asOf:now.toISOString(),source,notice:constraints.join(' ')||null,
    ...(fetched.loading?{refreshAfterMs:1500}:{})};
}
