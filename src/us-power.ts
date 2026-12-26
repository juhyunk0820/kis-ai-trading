import type { KisClient, UsBuyingPower } from './kis/client.ts';
import { setState } from './market-data.ts';

export type PowerGateway = Pick<KisClient,'usBuyingPower'>;
type Stock = { symbol:string; exchange:string; price:number };
type Item = Stock & Omit<UsBuyingPower,'checkedAt'> & { checkedAt:string|null };
type Cash = {cashKrw:number|null;cashUsd:number|null;exchangeRate:number|null};
export type PowerScan = Cash & {
  day:string; total:number; checked:number; verified:number; buyable:number;
  checkedAt:string|null; budgetUsd:number|null; items:Item[];
  status:'checking'|'ready'|'partial'|'unavailable'; reason:string;
};
export const powerStateKey='us-power';
const validMs=10*60_000;
const fresh=(date:string|null,now=Date.now())=>{
  const age=date ? now-Date.parse(date) : NaN;
  return age>=0 && age<validMs;
};
const unknown=(row:Stock):Item=>({
  symbol:row.symbol,exchange:row.exchange,price:row.price,checkedAt:null,quantity:null,
  afterExchangeQuantity:null,overseasQuantity:null,amountUsd:null,exchangeRate:null,
});

// Per-stock maxima all draw on the same account. A single confirmed notional
// can bound the basket when KIS omits the USD amount. Never add KRW a second time.
export function basketBudget(items:Item[]) {
  const positive=items.filter(x=>x.quantity!==null && x.quantity>0);
  if(!positive.length)return items.some(x=>x.quantity===0)?0:null;
  const amounts=positive.flatMap(x=>x.amountUsd!==null && x.amountUsd>=0?[x.amountUsd]:[]);
  const notional=Math.max(...positive.map(x=>Math.round(x.price*10000)*x.quantity!));
  const units=amounts.length?Math.floor(Math.min(...amounts)*10000+1e-7):notional;
  return Number.isSafeInteger(units)&&units>=0 ? units/10000 : null;
}

function summarize(day:string, cash:Cash, items:Item[], total:number, checking:boolean):PowerScan {
  const verified=items.filter(x=>x.quantity!==null).length;
  const buyable=items.filter(x=>(x.quantity??0)>0).length;
  const status=checking?'checking':!verified?'unavailable':verified<total?'partial':'ready';
  return {...cash,day,total,checked:items.length,verified,buyable,items,
    checkedAt:items.at(-1)?.checkedAt??new Date().toISOString(),
    exchangeRate:items.find(x=>x.exchangeRate!==null)?.exchangeRate??cash.exchangeRate,
    budgetUsd:checking?null:basketBudget(items), status,
    reason:checking?'종가 기준으로 KIS 매수 가능 수량을 순서대로 조회합니다.':
      !total?'조회할 미국 후보가 없습니다.':!verified?'KIS 구매력 미확인 · 신규 매수 보류':
      !buyable?'확인한 후보 중 매수 가능한 종목이 없습니다.':
      verified<total?'미확인 종목은 매수를 보류합니다.':'주문 직전에 지정가로 다시 확인합니다.'};
}

export async function scanPower(gateway:PowerGateway, day:string, rows:Stock[], cash:Cash,
  active=()=>true, changed:(scan:PowerScan)=>void|Promise<void>=()=>{}) {
  const items:Item[]=[];
  const publish=async(checking:boolean)=>{
    if(!active())throw Error('구매력 조회 중단');
    const value=summarize(day,cash,items,rows.length,checking);
    await setState(powerStateKey,value);
    await changed(value);
    return value;
  };
  const started=Date.now();
  await publish(true);
  for(const row of rows){
    if(!active())throw Error('구매력 조회 중단');
    if(Date.now()-started>validMs-60_000)break;
    const item=unknown(row);
    try{
      const q=await gateway.usBuyingPower({market:'US',symbol:row.symbol,exchange:row.exchange,
        side:'buy',quantity:1,price:row.price});
      if(fresh(q.checkedAt))Object.assign(item,q);
    } catch { /* Keep this symbol unverified. No fallback to the FX indication. */ }
    items.push(item);
    if(items.length%5===0 && items.length<rows.length)await publish(true);
  }
  return publish(false);
}

