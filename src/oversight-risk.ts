import {assetAllocation} from './asset-allocation.ts';
import {readMandate,liveMandateGaps,orderClass} from './mandate.ts';
import {marketClock} from './market-calendar.ts';
import {marketTape} from './market-tape.ts';
import {bindScope,ontologyEnabled,type Reader} from './ontology.ts';
import {delivery} from './ontology-proof.ts';
import {goodCapture} from './ontology-plan.ts';
import {checkBasket} from './us-power.ts';
import type {EvaluationCapture} from './strategy.ts';

type State='ok'|'pending'|'warning';
type Metric={label:string;value:string;note:string;state:State};
type Review={metrics:Metric[];unresolved:{id:string;market:Market;day:string;symbol:string;status:string;note:string}[]};
type Market='KR'|'US';
type Balance=NonNullable<Parameters<typeof assetAllocation>[0]>&{as_of:Date;nav:number|null;fx:number|null};
type Order={
  id:string;market:Market;symbol:string;side:string;day:string;origin:string|null;directed:boolean;
  quantity:number;created:Date;status:string|null;observed:Date|null;filled:number|null;price:number|null;logged:Date|null
};
const number=(n:number)=>n.toLocaleString('ko-KR',{maximumFractionDigits:2});
const at=(d:Date)=>new Date(+d+9*3600000).toISOString().slice(0,16).replace('T',' ')+' KST';
const labels:Record<string,string>={sending:'전송 중',uncertain:'접수 미확정',open:'접수',partial:'부분 체결',unknown:'상태 미확인'};

// Use only the app's own observation stream. A missing status or old receipt is not a cancellation.
// Each correction replaces a cumulative quantity. Never use present-day order fields to backfill one.
async function ledger(c:Reader,now:Date){
  if(!ontologyEnabled()||!Number.isFinite(+now)||+now>Date.now())throw Error('점검 범위 또는 시각 미확인');
  await bindScope(c);
  return (await c.query<Order>(`SELECT o.id,o.market,o.symbol,o.side,o.trading_date::text AS day,o.quantity,
      o.created_at AS created, candidate.origin,coalesce(o.owner_approved_at<=$1,false) AS directed,
      s.status,s.observed_at AS observed,s.filled::float8,s.limit_price::float8 AS price,j.logged
    FROM orders o LEFT JOIN candidates candidate ON candidate.id=o.candidate_id
    LEFT JOIN LATERAL (SELECT status,observed_at,filled,limit_price FROM report_order_states
      WHERE origin='app' AND order_id=o.id AND observed_at BETWEEN o.created_at AND $1
      ORDER BY observed_at DESC,sequence DESC LIMIT 1) s ON true
    LEFT JOIN (SELECT order_id,max(occurred_at) AS logged FROM journal
      WHERE order_id IS NOT NULL AND occurred_at<=$1 GROUP BY order_id) j ON j.order_id=o.id AND j.logged>=o.created_at
    WHERE o.market IN ('KR','US') AND o.created_at<=$1 ORDER BY o.created_at,o.id`,[now])).rows;
}
function state(o:Order){
  const n=o.filled;
  if(n===null||!Number.isSafeInteger(n)||n<0||n>o.quantity)return 'unknown';
  if(o.status==='filled')return n===o.quantity?null:'unknown';
  if(o.status==='cancelled'||(n===0&&(o.status==='not_sent'||o.status==='rejected')))return null;
  if(o.status==='open'&&n===0||o.status==='partial'&&n>0&&n<o.quantity)return o.status;
  return o.status==='uncertain'||o.status==='sending'?o.status:'unknown';
}

const afterClose=(market:Market,day:string,now:Date)=>{
  const close=marketClock(market,new Date(day+'T12:00Z')).close;
  return day<marketClock(market,now).date||!!close&&+now>=Date.parse(close);
};
function unresolvedFrom(orders:Order[],now:Date){
  const unresolved:Review['unresolved']=[];
  for(const o of orders){
    const status=state(o);
    if(!status)continue;
    const amount=status==='open'||status==='partial'?'누적 '+o.filled+'/'+o.quantity+'주':'체결 상태 재확인';
    unresolved.push({id:o.id,market:o.market,day:o.day,symbol:o.symbol,status,
      note:labels[status]+' · '+amount+' · '+(afterClose(o.market,o.day,now)?'장 종료 후 대사 필요 · ':'')+
        '관측 '+(o.observed?at(o.observed):'없음')+' · 일지 '+(o.logged?at(o.logged):'없음')});
  }
  return unresolved;
}
export async function unresolvedOrders(c:Reader,now:Date){
  return unresolvedFrom(await ledger(c,now),now);
}

