import {assetAllocation} from './asset-allocation.ts';
import {marketClock} from './market-calendar.ts';
import type {Reader} from './ontology.ts';
import type {Target} from './graph-target.ts';
import type {Fact} from './graph-facts.ts';

const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x);
const zone=(t:Target)=>t.market==='KR'?'Asia/Seoul':'America/New_York';
const cap=12;
function unavailable(t:Target,subject:string,value:string):Fact {
  return {subject,field:'availability',value,unit:'',path:[t.market+':'+t.day,subject],root:subject,
    knownAt:t.at.toISOString(),label:'조회 제한',group:'limit'};
}

type Balance=NonNullable<Parameters<typeof assetAllocation>[0]>&{
  id:string;at:Date;nav:number|null;fx:number|null;
  account_details: {cash?:{KRW?:number|null;USD?:number|null};exchangeRateUsdKrw?:number|null;totalNavKrw?:number|null}|null
};
async function portfolio(c:Reader,t:Target):Promise<Fact[]>{
  const v=(await c.query<Balance>(`SELECT id::text,as_of AS at,nav::float8,cash_krw::float8,fx::float8,account_details,holdings
    FROM valuations WHERE as_of<=$1 AND as_of<(($2::date+1)::timestamp AT TIME ZONE $3)
    ORDER BY as_of DESC LIMIT 1`,[t.at,t.day,zone(t)])).rows[0];
  if(!v)return [unavailable(t,'portfolio','해당 시각의 계좌 평가 기록 미확인')];
  const root='valuation:'+v.id, knownAt=v.at.toISOString(), rows:Fact[]=[];
  const add=(field:string,label:string,value:number|string|null|undefined,unit:string,locator:string,subject='portfolio')=>{
    const ok=finite(value)||typeof value==='string';
    rows.push({subject,field,label,value:ok?value:'미확인',unit:ok?unit:'',path:[subject,root,locator],
      root,knownAt,locator,group:ok?'outcome':'limit'});
  };
  const d=v.account_details;
  const fx=finite(v.fx)&&v.fx>0&&(d?.exchangeRateUsdKrw===undefined||d.exchangeRateUsdKrw===v.fx)?v.fx:null;
  const nav=d?.totalNavKrw===undefined||d.totalNavKrw===v.nav?v.nav:null;
  add('nav','증권사 순자산',nav,'KRW','nav');
  if(d?.cash){
    add('cashKrw','원화 예수금',d.cash.KRW,'KRW','account_details.cash.KRW');
    add('cashUsd','달러 예수금',d.cash.USD,'USD','account_details.cash.USD');
  }else add('cashEquivalent','예수금 원화 환산 합계',finite(v.cash_krw)?v.cash_krw:null,'KRW','cash_krw');
  add('fx','달러당 환율',fx,'KRW/USD','fx');
  const a=assetAllocation({...v,fx});
  // A stored KRW equivalent does not prove a missing conversion rate.
  const missingFx=!fx&&(v.holdings.some(h=>h.market==='US'&&h.quantity!==0)||!!d?.cash?.USD);
  const combined=!missingFx&&a.scope==='combined'&&a.groups[0]?.total!=null;
  if(combined){
    const g=a.groups[0];
    add('assets','예수금과 보유 주식 합계',g.total,'KRW','holdings + cash @ fx');
    const stocks=g.items.filter(x=>x.kind==='stock');
    if(g.total!==null&&g.total>0){
      for(const m of ['KR','US'] as const){
        const amount=stocks.filter(x=>x.market===m).reduce((sum,x)=>sum+x.amount!,0);
        add(m+'Weight',(m==='KR'?'국내':'미국')+' 주식 비중',Number((100*amount/g.total).toFixed(2)),'%','holdings.'+m+' / assets');
      }
      const positions=t.symbols.length?stocks.filter(x=>x.market===t.market&&t.symbols.includes(x.symbol!)):
        stocks.sort((x,y)=>y.amount!-x.amount!);
      for(const p of positions.slice(0,cap-rows.length)){
        add('weight',p.id+' 보유 비중',Number(p.weightPct!.toFixed(2)),'%','holdings.'+p.id+' / assets',p.id);
      }
    }else rows.push(unavailable(t,root,'평가액이 0원이어서 비중 산정 불가'));
  }else{
    for(const g of a.groups)if(a.scope==='byCurrency'){
      add(g.currency+'Assets',g.currency+' 자산 합계',g.total,g.currency,'holdings + cash ('+g.currency+')');
    }
    rows.push(unavailable(t,root,missingFx?'환율 미확인 · 통합 비중 보류':'평가 자료 불완전 · 통합 비중 보류'));
  }
  return rows;
}

