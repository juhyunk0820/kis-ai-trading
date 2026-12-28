import { assetAllocation } from './asset-allocation.ts';
import { reviewedPeriod, type PortfolioInput } from './evaluation-portfolio.ts';
import { lastClosedSession, marketClock } from './market-calendar.ts';
import type { Market } from './kis/types.ts';
import type { DayEvidence } from './performance-evidence.ts';
import { cents } from './nav-review.ts';

type Holding={
  market:Market; symbol:string; name?:string; exchange:string; currency?:string;
  quantity:number; marketValue?:number|null; valueKrw?:number|null; averagePrice?:number|null;
};
export type Balance={
  day:string; at:string; nav:number|null; cash_krw:number|null; fx:number|null; holdings:Holding[];
  account_details?:{
    mode?:string; cash?:{KRW?:number|null;USD?:number|null}; exchangeRateUsdKrw?:number|null;
    overseasSecuritiesKrw?:number|null; balanceStartedAt?:string;
  }|null;
};
export type Order={
  market:Market; symbol:string; exchange?:string|null; day:string; side:string; qty:number; filled:number|null;
  amount:number|null; status:string|null; observed:Date|null; created:Date; external:boolean;
  receipt:boolean|null; // Null only for a unique current broker ID with no historic receipt flag.
  history?:'matched'|'conflict';
};
export type IndexClose={symbol:'KOSPI'|'SP500'; day:string; close:number; sessionClose:Date};
type Source={asOf:Date;balances:Balance[];orders:Order[];indices:IndexClose[];reviews:PortfolioInput;evidence?:Map<string,DayEvidence>};
type Descriptor={id:string;symbol:string;market:Market;name:string;exchange:string};
type NavDay=PortfolioInput[number];
const ms=86_400_000;
const kst=(t:Date)=>new Date(+t+9*3600_000).toISOString().slice(0,10);
const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&Number.isSafeInteger(Math.round(n*100));
const positive=(n:unknown):n is number=>valid(n)&&n>0;
const round=(v:number)=>Math.round(v*100)/100;
const key=(item:{market:Market;symbol:string})=>item.market+':'+item.symbol;
const noResult=(reason:string)=>({pnlKrw:null,returnPct:null,reason});

function positionValue(v:Balance,h:Holding) {
  if(!positive(h.quantity)||!Number.isSafeInteger(h.quantity))return null;
  const us=h.market==='US';
  if(h.currency&&h.currency!==(us?'USD':'KRW'))return null;
  if(us&&(!positive(v.fx)||(v.account_details?.exchangeRateUsdKrw!==undefined&&v.account_details.exchangeRateUsdKrw!==v.fx)))return null;
  const reported=h.marketValue;
  const won=reported==null?h.valueKrw:reported*(us?v.fx!:1);
  if(!positive(won)||(reported!=null&&!positive(reported)))return null;
  if(h.valueKrw!=null&&(!positive(h.valueKrw)||round(h.valueKrw)!==round(won)))return null;
  return round(won);
}