async function concentration(c:Reader,v:Balance|undefined,stale:boolean,metrics:Metric[]){
  const a=assetAllocation(v);
  const complete=a.scope==='combined'&&a.groups[0]?.total!=null&&
    !(v?.holdings.some(h=>h.market==='US'&&h.quantity!==0)&&!(v.fx&&v.fx>0));
  const stocks=complete?a.groups[0].items.filter(x=>x.kind==='stock'):[];
  type Meta={id:string;issuer:string|null;scheme:string|null;sector:string|null};
  const codes=stocks.length?(await c.query<Meta>(`SELECT market||':'||symbol AS id,issuer_id::text AS issuer,
      sector_scheme AS scheme,sector_code AS sector FROM ontology_codes
      WHERE (market||':'||symbol)=ANY($1) AND known_from<=$2 AND (known_to IS NULL OR known_to>$2)
        AND valid_from<=$2 AND (valid_to IS NULL OR valid_to>$2)`,[stocks.map(x=>x.id),v!.as_of])).rows:[];
  const byId=new Map(codes.map(row=>[row.id,row]));
  for(const kind of ['issuer','sector'] as const){
    const groups=new Map<string,{weight:number;symbols:string[]}>();
    let missing=0;
    for(const stock of stocks){
      const m=byId.get(stock.id);
      const key=kind==='issuer'?m?.issuer:m?.scheme&&m.sector?m.scheme+':'+m.sector:null;
      if(!key||stock.weightPct===null){missing++;continue;}
      const group=groups.get(key)??{weight:0,symbols:[]};
      group.weight+=stock.weightPct;group.symbols.push(stock.id);groups.set(key,group);
    }
    const top=[...groups.values()].sort((a,b)=>b.weight-a.weight)[0];
    const noStock=complete&&!stocks.length;
    metrics.push({label:kind==='issuer'?'동일 발행사 최대 비중':'동일 산업 최대 비중',
      value:top?number(top.weight)+'%':noStock?'보유 없음':'미확인',
      note:complete?'예수금 포함 · '+(top?top.symbols.slice(0,4).join(', ')+' 등 '+top.symbols.length+'종목 · ':'')+
        '분류 누락 '+missing+'/'+stocks.length+'종목'+(stale?' · 과거 평가':''):'계좌 평가 또는 환율 미확인',
      state:complete&&!missing&&!stale?'ok':'pending'});
  }
  return stocks;
}

async function sharedPower(c:Reader,now:Date):Promise<Metric>{
  const label='미국 장전 공동 구매 예산';
  const row=(await c.query<{event:EvaluationCapture;marker:string}>(`SELECT e.event,e.marker FROM evaluation_runs e
    JOIN worker_state w ON w.key=e.marker WHERE e.market='US' AND e.recorded_at<=$1 AND w.updated_at<=$1
    ORDER BY e.trading_date DESC LIMIT 1`,[now])).rows[0];
  const pending=(note:string):Metric=>({label,value:'미확인',state:'pending',note});
  if(!row||!goodCapture(row.event,row.marker))return pending('장전 계좌 원본 대기');
  const e=row.event,b=e.basket,atMs=Date.parse(e.call.requestedAt);
  if(!b?.checkedAt||!Number.isFinite(b.budgetUsd)||b.budgetUsd===null||b.budgetUsd<0||!(Date.parse(e.decidedAt)<=+now)
    ||(await delivery(c,e)).status!=='verified')return pending('당시 구매력 또는 전달 근거 미확인');
  const fresh=(t:string|null)=>t&&atMs-Date.parse(t)>=0&&atMs-Date.parse(t)<600000;
  const requests=e.inputs.filter(i=>i.kind==='buy'&&i.gate!=='stopped');
  const prevented=requests.filter(i=>i.blocked==='budget').length;
  const buys=requests.filter(i=>!i.blocked);
  if(!fresh(b.checkedAt)||buys.some(i=>!fresh(i.buyingPowerCheckedAt)||!Number.isSafeInteger(i.effectiveQuantity)||
    !(i.effectiveQuantity!>0)||!(i.price!>0)||i.buyable===null))return pending('당시 수량·가격 또는 구매력 유효 시각 미확인');
  const rows=buys.map(i=>({pick:{ref:i.ref,side:'buy',quantity:i.effectiveQuantity!},price:i.price!}));
  const review=checkBasket(rows,new Map(buys.map(i=>[i.ref,i.buyable])),b.budgetUsd);
  const used=rows.reduce((n,r)=>n+Math.round(r.price*10000)*r.pick.quantity,0)/10000;
  const partial=requests.some(i=>i.blocked==='unknown')||e.day!==marketClock('US',now).date;
  return {label,value:number(used)+' / '+number(b.budgetUsd)+' USD',state:review.blocked?'warning':partial?'pending':'ok',
    note:e.day+' 당시 허용 매수액 · 원화 자동환전 한도 별도 합산 없음 · '+
      (review.blocked?'공동 예산·수량 초과 '+review.blocked+'건':'허용분 초과 없음')+
      (prevented?' · 예산 초과 사전 차단 '+prevented+'건':'')+
      (partial?' · 당일 전체 구매력 미확인':'')+' · 현재 주문 가능액과 구분'};
}

