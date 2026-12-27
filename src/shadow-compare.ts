import {gatePicks} from './ai-gate.ts';
import {krTick} from './backtest.ts';

export type ShadowInput={
  ref:string;symbol:string;close:number;held:number|null;buyable:number|null;estimatedCashShares:number|null;
  buyingPowerCheckedAt:string|null;buyAllowed:boolean;gate:string|null;
  original:{kind:string;quantity:number|null;price:number|null;blocked:string|null};
  evidence:{ref:string;relation:string}[];
};
type Snapshot={market:'KR'|'US';day:string;requestedAt:string;budgetUsd:number|null;items:ShadowInput[];priority?:string[]};
type Proposal={ref:string;kind:'buy'|'sell'|'hold'|'unselected';quantity:number|null;price:number|null};
type Change={ref:string;symbol:string;before:string;after:string;qtyBefore:number|null;qtyAfter:number|null;
  rawBefore:string;rawAfter:string;requestedBefore:number|null;requestedAfter:number|null;
  oldBlock:string|null;newBlock:string|null;changed:boolean;reason:string};
type Pick=Omit<Proposal,'kind'>&{kind:string};
type Result={raw:string;requested:number|null;kind:string;quantity:number|null;price:number|null;blocked:string|null;note:string};
const trade=(kind:string)=>kind==='buy'||kind==='sell';
const shares=(n:number|null):n is number=>n!==null&&Number.isSafeInteger(n)&&n>=0;
const dateOk=(day:string)=>/^\d{4}-\d\d-\d\d$/.test(day)&&Number.isFinite(Date.parse(day))&&
  new Date(day).toISOString().slice(0,10)===day;
function instant(s:string|null){
  return s&&dateOk(s.slice(0,10))&&/T\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)$/.test(s)
    ?Date.parse(s):NaN;
}
function validPrice(market:Snapshot['market'],price:number|null):price is number{
  if(price===null||!Number.isFinite(price)||price<=0)return false;
  // Same grid as strategy.limitPrice. Never round a supplied limit to make it fit.
  const scale=market==='KR'?1:price<1?10000:100;
  const units=Math.round(price*scale);
  return Number.isSafeInteger(units)&&units/scale===price&&(market==='US'||units%krTick(price)===0);
}

// The caller verifies the original receipt, permissions and source versions.
// A synthetic reply may select only from that snapshot, never supply its own
// symbol, fingerprint, purchase limits or evidence. No implicit unselected rows.
function validate(input:Snapshot,proposed?:Proposal[]){
  const {market,items,day,requestedAt}=input;
  if(!['KR','US'].includes(market)||!dateOk(day)||!Number.isFinite(instant(requestedAt)))
    throw Error('비교 기준 시장·시각 불일치');
  const refs=new Set<string>(),symbols=new Set<string>();
  for(const i of items){
    if(!i.ref?.trim()||refs.has(i.ref)||!i.symbol?.trim()||i.symbol!==i.symbol.toUpperCase().trim()||symbols.has(i.symbol))
      throw Error('비교 대상 종목·참조 누락 또는 중복');
    refs.add(i.ref);
    symbols.add(i.symbol);
  }
  if(input.priority!==undefined){
    const picks=new Set(items.filter(i=>trade(i.original.kind)).map(i=>i.ref));
    if(!Array.isArray(input.priority)||input.priority.length!==picks.size||
      input.priority.some(ref=>!picks.delete(ref))||picks.size)throw Error('원제안 우선순위 불일치');
  }
  if(proposed===undefined)return;
  if(!Array.isArray(proposed)||proposed.length!==items.length)throw Error('비교 제안 목록 불일치');
  for(const p of proposed){
    if(!p||!refs.delete(p.ref)||Object.keys(p).sort().join()!=='kind,price,quantity,ref'||
      !['buy','sell','hold','unselected'].includes(p.kind)||(!trade(p.kind)&&(p.quantity!==null||p.price!==null)))
      throw Error('비교 제안 참조·형식 불일치');
  }
}

const reasons:Record<string,string>={
  missing:'근거 누락',counter:'추가 위험 공시 · 신규 매수 제한',risk:'위험 공시·매수 제한',stopped:'신규 매수 정지',
  unknown:'구매력 미확인',stale:'구매력 조회 시각 만료 또는 불일치',budget:'공동 구매 예산 부족',
  quantity:'매수 가능 수량 초과',invalid:'제안 또는 가격·수량 검증 실패',held:'보유 수량 미확인',holding:'보유 수량 초과',
};
const relations=new Set(['daily','provided','direct','mention','counter']);

