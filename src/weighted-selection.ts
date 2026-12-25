import type {PoolClient} from 'pg';
import type {Market} from './kis/types.ts';
import {healthScore, type Statements} from './financials.ts';
import {companyMentions, newsEditions, pickCompanyNews} from './company-news.ts';
import {factorKeys, type FactorMap, type Scoring} from './strategy-settings.ts';

type Values=FactorMap<number|null>;
export type Score={score:number;factors:Values};
type Company={symbol:string;name:string;held:number|null};
type Series={closes:number[];volumes:(number|null)[]};
type MetricRow=Company&{metrics:Values};

// Among observed values use the midpoint of each tied percentile group. Missing
// values contribute exactly 50 at the original weight, never a zero or a bonus.
export function scoreRows<T extends MetricRow>(rows:T[],config:Scoring,preferHeld:boolean){
  const coverage={} as FactorMap<number>;
  const factors=rows.map(()=>({} as Values));
  for(const k of factorKeys){
    const sorted:number[]=[];
    rows.forEach((r,i)=>{
      if(Number.isFinite(r.metrics[k]))sorted.push(i);
      else factors[i][k]=null;
    });
    coverage[k]=sorted.length;
    const value=(i:number)=>rows[i].metrics[k]!;
    if(k==='financial'){
      for(const i of sorted)factors[i][k]=value(i);
      continue;
    }
    sorted.sort((a,b)=>value(a)-value(b));
    for(let i=0;i<sorted.length;){
      let end=i+1;
      while(end<sorted.length&&value(sorted[end])===value(sorted[i]))end++;
      const pct=sorted.length===1?50:50*(i+end-1)/(sorted.length-1);
      const score=Number((k==='stability'?100-pct:pct).toFixed(2));
      for(let j=i;j<end;j++)factors[sorted[j]][k]=score;
      i=end;
    }
  }
  const total=factorKeys.reduce((sum,k)=>sum+config.weights[k],0);
  const ranked=rows.map((row,i)=>{
    const weighted=factorKeys.reduce((sum,k)=>sum+config.weights[k]*(factors[i][k]??50),0);
    return {...row,selection:{score:Number((weighted/total).toFixed(2)),factors:factors[i]}};
  }).sort((a,b)=>{
    const held=(x:Company)=>Number(preferHeld&&(x.held??0)>0);
    return held(b)-held(a)||b.selection.score-a.selection.score||a.symbol.localeCompare(b.symbol,'en');
  });
  return {ranked,selection:{...config,eligible:rows.length,coverage}};
}

export function priceMetrics({closes,volumes}:Series,n:number){
  // Newest first. N daily returns require N+1 positive closes.
  const valid=closes.length>=n&&closes.slice(0,n).every(x=>Number.isFinite(x)&&x>0);
  const liquidity=valid&&volumes.length>=n&&volumes.slice(0,n).every(v=>v!=null&&v>=0)
    ? closes.slice(0,n).reduce((sum,p,i)=>sum+p*volumes[i]!,0)/n:null;
  if(!valid||!(closes[n]>0))return {liquidity,trend:null,stability:null};
  const returns=closes.slice(0,n).map((p,i)=>p/closes[i+1]-1);
  const mean=returns.reduce((a,b)=>a+b,0)/n;
  return {liquidity,trend:closes[0]/closes[n]-1,
    stability:Math.sqrt(returns.reduce((a,b)=>a+(b-mean)**2,0)/n)};
}

export async function weightedSelection<T extends Company&Series>(
  client:PoolClient,market:Market,asOf:Date,companies:T[],config:Scoring,preferHeld:boolean,limit:number,
){
  const {rows}=await client.query<{symbol:string;cap:number|null;data:Statements|null}>(`
    SELECT i.symbol,m.market_cap_krw::float8 AS cap,f.data
    FROM instruments i LEFT JOIN instrument_meta m ON m.market=i.market AND m.symbol=i.symbol AND m.updated_at<=$2
    LEFT JOIN financial_snapshots f ON f.market=i.market AND f.symbol=i.symbol AND f.fetched_at<=$2
    WHERE i.market=$1 AND i.active`,[market,asOf]);
  const metadata=new Map(rows.map(r=>[r.symbol,r]));
  const articles=await newsEditions(client,asOf,config.newsDays);
  const mentions=companyMentions(articles,companies);
  const metrics=companies.map(c=>{
    const meta=metadata.get(c.symbol);
    const report=meta?.data;
    const annual=report?.market===market&&report.years?.[0]&&report.unit===(market==='US'?'USD':'KRW')?report:null;
    const size=market==='KR'?meta?.cap:annual?.years[0].assets;
    const financial=annual?healthScore(annual).score:null;
    const {closes,volumes,...rest}=c;
    return {...rest,metrics:{...priceMetrics({closes,volumes},config.lookback),
      size:size!=null&&size>0?size:null,financial,news:articles.length?mentions.get(c.symbol)??0:null}};
  });
  const {ranked,selection}=scoreRows(metrics,config,preferHeld);
  const selected=ranked.slice(0,limit);
  return {selected,selection,articles:pickCompanyNews(articles,selected,true)};
}
