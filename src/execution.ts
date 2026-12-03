import { KisOrderRejected } from './kis/http.ts';
import { recordExternal } from './external-orders.ts';
import { randomUUID } from 'node:crypto';
import { db, transaction } from './db.ts';
import { marketClock } from './market-calendar.ts';
import type { BrokerGateway, BrokerOrder, Market, OrderRequest } from './kis/types.ts';
export type ExecutionGateway=BrokerGateway & {buyableQuantity:(r:OrderRequest)=>Promise<number|null>};
type Intent=OrderRequest & {id:string;tradingDate:string;exchange:string};
export function newFill(previous:number,orderSize:number,incoming:BrokerOrder){
  if(!Number.isInteger(incoming.filledQuantity)||incoming.filledQuantity<previous||incoming.filledQuantity>orderSize||incoming.orderedQuantity!==orderSize)return null;
  if(incoming.status==='filled'&&incoming.filledQuantity!==orderSize)return null;
  return {filled:incoming.filledQuantity,delta:incoming.filledQuantity-previous};
}
export function fitsSession(market:Market,date:string,now:Date){const s=marketClock(market,now);return s.phase==='open'&&s.date===date;}
export async function reconcile(gw:ExecutionGateway,market:Market,day:string){
  const pending=(await db.query("SELECT DISTINCT trading_date::text AS day FROM orders WHERE market=$1 AND status IN ('sending','uncertain','open','partial','unknown')",[market])).rows;
  const dates=[...new Set([day,...pending.map(r=>String(r.day))])];
  for(const date of dates){
    const ymd=date.replaceAll('-','');
    const captured=await gw.executions({market,from:ymd,to:ymd});
    for(const row of captured){
      if(row.market!==market||row.tradingDate.replaceAll('-','')!==ymd||!row.brokerOrderId)continue;
      await transaction(async c=>{
        const found=await c.query('SELECT * FROM orders WHERE market=$1 AND trading_date=$2 AND broker_id=$3 AND (branch IS NULL OR $4::text IS NULL OR branch=$4) FOR UPDATE',[market,date,row.brokerOrderId,row.branch]);
        if(found.rowCount===0){await recordExternal(c,row,date);return;}
        if(found.rowCount!==1)return;
        const o=found.rows[0];
        if(o.symbol!==row.symbol||o.side!==row.side)return;
        const delta=newFill(o.filled,o.quantity,row);
        if(!delta||row.status==='unknown'||(delta.delta===0&&o.status===row.status))return;
        if(['filled','cancelled','rejected'].includes(o.status)&&delta.delta===0)return;
        if(o.status==='partial'&&row.status==='open')return;
        await c.query('UPDATE orders SET status=$2,filled=$3,filled_amount=coalesce($4,filled_amount),updated_at=now() WHERE id=$1',[o.id,row.status,delta.filled,row.filledAmount]);
        await c.query('INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES($1,$2,now(),$3,$4) ON CONFLICT DO NOTHING',[o.id+'-'+row.status+'-'+delta.filled,o.id,row.status,'누적 '+delta.filled+'/'+o.quantity+'주 · 체결대금 '+(row.filledAmount??'미제공')]);
      });
    }
  }
}
export async function sendIntent(gw:ExecutionGateway,account:'paper'|'live',intent:Intent,clock=()=>new Date()){
  if(!fitsSession(intent.market,intent.tradingDate,clock()))return 'closed';
  const quoted=await gw.quote(intent.market,intent.symbol,intent.exchange);
  if(!Number.isFinite(quoted.price)||quoted.price<=0||quoted.market!==intent.market||quoted.symbol!==intent.symbol)return 'quote';
  let costBasis:number|null=null;
  if(intent.side==='buy'){
    const qty=await gw.buyableQuantity(intent);
    if(qty===null||qty<intent.quantity)return 'power';
  }else{
    const a=await gw.balances();
    const h=a.holdings.find(h=>h.market===intent.market&&h.symbol===intent.symbol);
    costBasis=h?.averagePrice??null;
    if(!h||h.availableQuantity===null||h.availableQuantity<intent.quantity)return 'power';
  }
  const id='O-'+randomUUID();
  const claim=await transaction(async c=>{
    const controls=(await c.query('SELECT running,live_enabled FROM settings FOR UPDATE')).rows[0];
    if(!controls.running||(account==='live'&&!controls.live_enabled))return false;
    if(!fitsSession(intent.market,intent.tradingDate,clock()))return false;
    if((await c.query("SELECT 1 FROM orders WHERE status IN ('sending','uncertain') LIMIT 1")).rowCount)return false;
    const approval=await c.query('SELECT 1 FROM live_approvals WHERE candidate_id=$1 AND expires_at>now()',[intent.id]);
    if(account==='live'&&!approval.rowCount)return false;
    const r=await c.query("INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,status,trading_date,cost_basis,owner_approved_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'sending',$9,$10,(SELECT approved_at FROM live_approvals WHERE candidate_id=$2)) ON CONFLICT(candidate_id) DO NOTHING RETURNING id",[id,intent.id,intent.market,intent.symbol,intent.exchange,intent.side,intent.quantity,intent.price,intent.tradingDate,costBasis]);
    if(!r.rowCount)return false;
    await c.query("INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES($1,$2,now(),'전송 시작',$3)",[id+'-send',id,intent.side+' '+intent.quantity+'주 · 지정가 '+intent.price]);
    return true;
  });
  if(!claim)return 'blocked';
  try{
    const receipt=await gw.order(intent);
    if(!receipt.brokerOrderId)throw Error('missing receipt');
    await db.query("UPDATE orders SET status='open',broker_id=$2,branch=$3,updated_at=now() WHERE id=$1",[id,receipt.brokerOrderId,receipt.branch]);
    return 'submitted';
  }catch(error){
    if(error instanceof KisOrderRejected){
      await transaction(async c=>{
        await c.query("UPDATE orders SET status='rejected',updated_at=now() WHERE id=$1 AND status='sending'",[id]);
        await c.query("INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES($1,$2,now(),'거절',$3) ON CONFLICT DO NOTHING",[id+'-reject',id,'KIS '+error.code]);
      });
      return 'rejected';
    }
    // A network error, broker timeout, or failed receipt persistence may hide an accepted order.
    await db.query("UPDATE orders SET status='uncertain',updated_at=now() WHERE id=$1 AND status='sending'",[id]);
    return 'uncertain';
  }
}
export async function tradeSession(gw:ExecutionGateway,account:'paper'|'live',market:Market,day:string){
  const r=await db.query(`SELECT c.id,c.market,c.symbol,c.side,c.quantity,c.exchange,c.price::float8,c.trading_date::text AS "tradingDate"
    FROM candidates c LEFT JOIN orders o ON o.candidate_id=c.id LEFT JOIN live_approvals a ON a.candidate_id=c.id
    WHERE c.market=$1 AND c.trading_date=$2 AND o.id IS NULL AND ($3='paper' OR a.expires_at>now()) ORDER BY c.created_at,c.id`,[market,day,account]);
  for(const row of r.rows){const status=await sendIntent(gw,account,row as Intent);if(status==='uncertain'||status==='closed')break;}
}
export async function linkReceipt(gw:ExecutionGateway,id:string,brokerId:string){
  const {rows:[o]}=await db.query("SELECT *,trading_date::text AS day FROM orders WHERE id=$1 AND status IN ('sending','uncertain')",[id]);
  if(!o)return false;
  const date=o.day.replaceAll('-','');
  const orders=await gw.executions({market:o.market,from:date,to:date});
  const match=orders.filter(r=>r.brokerOrderId===brokerId&&r.symbol===o.symbol&&r.market===o.market&&r.side===o.side&&r.orderedQuantity===o.quantity&&r.tradingDate.replaceAll('-','')===date);
  if(match.length!==1)return false;
  await transaction(async c=>{
    const r=await c.query("UPDATE orders SET broker_id=$2,branch=$3,status='open',updated_at=now() WHERE id=$1 AND status IN ('sending','uncertain') RETURNING id",[id,brokerId,match[0].branch]);
    if(r.rowCount)await c.query("INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES($1,$2,now(),'오너 대조','KIS 주문번호와 시장·종목·방향·거래일·수량 확인') ON CONFLICT DO NOTHING",[id+'-link',id]);
  });
  await reconcile(gw,o.market,o.day);return true;
}