type Position={holding:Holding;value:number|null;duplicate:boolean};
function readBalance(v:Balance,review?:NavDay){
  const positions=new Map<string,Position>();
  for(const h of v.holdings){
    const id=key(h),duplicate=positions.has(id);
    positions.set(id,{holding:h,value:duplicate?null:positionValue(v,h),duplicate});
  }
  const allocation=assetAllocation(v);
  const group=allocation.scope==='combined'?allocation.groups[0]:undefined;
  const fxOk=!v.account_details?.cash?.USD||(positive(v.fx)&&
    (v.account_details.exchangeRateUsdKrw===undefined||v.account_details.exchangeRateUsdKrw===v.fx));
  const components=group?.items.filter(i=>i.kind==='cash')??[];
  const cashOk=fxOk&&components.length>0&&components.every(i=>valid(i.amount));
  const cashKrw=cashOk?round(components.reduce((s,i)=>s+i.amount!,0)):null;
  const assetsKrw=cashOk&&valid(group?.total)&&group.items.filter(i=>i.kind==='stock').length===positions.size&&
    [...positions.values()].every(p=>p.value!==null)?round(group.total):null;
  // A review of any other valuation (including a superseded daily close) is not usable.
  const checked=review?.review&&review.valuationAt===v.at?review:undefined;
  const valueKrw=checked?.navKrw??v.nav??assetsKrw;
  const basis=checked?'review':v.nav!==null?'broker':assetsKrw!==null?'assets':null;
  return {v,positions,checked,amounts:{valueKrw,basis,assetsKrw,cashKrw}};
}
type Snapshot=ReturnType<typeof readBalance>;
function accountInterval(before:Snapshot|undefined,now:Snapshot|undefined,partial:boolean){
  const amounts=now?.amounts??{valueKrw:null,basis:null,assetsKrw:null,cashKrw:null};
  const fail=(reason:string)=>({...amounts,externalKrw:null,...noResult(reason)});
  if(!now)return fail('평가 기록 누락');
  if(partial)return fail('진행 중인 평가일 · 명세 확인 전');
  if(!before)return fail('직전 평가일의 자료가 없습니다.');
  if(!now.checked||!before.checked)return fail('연속된 두 날짜의 순자산·비용·입출금 명세 확인이 필요합니다.');
  // A known intraday transfer changes the amount but pre/post-transfer
  // valuations would be required to compute a time-weighted rate.
  if(now.checked.flowAtEnd===false){
    const a=before.checked,b=now.checked,prior=a.review!,r=b.review!;
    if(!positive(a.navKrw)||!positive(b.navKrw)||!Number.isFinite(b.externalKrw)||
      !a.costsIncluded||!b.costsIncluded||
      [a,b].some(x=>x.usdExposure!==false&&(!positive(x.fx)||x.fxSource!=='KIS'))||
      cents(r.outstandingKrw)>cents(prior.outstandingKrw)+cents(r.feesKrw)+cents(r.taxKrw))
      return fail('순자산·입출금·환율 또는 미반영 비용을 확인하세요.');
    return {...amounts,externalKrw:b.externalKrw,pnlKrw:(cents(b.navKrw)-cents(a.navKrw)-cents(b.externalKrw!))/100,
      returnPct:null,rateReason:'장중 입출금 전후의 평가액이 없어 수익률만 보류합니다.',reason:null};
  }
  const period=reviewedPeriod([before.checked,now.checked]);
  if(!period||period.from!==before.v.day||period.to!==now.v.day||period.reason||period.returnPct===null||period.netPnlKrw===null)
    return fail(period?.reason??'확인 구간 불일치');
  return {...amounts,externalKrw:period.externalKrw,returnPct:period.returnPct,pnlKrw:period.netPnlKrw,reason:null};
}

// No settlement FX is inferred. A US session crosses KST midnight. Use the
// actual order/observation bounds and a one-way quantity change, never ord_tmd
// as a fill timestamp. This is an independent daily USD observation only.
function dollarInterval(before:Snapshot,now:Snapshot,prev:Position|undefined,p:Position|undefined,activity:Order[]){
  const a=prev?.holding,b=p?.holding;
  if(!activity.length||now.v.account_details?.mode!=='paper'||[a,b].some(h=>h&&
    (h.currency!=='USD'||!Number.isSafeInteger(h.quantity)||h.quantity<=0||!positive(h.marketValue))))return null;
  const cutoff=Date.parse(now.v.account_details.balanceStartedAt??now.v.at);
  if(!(cutoff<=Date.parse(now.v.at)))return null;
  let qty=a?.quantity??0,buys=0,sales=0;
  for(const o of activity){
    const s=marketClock('US',new Date(o.day+'T12:00Z'));
    if(!s.open||!s.close||!o.observed||!o.exchange||o.market!=='US'||o.history!=='matched'||o.external||
      o.exchange!==(a??b)?.exchange||o.status!=='filled'||o.side!==activity[0].side||o.qty!==o.filled||
      !positive(o.qty)||!Number.isSafeInteger(o.qty)||!positive(o.amount)||!['buy','sell'].includes(o.side)||
      +o.created<=Date.parse(before.v.at)||+o.created<Date.parse(s.open)||+o.created>Date.parse(s.close)||
      +o.created>+o.observed||+o.observed>cutoff)return null;
    if(o.side==='buy'){qty+=o.qty;buys+=o.amount;}
    else{qty-=o.qty;sales+=o.amount;}
  }
  if(qty!==(b?.quantity??0))return null;
  const initial=(a?.marketValue??0)+buys;
  const result=(b?.marketValue??0)+sales-initial;
  return positive(initial)&&Number.isFinite(result)?{pnlUsd:round(result),grossBuysUsd:buys,grossSalesUsd:sales}:null;
}

