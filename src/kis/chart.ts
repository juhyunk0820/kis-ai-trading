import {rows,number,type KisHttp} from './http.ts';
import {dateValue,validateInstrument} from './client.ts';
import {checkUsInstrument,usVenue} from './us-response.ts';
import type {Instrument, Market} from './types.ts';

export const chartIntervals=['1m','5m','15m','1h','1d','1w','1mo','1y'] as const;
export type Interval=typeof chartIntervals[number];
export type Bar={at:string;open:number|null;high:number|null;low:number|null;close:number;volume:number|null};
export const minuteCount:Partial<Record<Interval,number>>={'1m':1,'5m':5,'15m':15,'1h':60};
const zones={KR:'Asia/Seoul',US:'America/New_York'};
const clocks=Object.fromEntries(Object.entries(zones).map(([m,timeZone])=>[m,new Intl.DateTimeFormat('sv-SE',
  {timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})]));
export function exchangeStamp(market:Market,date:Date) {
  return clocks[market].format(date).replace(/[^0-9]/g,'');
}
function validDay(input:unknown) {
  if(typeof input!=='string') return null;
  try {return dateValue(input).toISOString().slice(0,10);} catch {return null;}
}
function minuteStamp(d:unknown,t:unknown) {
  const day=validDay(d);
  if(!day || typeof t!=='string'|| !/^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(t))return null;
  return new Date(day+'T'+t.slice(0,2)+':'+t.slice(2,4)+':00+09:00').toISOString();
}
function usMinuteStamp(row:Record<string,unknown>) {
  const stamp=minuteStamp(row.kymd,row.khms);
  if(!stamp)return null;
  // The Korean date can be a day ahead. Compare both fields in New York
  // time even across a DST boundary before admitting a bar to the archive.
  const local=exchangeStamp('US',new Date(stamp));
  if(row.xymd && row.xymd!==local.slice(0,8))return null;
  if(row.xhms && (typeof row.xhms!=='string'||!/^\d{4}[0-5]\d$/.test(row.xhms)||row.xhms.slice(0,4)!==local.slice(8,12)))return null;
  return stamp;
}
export function parseChartRows(input:unknown,market:Market,minute:boolean):Bar[] {
  const kr=market==='KR', out=new Map<string,Bar>();
  for (const row of rows(input)) {
    const date=validDay(row[kr?'stck_bsop_date':'xymd']);
    const at=minute?(kr?minuteStamp(row.stck_bsop_date,row.stck_cntg_hour):usMinuteStamp(row)):date&&date+'T00:00:00.000Z';
    if (!at) continue;
    const close=number(row[kr?(minute?'stck_prpr':'stck_clpr'):(minute?'last':'clos')]);
    if(close===null||close<=0)continue;
    const open=number(row[kr?'stck_oprc':'open']),high=number(row[kr?'stck_hgpr':'high']),low=number(row[kr?'stck_lwpr':'low']);
    const full=open!==null&&open>0&&low!==null&&low>0&&high!==null&&high>=Math.max(open,close)&&low<=Math.min(open,close);
    const v=number(row[kr?(minute?'cntg_vol':'acml_vol'):(minute?'evol':'tvol')]);
    out.set(at,{at,open:full?open:null,high:full?high:null,low:full?low:null,close,volume:v!==null&&v>=0?v:null});
  }
  return [...out.values()].sort((a,b)=>a.at.localeCompare(b.at));
}
const kr='/uapi/domestic-stock/v1/quotations/', us='/uapi/overseas-price/v1/quotations/';
export async function kisChartPage(http:Pick<KisHttp,'mode'|'request'>,item:Instrument,interval:Interval,end:Date,first:boolean) {
  validateInstrument(item.market,item.symbol,item.exchange);
  const domestic=item.market==='KR', minutes=minuteCount[interval], params={FID_COND_MRKT_DIV_CODE:'J',FID_INPUT_ISCD:item.symbol};
  const sym={AUTH:'',EXCD:domestic?'':usVenue(item),SYMB:item.symbol};
  const stamp=exchangeStamp(item.market,end);
  if(minutes) {
    const day=stamp.slice(0,8), hour=stamp.slice(8);
    const response=domestic
      ? http.mode==='paper' ? await http.request(kr+'inquire-time-itemchartprice','FHKST03010200',
        {...params,FID_INPUT_HOUR_1:hour,FID_PW_DATA_INCU_YN:'N',FID_ETC_CLS_CODE:''})
        : await http.request(kr+'inquire-time-dailychartprice','FHKST03010230',
          {...params,FID_INPUT_DATE_1:day,FID_INPUT_HOUR_1:hour,FID_PW_DATA_INCU_YN:'Y',FID_FAKE_TICK_INCU_YN:''})
      : await http.request(us+'inquire-time-itemchartprice','HHDFS76950200',
        {...sym,NMIN:String(minutes),PINC:'1',NEXT:first?'':'1',NREC:'120',FILL:'',KEYB:first?'':stamp});
    if(!domestic)checkUsInstrument(item,response.body.output1,response.body.output2);
    return {unit:domestic?'1m' as const:interval,bars:parseChartRows(response.body.output2,item.market,true)};
  }
  const day=end.toISOString().slice(0,10).replaceAll('-',''), from=dateValue(day);
  const span={ '1d':180,'1w':900,'1mo':3200,'1y':36525 }[interval as '1d'|'1w'|'1mo'|'1y'];
  from.setUTCDate(from.getUTCDate()-span);
  const div=interval==='1d'?'D':interval==='1w'?'W':interval==='1mo'?'M':'Y';
  const response=domestic ? await http.request(kr+'inquire-daily-itemchartprice','FHKST03010100',
    {...params,FID_INPUT_DATE_1:from.toISOString().slice(0,10).replaceAll('-',''), FID_INPUT_DATE_2:day,FID_PERIOD_DIV_CODE:div,FID_ORG_ADJ_PRC:'0'})
    : await http.request(us+'dailyprice','HHDFS76240000',{...sym,BYMD:day,GUBN:interval==='1d'?'0':interval==='1w'?'1':'2',MODP:'1'});
  if(!domestic)checkUsInstrument(item,response.body.output1,response.body.output2);
  return {unit:!domestic && interval==='1y'?'1mo' as const:interval,bars:parseChartRows(response.body.output2,item.market,false)};
}