// A and B each start with the entire original budget and share the same gates.
function simulate(input:Snapshot,picks:Pick[],augmented:boolean,synthetic:boolean){
  const {market,items,budgetUsd}=input,at=instant(input.requestedAt);
  const byRef=new Map(items.map(i=>[i.ref,i]));
  const results=new Map<string,Result>();
  const initial=budgetUsd===null?NaN:Math.round(budgetUsd*10000);
  let left=initial;
  for(const p of picks){
    const i=byRef.get(p.ref)!;
    const {ref,evidence}=i;
    const oldBlock=i.original.blocked;
    function record(kind:string,quantity:number|null,blocked:string|null,note:string){
      results.set(ref,{raw:p.kind,requested:p.quantity,kind,quantity,price:trade(kind)?p.price:null,blocked,note});
    }
    const block=(code:string)=>record('hold',null,code,(reasons[code]??'기존 제한 유지')+' · 보류');
    if(p.kind==='unselected'||p.kind==='hold'){
      record(p.kind,null,null,p.kind==='hold'?'명시적 보류':'미선정');
      continue;
    }
    if(!trade(p.kind)||!shares(p.quantity)||p.quantity<1||p.quantity>2147483647||
      !Number.isFinite(i.close)||i.close<=0||!validPrice(market,p.price)){block('invalid');continue;}
    if(!evidence?.length||evidence.some(e=>!e.ref?.trim()||!relations.has(e.relation))){block('missing');continue;}
    if(!shares(i.held)){block('held');continue;}
    const counter=augmented&&evidence.some(e=>e.relation==='counter');
    const extra=counter||evidence.some(e=>e.relation==='direct'||e.relation==='mention');
    const note=synthetic?'합성 입력':extra?'추가 근거 대조 · 기존 판단 유지':'추가 근거 없음 · 기존 판단 유지';
    if(p.kind==='sell'){
      if(p.quantity>i.held){block('holding');continue;}
      record('sell',p.quantity,null,note+' · 주문 직전 최신 매도 가능 수량 재확인 필요');
      continue;
    }
    if(!i.buyAllowed||oldBlock==='risk'){block('risk');continue;}
    if(i.gate==='stopped'||oldBlock==='stopped'){block('stopped');continue;}
    if(i.gate!==null&&!['reduced','ok','insufficient'].includes(i.gate)){block('invalid');continue;}
    if(oldBlock&&(!synthetic||!['quantity','unknown','budget'].includes(oldBlock))){block(oldBlock);continue;}
    const qty=i.gate==='reduced'?gatePicks([{pick:{side:'buy',quantity:p.quantity}}],
      {status:'reduced',sample:0,avg5dPct:null,hit5dPct:null,reason:''})[0].pick.quantity:p.quantity;
    const power=market==='US'?i.buyable:i.estimatedCashShares;
    if(!shares(power)){block('unknown');continue;}
    if(market==='US'){
      // Mirror us-power.fresh against replay time, not the wall clock.
      const age=at-instant(i.buyingPowerCheckedAt);
      if(!(age>=0&&age<10*60_000)){block('stale');continue;}
    }
    if(qty>power){block('quantity');continue;}
    const cost=Math.round(p.price*10000)*qty;
    if(market==='US'){
      // Same 1/10,000 USD units as us-power.checkBasket. Sells never fund buys.
      if(!Number.isSafeInteger(initial)||initial<0||initial/10000!==budgetUsd){block('unknown');continue;}
      if(!Number.isSafeInteger(cost)||cost<=0||cost>left){block('budget');continue;}
    }
    if(counter){block('counter');continue;}
    if(market==='US')left-=cost;
    record('buy',qty,null,note+(i.gate==='reduced'?' · 매수 수량 축소':'')+
      (market==='KR'?' · 종가 기준 추정':i.estimatedCashShares===0?' · 달러 현금 추정 0주, KIS 확인 수량 기준':'')+
      ' · 주문 직전 지정가로 최신 매수 가능 수량 재확인 필요');
  }
  return results;
}

/** Use the original model's pick order, not the order of the screening results.
 * Only a separate synthetic reply can supply a different order. */
export function compareShadow(input:Snapshot,proposed?:Proposal[]):Change[]{
  validate(input,proposed);
  const {items,priority}=input;
  const rank=new Map(priority?.map((ref,n)=>[ref,n]));
  const original=items.map(i=>({...i.original,ref:i.ref}));
  if(priority)original.sort((x,y)=>(rank.get(x.ref)??rank.size)-(rank.get(y.ref)??rank.size));
  const baseline=simulate(input,original,false,false);
  const shadow=simulate(input,proposed??original,true,proposed!==undefined);
  const mode=proposed?'합성 제안 모사':'결정론적 모사';
  return items.map(({ref,symbol})=>{
    const a=baseline.get(ref)!,b=shadow.get(ref)!;
    return {ref,symbol,rawBefore:a.raw,rawAfter:b.raw,requestedBefore:a.requested,requestedAfter:b.requested,
      before:a.kind,after:b.kind,qtyBefore:a.quantity,qtyAfter:b.quantity,oldBlock:a.blocked,newBlock:b.blocked,
      changed:a.kind!==b.kind||a.quantity!==b.quantity||a.price!==b.price||a.blocked!==b.blocked,
      reason:mode+' · '+b.note};
  });
}