// Only a whole domestic session contained between the two balance observations
// can be settled by trading_date alone. US fill FX is not in the ledger.
function stockInterval(id:string,before:Snapshot|undefined,now:Snapshot,activity:Order[],reflected:Set<Order>){
  const prev=before?.positions.get(id),p=now.positions.get(id);
  const row={id,quantity:p&&!p.duplicate&&positive(p.holding.quantity)?p.holding.quantity:null,valueKrw:p?.value??null};
  const fail=(reason:string)=>({...row,grossBuysKrw:null,grossSalesKrw:null,...noResult(reason)});
  if(!before)return fail('직전 평가일의 자료가 없습니다.');
  if(before.v.account_details?.mode!==now.v.account_details?.mode)return fail('계좌 환경 확인 필요');
  if(prev?.duplicate||p?.duplicate)return fail('동일 종목 잔고 중복');
  if(prev&&p&&prev.holding.exchange!==p.holding.exchange)return fail('거래소 변경 확인 필요');
  if(activity[0]?.market==='US'){
    const usd=dollarInterval(before,now,prev,p,activity);
    if(usd){
      for(const o of activity)reflected.add(o);
      return {...fail('달러 기준 비용 전 손익만 확인 · 실제 원화 정산 내역 필요'),...usd};
    }
  }
  if(prev?.value===null||p?.value===null)return fail('보유 수량·종목 평가액 또는 환율 미확인');
  const start=prev?.value??0, end=p?.value??0;
  let units=prev?.holding.quantity??0,buys=0,sales=0;
  if(activity.length){
    if(activity.some(o=>o.external))return fail('외부 주문 대사 필요');
    if(activity.some(o=>o.history==='conflict'))return fail('증권사 주문 이력과 최종 체결 내역 대사 필요');
    if(activity.some(o=>o.market==='US'))return fail('미국 주문의 체결 시각·환율 대사 필요');
    const exchanges=[prev?.holding.exchange,p?.holding.exchange,...activity.map(o=>o.exchange)];
    const boards=new Set(exchanges.filter(e=>e&&e!=='KRX'));
    if(boards.size>1||[...boards].some(e=>e!=='KOSPI'&&e!=='KOSDAQ'))return fail('체결 거래소 대사 필요');
    const session=marketClock('KR',new Date(now.v.day+'T12:00:00Z'));
    const legacy=now.v.account_details?.mode==='paper'&&now.v.account_details.balanceStartedAt===undefined;
    const received=Date.parse(now.v.at);
    const cutoff=legacy?received:Date.parse(now.v.account_details?.balanceStartedAt??'');
    if(!session.open||!session.close||Date.parse(before.v.at)>=Date.parse(session.open)||
      !(cutoff>=Date.parse(session.close)&&cutoff<=received)||
      !before.v.account_details?.mode)
      return fail('국내 거래일 전체의 잔고 대사 필요');
    for(const o of activity){
      if(o.history!=='matched'&&o.receipt!==true&&!(legacy&&o.receipt===null))return fail('주문 당시 증권사 접수 기록·주문번호 대사 필요');
      if(o.day!==now.v.day||!o.observed||+o.observed>cutoff||+o.observed<Date.parse(session.open)||
        +o.created>Date.parse(session.close)||+o.created<Date.parse(session.open)||+o.created>+o.observed||
        !positive(o.filled)||!Number.isSafeInteger(o.filled)||!positive(o.amount)||!Number.isSafeInteger(o.amount)||
        !Number.isSafeInteger(o.qty)||o.filled>o.qty||!['buy','sell'].includes(o.side)||
        !(o.status==='filled'&&o.filled===o.qty||o.status==='cancelled'&&o.filled<o.qty))
        return fail('증권사 최종 체결 수량·대금·시각 대사 필요');
      if(o.side==='buy'){units+=o.filled;buys+=o.amount;}
      else{units-=o.filled;sales+=o.amount;}
    }
    if(legacy){
      // Missing request start: independent full-day order evidence AND a
      // one-way quantity change must prove the fills are in the closing balance.
      const proven=units===(p?.holding.quantity??0)&&activity.every(o=>o.side===activity[0].side&&o.status==='filled');
      if(proven)for(const o of activity)reflected.add(o);
      if(!proven||!activity.every(o=>o.history==='matched'))
        return fail(activity.some(o=>o.receipt===null)?'잔고 조회 시작 시각과 당시 접수 기록 미확인':'잔고 조회 시작 시각 미확인');
    }
  }else if(!prev||!p||prev.holding.averagePrice!==p.holding.averagePrice){
    return fail('보유 시작·종료 또는 매입 단가 변동 대사 필요');
  }
  if(units!==(p?.holding.quantity??0)||!positive(start+buys)||!valid(sales))
    return fail('체결 내역과 보유 수량 대사 필요');
  const pnlKrw=round(end-start+sales-buys);
  return {id,quantity:units,valueKrw:end,pnlKrw,returnPct:pnlKrw/(start+buys)*100,
    grossBuysKrw:buys,grossSalesKrw:sales,reason:null};
}

