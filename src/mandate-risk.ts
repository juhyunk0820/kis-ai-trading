import type { PoolClient } from 'pg';
import type { Market } from './kis/types.ts';

type Reader=Pick<PoolClient,'query'>;
type Position={market:Market;symbol:string;quantity:number;valueKrw?:number|null};
export type RiskBalance={
  as_of:Date;nav:number|null;fx:number|null;holdings:Position[];
  account_details?:{balanceStartedAt?:string;overseasSecuritiesKrw?:number|null}|null;
};
const positive=(n:number|null|undefined):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
const dateKst=(t:Date)=>new Date(+t+9*3600000).toISOString().slice(0,10);
export const currentBalance=(v:RiskBalance|undefined,now:Date)=>
  !!v && +v.as_of<=+now && dateKst(v.as_of)===dateKst(now);

export async function dailyChange(c:Reader,v:RiskBalance|undefined,now:Date){
  if(!v||!currentBalance(v,now)||!positive(v.nav))
    return {change:null,reason:'오늘 최근 계좌 평가가 없어 하루 손실 한도를 확인하지 못했습니다.'};
  // The existing policy measures changes at the Korean midnight boundary, including US sessions.
  const midnight=new Date(dateKst(now)+'T00:00:00+09:00');
  const {rows:[base]}=await c.query(`SELECT nav::float8,as_of FROM valuations
    WHERE as_of >= $1::timestamptz - interval '24 hours' AND as_of < $1 ORDER BY as_of DESC LIMIT 1`,[midnight]);
  if(!positive(base?.nav))return {change:null,reason:'전일 마지막 순자산 확인 대기 · 손실 한도 설정 시 자율 매수 보류'};
  return {change:(v.nav-base.nav)*100/base.nav,reason:'전일 최종 순자산 대비 단순 변화 · 입출금 미조정'};
}

type Buy={
  market:Market;symbol:string;qty:number;status:string|null;price:number|null;
  prior:number|null;filled:number|null;priorAmount:number|null;amount:number|null;
  ambiguous:boolean;overlap:boolean;early:boolean;priorStatus:string|null;firstFill:Date|null;
};
type Target={market:Market;symbol:string};
// Compare two cumulative observations of the same order, ordered by timestamp AND correction sequence.
// Only the app ledger may represent a matched receipt. A partial match cannot release any capacity.
async function observations(c:Reader,v:RiskBalance,now:Date,target?:Target,reserved?:string){
  const started=v.account_details?.balanceStartedAt;
  const start=started?new Date(started):v.as_of;
  if(!Number.isFinite(+start)||+start>+v.as_of)return null;
  return (await c.query<Buy>(`
    WITH buys AS (
      SELECT 'app' AS origin,id,market,symbol,quantity::float8 AS qty,created_at AS created,false AS conflict
      FROM orders WHERE side='buy' AND (created_at<=$1 OR $4::text IS NOT NULL) AND id IS DISTINCT FROM $3
        AND ($4::text IS NULL OR (market=$4 AND symbol=$5))
      UNION ALL
      SELECT 'broker',e.id,e.market,e.symbol,e.quantity::float8,e.first_seen,
        EXISTS(SELECT FROM orders o WHERE o.market=e.market AND o.trading_date=e.trading_date
          AND o.created_at<=$1 AND kis_broker_key(o.broker_id)=kis_broker_key(e.broker_id))
      FROM external_order_observations e WHERE e.side='buy' AND (e.first_seen<=$1 OR $4 IS NOT NULL)
        AND ($4 IS NULL OR (e.market=$4 AND e.symbol=$5))
        AND NOT EXISTS(SELECT FROM orders o WHERE o.market=e.market AND o.trading_date=e.trading_date
          AND o.created_at<=$1 AND o.updated_at<=$1 AND kis_broker_key(o.broker_id)=kis_broker_key(e.broker_id)
          AND kis_broker_key(o.branch)=kis_broker_key(e.branch) AND o.symbol=e.symbol AND o.side=e.side
          AND o.quantity=e.quantity AND o.filled=e.filled AND o.status=e.status AND e.last_seen<=$1
          AND (e.limit_price IS NULL OR o.price=e.limit_price)
          AND (e.filled_amount IS NULL OR o.filled_amount=e.filled_amount))
    )
    SELECT b.market,b.symbol,b.qty,n.status,n.limit_price::float8 AS price,n.filled::float8,
      p.filled::float8 AS prior,p.status AS "priorStatus",n.filled_amount::float8 AS amount,
      p.filled_amount::float8 AS "priorAmount",b.created<=$2 AS early,
      (b.conflict OR (b.origin='broker' AND n.classification IS DISTINCT FROM 'external')) AS ambiguous,
      (p.observed_at>=$6 AND p.filled>0) AS overlap,
      (SELECT min(observed_at) FROM report_order_states WHERE origin=b.origin AND order_id=b.id
        AND observed_at BETWEEN b.created AND $2 AND filled>0) AS "firstFill"
    FROM buys b
    LEFT JOIN LATERAL (SELECT * FROM report_order_states WHERE origin=b.origin AND order_id=b.id
      AND observed_at BETWEEN b.created AND $1 ORDER BY observed_at DESC,sequence DESC LIMIT 1) n ON true
    LEFT JOIN LATERAL (SELECT * FROM report_order_states WHERE origin=b.origin AND order_id=b.id
      AND observed_at BETWEEN b.created AND $2 ORDER BY observed_at DESC,sequence DESC LIMIT 1) p ON true
    WHERE n.status IS NULL OR n.observed_at>=$6 OR n.status NOT IN ('cancelled','filled','not_sent','rejected')
      OR (n.filled>0 AND n.observed_at >= $2::timestamptz - interval '24 hours')
      OR (b.origin='broker' AND (b.conflict OR n.classification IS DISTINCT FROM 'external'))
      OR (n.status='filled' AND n.filled<>b.qty) OR (n.status IN ('not_sent','rejected') AND n.filled<>0)
    `,[now,v.as_of,reserved??null,target?.market??null,target?.symbol??null,start])).rows;
}