// Mirror checkMandate's existing exposure, before any hypothetical new purchase.
// Directed purchases count too. A newer buy can be fully filled but still absent from the valuation.
function projectedWeight(v:Balance|undefined,orders:Order[],complete:boolean,max:number|null):Metric{
  const label='미체결 반영 종목 비중';
  const note='평가 이후 매수 전액 + 이전 매수 잔량 · 직접 주문 포함 · '+(max===null?'한도 미설정':'한도 '+max+'%');
  if(!complete||!v?.nav||v.nav<=0)return {label,note:note+' · 평가 확인 필요',state:'pending',value:'미확인'};
  const amounts=new Map<string,number>();
  const add=(key:string,amount:number)=>amounts.set(key,(amounts.get(key)??0)+amount);
  let missing=false;
  for(const h of v.holdings){
    if(!h.quantity)continue;
    if(typeof h.valueKrw!=='number'||!Number.isFinite(h.valueKrw)||h.valueKrw<0){missing=true;continue;}
    add(h.market+':'+h.symbol,h.valueKrw);
  }
  for(const o of orders){
    if(o.side!=='buy')continue;
    if(!o.status||o.filled===null||!Number.isSafeInteger(o.filled)||o.filled<0||o.filled>o.quantity||
      (state(o)==='unknown'&&o.status!=='unknown')){missing=true;continue;}
    if(o.status==='not_sent'||o.status==='rejected')continue;
    const shares=+o.created>+v.as_of?o.quantity:state(o)?o.quantity-o.filled:0;
    if(!shares)continue;
    const fx=o.market==='US'?v.fx:1;
    if(!fx||fx<=0||!o.price||o.price<=0){missing=true;continue;}
    add(o.market+':'+o.symbol,shares*o.price*fx);
  }
  const [key,amount]=[...amounts].sort((a,b)=>b[1]-a[1])[0]??['',0];
  const weight=amount/v.nav*100;
  const over=max!==null&&weight>max;
  return {label,value:missing&&!over?'미확인':(missing?'최소 ':'')+number(weight)+'%',
    state:over?'warning':missing||max===null?'pending':'ok',
    note:(key?key+' · ':'')+note+(missing?' · 주문·평가·환율 확인 필요':'')};
}