function orderWindows(orders:Order[]){
  const byDay=new Map<string,Array<{o:Order;from:number;to:number}>>();
  for(const o of orders){
    const noon=new Date(o.day+'T12:00:00Z'),s=marketClock(o.market,noon);
    // If the session is unknown block both possible KST dates.
    const from=s.open?Date.parse(s.open):Date.parse(o.day+'T00:00:00+09:00');
    const to=s.close?Date.parse(s.close):from+(o.market==='US'?2:1)*ms;
    // A pending session at a KST boundary can also affect the next observation.
    for(let t=Date.parse(kst(new Date(from)));t<=Date.parse(kst(new Date(to)))+ms;t+=ms){
      const day=new Date(t).toISOString().slice(0,10);
      const list=byDay.get(day)??[];
      list.push({o,from,to});
      byDay.set(day,list);
    }
  }
  return byDay;
}

export function buildPeriods({asOf,balances,indices,orders,reviews,evidence}:Source){
  const catalog=new Map<string,Descriptor>();
  const byDay=new Map(balances.map(v=>[v.day,v]));
  const byReview=new Map(reviews.map(v=>[v.day,v]));
  const byIndex=new Map(indices.map(v=>[v.symbol+v.day,v]));
  const windows=orderWindows(orders),reflected=new Set<Order>(),days=[];
  let prev:Snapshot|undefined;
  const today=kst(asOf);
  // Do not extend stale fixtures or disconnected accounts with invented values.
  const last=balances.at(-1)?.day;
  for(let t=Date.parse(balances[0]?.day);last&&t<=Date.parse(last);t+=ms){
    const day=new Date(t).toISOString().slice(0,10),v=byDay.get(day);
    const now=v?readBalance(v,byReview.get(day)):undefined;
    const partial=day===today;
    const positions=[];
    if(now){
      for(const [id,{holding:h}] of now.positions)
        catalog.set(id,{id,market:h.market,symbol:h.symbol,exchange:h.exchange,name:h.name||h.symbol});
      const ids=new Set([...(prev?.positions.keys()??[]),...now.positions.keys()]);
      const activity=new Map<string,Order[]>();
      const prevStart=Date.parse(prev?.v.account_details?.balanceStartedAt??'');
      const since=prev&&prevStart<=Date.parse(prev.v.at)?prevStart:Date.parse((prev?.v.day??day)+'T00:00:00+09:00');
      for(const {o,from,to} of windows.get(day)??[]){
        if(from>Date.parse(now.v.at)||to<since||reflected.has(o))continue;
        // The US session still runs at KST midnight. A matched local order
        // created later cannot have affected this earlier balance.
        if(o.market==='US'&&!o.external&&o.history==='matched'&&+o.created>Date.parse(now.v.at))continue;
        const id=key(o),list=activity.get(id)??[];
        list.push(o);
        activity.set(id,list);
        // A round trip can leave both snapshots flat. Do not drop its fills.
        if(positive(o.filled)){
          ids.add(id);
          if(!catalog.has(id))catalog.set(id,{id,market:o.market,symbol:o.symbol,exchange:o.exchange??'',name:o.symbol});
        }
      }
      for(const id of ids){
        positions.push(stockInterval(id,prev,now,activity.get(id)??[],reflected));
      }
    }
    function index(symbol:IndexClose['symbol']){
      if(!v)return null;
      const session=lastClosedSession(symbol==='KOSPI'?'KR':'US',new Date(v.at));
      if(!session)return null;
      const bar=byIndex.get(symbol+session.date);
      return bar&&+bar.sessionClose===Date.parse(session.close)&&positive(bar.close)?bar.close:null;
    }
    days.push({day,at:v?.at??null,partial,account:accountInterval(prev,now,partial),positions,
      ...(evidence?{evidence:evidence.get(day)??{},valuationFx:v?.fx??null}:{}),
      indices:{KOSPI:index('KOSPI'),SP500:index('SP500')}});
    prev=now;
  }
  return {asOf:asOf.toISOString(),symbols:[...catalog.values()],days};
}