function outstanding(o:Buy){
  const {status:s,filled:f,qty:q,price,amount}=o;
  const prior=o.prior??0;
  if(o.ambiguous||o.overlap||!s||f===null||!Number.isSafeInteger(f)||!Number.isSafeInteger(q)||
    !Number.isSafeInteger(prior)||q<=0||prior<0||prior>f||f>q||
    (o.early&&o.prior===null&&f>0)||
    (o.priorStatus==='filled'&&prior!==q))return null;
  if((s==='not_sent'||s==='rejected')&&f===0)return 0;
  if(!(s==='filled'&&f===q||s==='cancelled'||s==='open'&&f===0||s==='partial'&&f>0&&f<q))return null;
  const remaining=s==='cancelled'?0:q-f;
  if(remaining&&!positive(price))return null;
  let delta=0;
  if(f>prior){
    // For a limit buy with no reported consideration reserve the limit, never zero.
    if(amount!==null&&(prior===0||o.priorAmount!==null)){
      if(!positive(amount)||prior>0&&!positive(o.priorAmount))return null;
      delta=amount-(o.priorAmount??0);
      if(!positive(delta))return null;
    }else if(positive(price))delta=(f-prior)*price;
    else return null;
  }else if(prior>0&&amount!==null&&o.priorAmount!==null&&amount!==o.priorAmount)return null;
  return delta+remaining*(price??0);
}

export async function exposure(c:Reader,v:RiskBalance,now:Date,target?:Target,reserved?:string){
  const amounts=new Map<string,number>(),held=new Map<string,number>();
  const reflected=new Map<string,{firstFill:Date;quantity:number}>();
  const add=(key:string,n:number)=>amounts.set(key,(amounts.get(key)??0)+n);
  if(!currentBalance(v,now)||!positive(v.nav)||!Array.isArray(v.holdings))return null;
  if((!target||target.market==='US')&&Number(v.account_details?.overseasSecuritiesKrw)>0&&
    !v.holdings.some(h=>h.market==='US'&&h.quantity>0))return null;
  for(const h of v.holdings){
    if(h.quantity===0||target&&(h.market!==target.market||h.symbol!==target.symbol))continue;
    if(!positive(h.valueKrw)||!Number.isSafeInteger(h.quantity)||h.quantity<0||
      h.market==='US'&&!positive(v.fx))return null;
    const key=h.market+':'+h.symbol;
    add(key,h.valueKrw);held.set(key,(held.get(key)??0)+h.quantity);
  }
  const buys=await observations(c,v,now,target,reserved);
  if(!buys)return null;
  for(const order of buys){
    const key=order.market+':'+order.symbol;
    const cost=outstanding(order),fx=order.market==='US'?v.fx:1;
    if(cost===null||!Number.isFinite(cost)||!positive(fx))return null;
    if(order.prior){
      if(!order.firstFill)return null;
      const group=reflected.get(key);
      reflected.set(key,{quantity:(group?.quantity??0)+order.prior,
        firstFill:group&&group.firstFill<order.firstFill?group.firstFill:order.firstFill});
    }
    add(key,cost*fx);
  }
  // A previously owned position is not evidence that a new fill has settled into the balance.
  // Check the increase against a snapshot taken before the first observed fill. Never spend
  // proceeds of a sell in anticipation. An unexplained shortfall keeps this symbol pending.
  for(const [key,group] of reflected){
    const {rows:[base]}=await c.query<{holdings:Position[]}>(`SELECT holdings FROM valuations
      WHERE as_of<$1 ORDER BY as_of DESC LIMIT 1`,[group.firstFill]);
    if(!Array.isArray(base?.holdings))return null;
    let prior=0;
    for(const h of base.holdings){
      if(h.market+':'+h.symbol!==key)continue;
      if(!Number.isSafeInteger(h.quantity)||h.quantity<0)return null;
      prior+=h.quantity;
    }
    if((held.get(key)??0)<prior+group.quantity)return null;
  }
  return amounts;
}