// Caller holds the account-bound, REPEATABLE READ READ ONLY snapshot shared by this review.
// This module never requests new prices or sends a broker instruction.
export async function riskReview(c:Reader,now:Date):Promise<Review>{
  const orders=await ledger(c,now),unresolved=unresolvedFrom(orders,now);
  const metrics:Metric[]=[];
  const sessions={KR:marketClock('KR',now),US:marketClock('US',now)};
  const v=(await c.query<Balance>(`SELECT as_of,nav::float8,cash_krw::float8,fx::float8,account_details,holdings
    FROM valuations WHERE as_of<=$1 ORDER BY as_of DESC LIMIT 1`,[now])).rows[0];
  const stale=!v||+now-+v.as_of>=3*86400000;
  metrics.push({label:'계좌 평가 시각',value:v?at(v.as_of):'미확인',note:'위임 한도 평가 기준 · 3일 이내',
    state:!v?'pending':stale?'warning':'ok'});
  const stocks=await concentration(c,v,stale,metrics);
  const held=v?.holdings.filter(x=>x.quantity!==0)??[];
  const tape=await marketTape(c,held,now);
  const open=tape.items.filter(i=>sessions[i.market].phase==='open'&&(i.held||i.kind==='index'));
  const delayed=open.filter(i=>!i.live);
  const uncovered=held.filter(x=>sessions[x.market].phase==='open'&&!open.some(y=>y.market===x.market&&x.symbol===y.symbol));
  const unknown=Object.values(sessions).some(s=>s.phase==='unknown');
  metrics.push({label:'장중 시세 지연·미확인',value:open.length+uncovered.length?
    (delayed.length+uncovered.length)+' / '+(open.length+uncovered.length)+'개':unknown?'일정 미확인':'장외',
    note:'보유 종목·주요 지수 · 수신과 원본 5분 기준'+(delayed.length?' · '+delayed.slice(0,3).map(i=>i.symbol+' '+i.statusLabel).join(', '):''),
    state:delayed.length+uncovered.length?'warning':unknown||!open.length||!v?'pending':'ok'});
  const previous=unresolved.filter(o=>afterClose(o.market,o.day,now)).length;
  const waiting=unresolved.filter(o=>['open','partial'].includes(o.status)).length;
  metrics.push({label:'주문 대사',value:unresolved.length+'건',note:'체결 대기 '+waiting+'건 · 상태 미확정 '+
    (unresolved.length-waiting)+'건 · 마감 후 미해결 '+previous+'건',
    state:previous||unresolved.length>waiting?'warning':waiting?'pending':'ok'});
  const mandate=await readMandate(c);
  if(Date.parse(mandate.updatedAt)>+now){
    metrics.push({label:'위임 한도',value:'과거 한도 미확인',note:'뒤에 바뀐 설정은 소급 적용하지 않음',state:'pending'});
  }else{
    const gaps=liveMandateGaps(mandate);
    metrics.push({label:'위임 한도',value:'v'+mandate.version,note:gaps.length?'미설정 · '+gaps.join(', '):'시장별 금액 및 손실 한도 설정',
      state:gaps.length?'pending':'ok'});
    for(const market of mandate.markets){
      const buys=orders.filter(o=>o.market===market&&o.day===sessions[market].date&&o.side==='buy'&&
        orderClass(o.origin,o.directed)==='autonomous'&&!['rejected','not_sent'].includes(o.status??''));
      const cap=mandate.dailyBuyMax[market],single=mandate.orderMax[market];
      const amounts=buys.map(o=>o.quantity*(o.price??NaN)),used=amounts.reduce((a,b)=>a+b,0);
      const over=cap!==null&&used>cap||single!==null&&amounts.some(x=>x>single);
      const unit=market==='KR'?'원':' USD';
      metrics.push({label:(market==='KR'?'국내':'미국')+' 자율 매수 한도',value:Number.isFinite(used)?number(used)+unit:'미확인',
        note:sessions[market].date+' 주문액 · 1건 '+(single===null?'미설정':number(single)+unit)+' · 하루 '+(cap===null?'미설정':number(cap)+unit),
        state:over?'warning':cap===null||single===null||!Number.isFinite(used)?'pending':'ok'});
    }
    const max=mandate.maxWeightPct;
    const weight=v?.nav&&v.nav>0?Math.max(0,...stocks.map(s=>100*s.amount!/v.nav!)):null;
    const valid=!stale&&weight!==null&&stocks.length===held.length;
    metrics.push({label:'종목별 평가 비중',value:valid?number(weight!)+'%':'미확인',
      note:'순자산 대비 보유액 · '+(max===null?'한도 미설정':'한도 '+max+'%'),
      state:!valid||max===null?'pending':weight!>max?'warning':'ok'});
    metrics.push(projectedWeight(v,orders,valid&&!(
      Number(v?.account_details?.overseasSecuritiesKrw)>0&&!held.some(h=>h.market==='US')),max));
    const base=(await c.query(`SELECT nav::float8 FROM valuations WHERE nav>0 AND
      as_of<date_trunc('day',$1::timestamptz AT TIME ZONE 'Asia/Seoul') AT TIME ZONE 'Asia/Seoul'
      ORDER BY as_of DESC LIMIT 1`,[now])).rows[0];
    const change=!stale&&base&&v?.nav!==null&&marketClock('KR',v.as_of).date===sessions.KR.date?(v.nav/base.nav-1)*100:null;
    const loss=mandate.dailyLossPct;
    metrics.push({label:'하루 손실 한도',value:change===null?'미확인':number(change)+'%',
      note:'전일 최종 순자산 대비 단순 변화 · 입출금 미조정 · '+(loss===null?'한도 미설정':'한도 -'+loss+'%'),
      state:change===null||loss===null?'pending':change<=-loss?'warning':'ok'});
  }
  metrics.push(await sharedPower(c,now));
  return {metrics,unresolved};
}