// Preview may reuse observations for the exact same day, venue, symbol and close.
// A real pre-open run always performs its own scan, even after an owner preview.
export function matchedPower(scan:PowerScan|undefined,day:string,rows:Stock[],now=Date.now()){
  if(!scan || scan.day!==day || scan.status==='checking'|| !fresh(scan.checkedAt,now))return;
  const bySymbol=new Map(scan.items.map(x=>[x.symbol,x]));
  const items=rows.map(row=>{
    const x=bySymbol.get(row.symbol);
    return x && x.exchange===row.exchange && x.price===row.price && fresh(x.checkedAt,now) ? x : unknown(row);
  });
  return {...summarize(day,scan,items,rows.length,false),checkedAt:scan.checkedAt};
}

type Review = {selectedBuys:number;selectedSells:number;blocked:number};

// A sequential scan can be recent even when its first observations have already
// expired. Rebuild display totals without changing the persisted plan or scan.
function currentObservations(scan:PowerScan,now:number,cash:Cash) {
  let expired=0;
  const items=scan.items.map(item=>{
    if(fresh(item.checkedAt,now))return item;
    if(item.checkedAt)expired++;
    return {...unknown(item),checkedAt:item.checkedAt};
  });
  const panel=summarize(scan.day,cash,items,scan.total,scan.status==='checking');
  return {...panel,checked:scan.checked,checkedAt:scan.checkedAt,
    reason:expired ? '종목별 조회 만료 '+expired+'건 · 미확인으로 표시합니다. 다시 조회하세요.' : panel.reason};
}

export function powerPanel(scan:PowerScan|undefined, day:string, plan:Review|undefined, now:Date, cash:Cash){
  const empty={day,total:0,checked:0,verified:0,buyable:0,items:[],budgetUsd:null,checkedAt:null,
    status:'idle',reason:'미국 장전 판단 때 자동으로 조회합니다.'};
  const previousDay=!!scan && scan.day!==day;
  const shown=!scan?empty:previousDay || !fresh(scan.checkedAt,+now)
    ? {...scan,...cash,status:'stale',budgetUsd:null,reason:'조회 시점이 지나 다시 확인해야 합니다.'}
    : currentObservations(scan,+now,cash);
  const review=previousDay?undefined:plan;
  return {...cash,...shown,previousDay,reviewed:!!review,
    selectedBuys:review?.selectedBuys??0,selectedSells:review?.selectedSells??0,blocked:review?.blocked??0};
}

export const verifiedInstructions=[
  '오너 문구의 전일 종가 기준 추정 구매가능 수량에는 아래 KIS 조회 수량이 포함된다. 오너가 지정한 한도와 조건은 유지하라.',
  '미국 종목의 추정 구매가능 수량은 KIS가 최근 종가로 조회한 brokerBuyableShares를 우선 사용하라.',
  'estimatedCashShares는 USD 예수금만으로 계산한 참고치다. 0이어도 원화 자동환전 등으로 KIS 확인 수량이 양수일 수 있으므로 달러 잔고만으로 매수를 보류하지 마라.',
  'brokerBuyableShares가 null 또는 0이면 해당 종목은 매수하지 마라. afterExchangeShares는 환전 후 참고치다. 환전이나 체결이 확정됐다고 단정하지 마라.',
  '각 매수는 확인 수량 이내, 매수 지정가 합계(수량 곱하기 지정가)는 buyingPower.budgetUsd 이내로 제한하라. 원화·달러·종목별 한도를 합산하지 마라.',
  '매수는 우선순위 순으로 제시하라. 매도는 보유수량을 기준으로 별도 판단한다. 주문 직전 KIS가 다시 확인한다.',
].join(' ');

export function checkBasket<T extends {pick:{ref:string;side:string;quantity:number};price:number;gate?:string|null}>(
  decisions:T[], quantities:Map<string,number|null>, budgetUsd:number|null,
){
  let left=Math.round((budgetUsd??0)*10000);
  const excluded={unknown:0,quantity:0,budget:0};
  // Reuse the exact first failed check in the decision history, including the running basket budget.
  const blockedByRef=new Map<string,keyof typeof excluded>();
  function block(ref:string,reason:keyof typeof excluded) {
    excluded[reason]++;
    blockedByRef.set(ref,reason);
    return false;
  }
  const allowed=decisions.filter(({pick,price,gate})=>{
    if(pick.side!=='buy'||gate==='stopped')return true;
    const qty=quantities.get(pick.ref);
    if(qty==null)return block(pick.ref,'unknown');
    if(pick.quantity>qty)return block(pick.ref,'quantity');
    const cost=Math.round(price*10000)*pick.quantity;
    if(!Number.isSafeInteger(cost)||cost<=0||!Number.isSafeInteger(left)||cost>left)return block(pick.ref,'budget');
    left-=cost;
    return true;
  });
  return {allowed,excluded,blocked:decisions.length-allowed.length,blockedByRef};
}