async function brief(c:Reader,t:Target):Promise<Fact[]>{
  const preopen=t.purpose==='market_brief'||/장전/.test(t.question);
  const session=marketClock(t.market,new Date(t.day+'T12:00:00Z'));
  if(preopen&&!session.open)return [unavailable(t,'index','거래일의 장전 기준 시각 미확인')];
  const at=preopen?new Date(Math.min(+t.at,Date.parse(session.open!)-1)):t.at;
  const symbols=t.market==='KR'?['KOSPI','KOSDAQ']:['NASDAQ','DOW','SP500'];
  const {rows}=await c.query<{symbol:string;day:string;price:number;at:Date;revision:number}>(`
    SELECT DISTINCT ON(symbol) symbol,day::text,close::float8 AS price,observed_at AS at,revision
    FROM price_revisions WHERE kind='index' AND market=$1 AND symbol=ANY($2::text[]) AND day<=$3
      AND observed_at<=$4 AND session_close<=$4
    ORDER BY symbol,day DESC,revision DESC`,[t.market,symbols,t.day,at]);
  return symbols.map(s=>{
    const subject='index:'+s, p=rows.find(x=>x.symbol===s);
    if(!p||!finite(p.price)||p.price<=0)return unavailable(t,subject,s+' 확정 종가 미확인');
    const root=subject+':'+p.day;
    return {subject,field:'close',label:s+' '+p.day+' 종가',value:p.price,unit:'point',
      path:[t.market+':'+t.day,root,'revision:'+p.revision],root,revision:p.revision,
      knownAt:p.at.toISOString(),locator:'price_revisions.close',group:'then'};
  });
}

async function trades(c:Reader,t:Target):Promise<Fact[]>{
  if(t.anchor&&!t.anchor.order)return [unavailable(t,'orders','이 판단에 연결된 앱 주문 미확인')];
  const {rows}=await c.query<{id:string;symbol:string;side:string;quantity:number;at:Date|null;sequence:string;filled:number|null}>(`
    SELECT o.id,o.symbol,o.side,o.quantity,h.observed_at AS at,h.sequence::text,h.filled::float8
    FROM orders o LEFT JOIN LATERAL (
      SELECT observed_at,sequence,filled FROM report_order_states
      WHERE origin='app' AND order_id=o.id AND observed_at BETWEEN o.created_at AND $3
      ORDER BY observed_at DESC,sequence DESC LIMIT 1
    ) h ON true WHERE o.market=$1 AND o.trading_date=$2 AND o.created_at<=$3
      AND (cardinality($4::text[])=0 OR o.symbol=ANY($4::text[])) AND ($5::text IS NULL OR o.id=$5)
    ORDER BY o.created_at DESC,o.id LIMIT 13`,[t.market,t.day,t.at,t.symbols,t.anchor?.order??null]);
  if(!rows.length)return [unavailable(t,'orders','해당 거래일 앱 주문 기록 미확인')];
  const result:Fact[]=rows.slice(0,rows.length>cap?cap-1:cap).map(o=>{
    const subject='order:'+o.id, label=o.symbol+' '+(o.side==='buy'?'매수':'매도')+' 앱 주문 '+o.quantity+'주 중 누적 체결';
    if(!o.at||!['buy','sell'].includes(o.side)||!finite(o.filled)||!Number.isSafeInteger(o.filled)||o.filled<0||o.filled>o.quantity)
      return unavailable(t,subject,o.symbol+' 앱 주문의 누적 체결 미확인');
    return {subject,field:'filled',label,value:o.filled,unit:'주',path:[t.market+':'+t.day,subject,'observation:'+o.sequence],
      root:subject,knownAt:o.at.toISOString(),locator:'report_order_states.filled',group:'outcome'};
  });
  if(rows.length>cap)result.push(unavailable(t,'orders','최근 앱 주문 '+(cap-1)+'건만 표시 · 종목을 지정하세요.'));
  return result;
}

export async function graphPortfolio(c:Reader,t:Target):Promise<Fact[]>{
  if(t.purpose==='market_brief'||(t.purpose==='graph_read'&&/지수/.test(t.question)))return brief(c,t);
  if(t.purpose==='trade_review')return trades(c,t);
  return portfolio(c,t);
}
