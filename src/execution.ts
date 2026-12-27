import { KisOrderRejected } from './kis/http.ts';
import { recordExternal } from './external-orders.ts';
import { randomUUID } from 'node:crypto';
import { db, transaction } from './db.ts';
import { marketClock } from './market-calendar.ts';
import { setState } from './market-data.ts';
import { limitPrice } from './strategy.ts';
import type { BrokerGateway, BrokerOrder, Market, OrderRequest } from './kis/types.ts';
import { riskFlags } from './dart.ts';
import { checkMandate, orderClass, proposeOrder, readMandate } from './mandate.ts';
import {beginCheck,finishCheck,saveChecks,type Check,type FinishedCheck} from './ontology-checks.ts';
export type ExecutionGateway=BrokerGateway & {
  buyableQuantity:(r:OrderRequest)=>Promise<number|null>;
  paperUsOutstanding?:()=>Promise<BrokerOrder[]|undefined>;
};
type Intent=OrderRequest & {id:string;tradingDate:string;exchange:string};
type PowerResult = 'sufficient' | 'insufficient' | 'unknown';
type CheckStatus = 'paused' | 'aigate' | 'risk' | 'mandate' | 'invalid' | 'power' | 'quote' |
  'blocked' | 'closed' | 'submitted' | 'rejected' | 'uncertain' | 'error' | 'checking' | 'sending';
type CheckObserver = (status:CheckStatus, power?:PowerResult, detail?:string) => void;
export type PreflightItem = {
  symbol:string; side:Intent['side']; status:CheckStatus; power?:PowerResult; detail?:string; at:string; checkedAt?:string;
};

// A single worker owns the session. Keep the latest result per candidate, including orders
// no longer visited on the next tick. Queue display writes outside the quote/claim deadline.
function preflightLog(market:Market, day:string, prior:{day:string;items:Record<string,PreflightItem>}|null,
  clock:()=>Date, changed?:()=>void) {
  let items = prior?.day === day ? prior.items ?? {} : {};
  let tail = Promise.resolve();
  function track({id,symbol,side}:Intent):CheckObserver {
    let power:PowerResult|undefined;
    let checkedAt:string|undefined;
    const save:CheckObserver = (status,result,detail) => {
      // The KIS response and the later receipt are different moments. A thrown query has no response time.
      const measured = result ? clock().toISOString() : undefined;
      if (result) { power = result; checkedAt = measured; }
      if (status === 'error' && !power) power = 'unknown';
      const last = items[id];
      // A retry must not make the same hold flash back to "checking" each worker cycle.
      if (status === 'checking' && last && ['power','quote','blocked','error'].includes(last.status) &&
          (!power || power === last.power)) return;
      if (last?.status === status && last.power === power && last.detail === detail) return;
      const at = measured ?? clock().toISOString();
      const value = {day,items:{...items,[id]:{symbol,side,status,power,detail,at,checkedAt}}};
      items = value.items;
      tail = tail.then(async () => {
        await setState('preflight-' + market, value);
        changed?.();
      }).catch(() => { console.error('주문 전 점검 상태 기록 대기'); });
    };
    return (...args) => {
      try { save(...args); } catch { console.error('주문 전 점검 표시 대기'); }
    };
  }
  return {track, flush:() => tail};
}
export function newFill(previous:number,orderSize:number,incoming:BrokerOrder){
  if(!Number.isInteger(incoming.filledQuantity)||incoming.filledQuantity<previous||incoming.filledQuantity>orderSize||incoming.orderedQuantity!==orderSize)return null;
  if(incoming.status==='filled'&&incoming.filledQuantity!==orderSize)return null;
  return {filled:incoming.filledQuantity,delta:incoming.filledQuantity-previous};
}
export function fitsSession(market:Market,date:string,now:Date){const s=marketClock(market,now);return s.phase==='open'&&s.date===date;}
const brokerKey=(v:string|null|undefined)=>(v??'').trim().replace(/^0+/,'');
type PriorOrder={id:string;broker_id:string;branch:string|null;symbol:string;side:string;quantity:number;price:string;filled:number};
function reviewReason(o:PriorOrder,ymd:string,history:BrokerOrder[],current:BrokerOrder[]|null){
  const sameDay=(r:BrokerOrder)=>r.market==='US'&&r.tradingDate.replaceAll('-','')===ymd;
  const id=(r:BrokerOrder)=>sameDay(r)&&brokerKey(r.brokerOrderId)===brokerKey(o.broker_id);
  const same=(r:BrokerOrder)=>id(r)&&(!o.branch||!r.branch||brokerKey(o.branch)===brokerKey(r.branch))&&
    o.symbol===r.symbol&&o.side===r.side&&o.quantity===r.orderedQuantity&&
    (r.limitPrice==null||Number(o.price)===r.limitPrice);
  const related=(r:BrokerOrder)=>sameDay(r)&&r.originalOrderId&&brokerKey(r.originalOrderId)===brokerKey(o.broker_id)&&!id(r);
  if(history.some(related)||current?.some(related))return '정정·취소 연계 내역 확인 필요';
  if(!history.some(id))return '해당 거래일 주문 이력 누락';
  if(!history.some(same))return '주문 이력 식별 정보 불일치';
  const working=(r:BrokerOrder)=>same(r)&&(r.status==='open'||r.status==='partial');
  const fills=history.filter(r=>working(r)&&newFill(o.filled,o.quantity,r));
  if(!fills.length)return '이력 체결 수량 또는 상태 미확인';
  const filled=Math.max(...fills.map(r=>r.filledQuantity));
  if(fills.some(r=>r.filledQuantity===filled&&r.remainingQuantity!==o.quantity-filled))return '주문 이력 잔량 미확인 또는 불일치';
  if(!current)return '현재 미체결 목록 조회 실패';
  if(!current.some(id))return '과거 이력에 잔량이 있으나 현재 미체결 목록에 없음';
  if(!current.some(same))return '미체결 목록 식별 정보 불일치';
  if(!current.some(r=>working(r)&&r.filledQuantity===filled&&r.remainingQuantity===o.quantity-filled&&r.remainingQuantity>0))
    return '이력과 현재 미체결 수량 불일치';
  return null;
}
export async function reconcile(gw:ExecutionGateway,market:Market,day:string,changed?:()=>void){
  const pending=(await db.query("SELECT DISTINCT trading_date::text AS day FROM orders WHERE market=$1 AND status IN ('sending','uncertain','open','partial','unknown')",[market])).rows;
  const dates=[...new Set([day,...pending.map(r=>String(r.day))])];
  const current=market==='US'&&dates.some(d=>d<day)&&gw.paperUsOutstanding
    ? await gw.paperUsOutstanding().catch(()=>null) : undefined;
  let historyFailed=false;
  const notify=()=>{try { changed?.(); } catch { console.error('주문 대사 알림 대기'); }};
  for(const date of dates){
    const ymd=date.replaceAll('-','');
    const review=current!==undefined&&date<day;
    let captured:BrokerOrder[]|null;
    try { captured=await gw.executions({market,from:ymd,to:ymd}); }
    catch(error){
      if(!review)throw error;
      captured=null;
      historyFailed=true;
    }
    const reviewed=new Set<string>();
    // Only paper US orders from a previous exchange date. Re-read each cycle
    // so later definitive fills/cancellations can still supersede a warning.
    const prior=review
      ? (await db.query<PriorOrder>(`SELECT id,broker_id,branch,symbol,side,quantity,price,filled FROM orders
          WHERE market='US' AND trading_date=$1 AND status IN ('open','partial','unknown') AND broker_id IS NOT NULL`,[date])).rows : [];
    const warnings=new Map(prior.map(o=>[o.id,captured===null?'과거 거래일 주문 이력 조회 실패':reviewReason(o,ymd,captured,current??null)]));
    for(const row of captured??[]){
      if(row.market!==market||row.tradingDate.replaceAll('-','')!==ymd||!row.brokerOrderId)continue;
      const updated=await transaction(async c=>{
        const found=await c.query(`SELECT * FROM orders WHERE market=$1 AND trading_date=$2 AND kis_broker_key(broker_id)=kis_broker_key($3) AND
          (branch IS NULL OR $4::text IS NULL OR kis_broker_key(branch)=kis_broker_key($4)) FOR UPDATE`,[market,date,row.brokerOrderId,row.branch]);
        if(found.rowCount===0){
          if(row.originalOrderId&&prior.some(o=>brokerKey(o.broker_id)===brokerKey(row.originalOrderId)&&o.symbol===row.symbol))return;
          await recordExternal(c,row,date);return;
        }
        if(found.rowCount!==1)return;
        const o=found.rows[0];
        if(o.symbol!==row.symbol||o.side!==row.side||
          (row.limitPrice!=null&&Number(o.price)!==row.limitPrice))return;
        if(warnings.has(o.id)&&row.status==='filled'&&row.remainingQuantity!=null&&row.remainingQuantity!==0)return;
        const delta=newFill(o.filled,o.quantity,row);
        if(!delta||row.status==='unknown')return;
        const terminal=['filled','cancelled','rejected'].includes(o.status);
        const reason=!terminal&&['open','partial'].includes(row.status)?warnings.get(o.id):null;
        const status=terminal&&row.status!=='filled'?o.status:reason?'unknown':row.status;
        if(!reason)reviewed.add(o.id);
        const amount=row.filledAmount??(delta.delta===0&&o.filled_amount!==null?Number(o.filled_amount):null);
        if(delta.delta===0&&o.status===status&&(amount===null||o.filled_amount!==null&&Number(o.filled_amount)===amount))return;
        if(o.status==='partial'&&row.status==='open')return;
        await c.query('UPDATE orders SET status=$2,filled=$3,filled_amount=$4,updated_at=now() WHERE id=$1',[o.id,status,delta.filled,amount]);
        if(!reason)await c.query('INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES($1,$2,now(),$3,$4) ON CONFLICT(event_key) DO UPDATE SET detail=excluded.detail',[o.id+'-'+status+'-'+delta.filled,o.id,status,'누적 '+delta.filled+'/'+o.quantity+'주 · 체결대금 '+(amount??'미제공')]);
        return true;
      });
      if(updated)notify();
    }
    for(const [id,reason] of warnings){
      if(!reason||reviewed.has(id))continue;
      const updated=await transaction(async c=>{
        const o=(await c.query("SELECT * FROM orders WHERE id=$1 AND status IN ('open','partial','unknown') FOR UPDATE",[id])).rows[0];
        if(!o)return;
        if(o.status!=='unknown')await c.query("UPDATE orders SET status='unknown',updated_at=now() WHERE id=$1",[id]);
        const detail=date+' 미국 '+o.symbol+' · '+reason+' · 확인된 체결 '+o.filled+'/'+o.quantity+'주 · 취소·만료 미확정';
        const logged=await c.query(`INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES($1,$2,now(),'최종 상태 확인 필요',$3)
          ON CONFLICT(event_key) DO NOTHING`,[id+'-review-'+o.filled+'-'+reason,id,detail]);
        return o.status!=='unknown'||!!logged.rowCount;
      });
      if(updated)notify();
    }
  }
  // Keep collecting evidence for other dates, but never let this failed round proceed to tradeSession.
  if(historyFailed)throw Error('미국 모의 과거 주문 이력 조회 실패');
}
export async function sendIntent(gw:ExecutionGateway,account:'paper'|'live',intent:Intent,clock=()=>new Date(),record?:CheckObserver){
  const check=beginCheck();
  let status='error';
  try{
    const result=await executeIntent(gw,account,intent,clock,check,record);
    status=result;
    return result;
  }finally{
    if(account==='paper')await saveChecks([finishCheck(intent,status,check)]);
  }
}
async function executeIntent(gw:ExecutionGateway,account:'paper'|'live',intent:Intent,clock:()=>Date,check:Check,record?:CheckObserver){
  if(!['KR','US'].includes(intent.market)||!['buy','sell'].includes(intent.side)||!Number.isSafeInteger(intent.quantity)||
    intent.quantity<1||intent.quantity>2147483647||!Number.isFinite(intent.price)||intent.price<=0||
    !/^\d+(?:\.\d{1,8})?$/.test(String(intent.price))||(intent.market==='KR'&&!Number.isSafeInteger(intent.price))||
    limitPrice(intent.market,intent.price,0,intent.side)!==intent.price)return 'invalid';
  if(!fitsSession(intent.market,intent.tradingDate,clock()))return 'closed';
  let costBasis:number|null=null;
  record?.('checking');
  check.step('power');
  if(intent.side==='buy'){
    const qty=await gw.buyableQuantity(intent);
    check.step('power_response');
    check.facts.available=qty!==null&&Number.isSafeInteger(qty)&&qty>=0?qty:null;
    if(qty===null||!Number.isSafeInteger(qty)||qty<intent.quantity){
      record?.('power',qty!==null&&Number.isSafeInteger(qty)&&qty>=0?'insufficient':'unknown');
      return 'power';
    }
  }else{
    const a=await gw.balances();
    if(a.mode!==account){record?.('power','unknown');return 'power';}
    const h=a.holdings.find(h=>h.market===intent.market&&h.symbol===intent.symbol);
    costBasis=h?.averagePrice??null;
    const qty=h?.availableQuantity;
    check.step('power_response');
    check.facts.available=qty!=null&&Number.isFinite(qty)&&qty>=0?qty:null;
    if(qty==null||!Number.isFinite(qty)||qty<intent.quantity){
      record?.('power',qty!=null&&Number.isFinite(qty)&&qty>=0?'insufficient':'unknown');
      return 'power';
    }
  }
  record?.('checking','sufficient');
  const requested=clock();
  if(!fitsSession(intent.market,intent.tradingDate,requested))return 'closed';
  check.step('quote');
  const quoted=await gw.quote(intent.market,intent.symbol,intent.exchange);
  const received=Date.parse(quoted.receivedAt), source=quoted.sourceTime===null ? null : Date.parse(quoted.sourceTime);
  if(!Number.isFinite(quoted.price)||quoted.price<=0||quoted.market!==intent.market||quoted.symbol!==intent.symbol||
    quoted.currency!==(intent.market==='KR'?'KRW':'USD')||!['snapshot','trade'].includes(quoted.kind))return 'quote';
  check.facts.quote={price:quoted.price,sourceTime:quoted.sourceTime,receivedAt:quoted.receivedAt};
  check.step('quote_response');
  const review=(now:Date)=>{
    if(!fitsSession(intent.market,intent.tradingDate,now))return 'closed';
    // REST snapshots can omit the exchange timestamp. Bound this entire observation to one KIS HTTP timeout.
    const t=now.valueOf();
    if(!Number.isFinite(received)||received<requested.valueOf()||received>t||t-requested.valueOf()>15000)return 'quote';
    if(source!==null&&(!Number.isFinite(source)||source>received||t-source>15000||
      !fitsSession(intent.market,intent.tradingDate,new Date(source))))return 'quote';
    return null;
  };
  const stop=review(clock());
  if(stop)return stop;
  const attempt='O-'+randomUUID();
  check.step('claim');
  // Publish only fixed labels after the claim has finished. The lock never waits for the display.
  let blockedDetail:string|undefined;
  const block = (reason:string) => { blockedDetail=reason; return false as const; };
  const claim=await transaction(async c=>{
    const controls=(await c.query('SELECT running,live_enabled,halted,autonomous_live FROM settings FOR UPDATE')).rows[0];
    // 비상 정지 stops every new order; the 자율 주문 pause only stops orders no person set.
    if(controls.halted||(account==='live'&&!controls.live_enabled))return block(controls.halted?'비상 정지':'실전 주문 비활성');
    const stopped=review(clock());
    if(stopped)return block(stopped==='closed'?'정규장 종료':'주문 직전 시세 확인시간 경과');
    if((await c.query("SELECT 1 FROM orders WHERE status IN ('sending','uncertain') LIMIT 1")).rowCount)
      return block('앞선 주문의 전송 결과 확인 대기');
    const approved=await c.query(`SELECT c.origin,EXISTS(SELECT 1 FROM live_approvals a WHERE a.candidate_id=c.id AND a.expires_at>$9) AS owner
      FROM candidates c WHERE c.id=$1 AND c.market=$2 AND c.symbol=$3 AND c.exchange=$4 AND c.side=$5
      AND c.quantity=$6 AND c.price=$7 AND c.trading_date=$8
      AND (c.source IS DISTINCT FROM 'adopted' OR (NOT EXISTS(SELECT 1 FROM strategy_intents i WHERE i.candidate_id=c.id AND i.status='cancelled') AND EXISTS(SELECT 1 FROM strategy_allocations s WHERE s.strategy_id=c.strategy_id AND s.adopted_at<=c.created_at))) FOR SHARE OF c`,
      [intent.id,intent.market,intent.symbol,intent.exchange,intent.side,intent.quantity,intent.price,intent.tradingDate,clock()]);
    if(!approved.rowCount)return block('주문과 일치하는 유효 후보 없음');
    const {origin,owner}=approved.rows[0];
    const autonomous=orderClass(origin,owner)==='autonomous';
    if(autonomous&&!controls.running)return block('자율 주문 일시중지');
    // The mandate as it is now (locked against a concurrent save), not as it was before the broker preflight.
    if(autonomous){
      const mandate=await readMandate(c,true);
      check.facts.mandateVersion=mandate.version;
      const hold=await checkMandate(c,intent,mandate,clock());
      if(hold){ check.facts.detail=hold.reason; await proposeOrder(c,intent.id,hold); return 'mandate' as const; }
    }
    // Live: an owner approval (card, password, accepted proposal) or, for autonomous orders, the owner's live mandate.
    if(account==='live'&&!owner&&!(autonomous&&controls.autonomous_live))return block('실전 주문 승인 또는 위임 대기');
    const r=await c.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,status,trading_date,cost_basis,owner_approved_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'sending',$9,$10,(SELECT approved_at FROM live_approvals WHERE candidate_id=$2))
      ON CONFLICT(candidate_id) DO UPDATE SET status='sending',cost_basis=excluded.cost_basis,owner_approved_at=excluded.owner_approved_at,updated_at=now()
      WHERE orders.status='not_sent' AND orders.broker_id IS NULL AND
        (orders.market,orders.symbol,orders.exchange,orders.side,orders.quantity,orders.price,orders.trading_date)=
        (excluded.market,excluded.symbol,excluded.exchange,excluded.side,excluded.quantity,excluded.price,excluded.trading_date) RETURNING id`,
      [attempt,intent.id,intent.market,intent.symbol,intent.exchange,intent.side,intent.quantity,intent.price,intent.tradingDate,costBasis]);
    if(!r.rowCount)return block('같은 후보의 중복 주문 차단');
    const id:string=r.rows[0].id;
    await c.query("INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES($1,$2,now(),'전송 시작',$3)",[attempt+'-send',id,intent.side+' '+intent.quantity+'주 · 지정가 '+intent.price]);
    return id;
  });
  if(!claim){check.facts.detail=blockedDetail??null;record?.('blocked',undefined,blockedDetail);return 'blocked';}
  if(claim==='mandate')return 'mandate';
  const id=claim, beforeSend=review(clock());
  if(beforeSend){
    await transaction(async c=>{
      await c.query("UPDATE orders SET status='not_sent',updated_at=now() WHERE id=$1 AND status='sending' AND broker_id IS NULL",[id]);
      await c.query("INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES($1,$2,now(),'미전송',$3)",[attempt+'-skip',id,beforeSend==='closed'?'정규장 종료':'주문 직전 시세 확인시간 경과']);
    });
    return beforeSend;
  }
  try{
    record?.('sending');
    check.step('sending');
    check.facts.sent=null;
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
export async function tradeSession(gw:ExecutionGateway,account:'paper'|'live',market:Market,day:string,clock=()=>new Date(),changed?:()=>void){
  const controls=(await db.query(`SELECT running,halted,autonomous_live,
    (SELECT value FROM worker_state WHERE key=$1) AS preflight FROM settings`,['preflight-'+market])).rows[0];
  const holds: Record<string,number> = {};
  if(controls.halted)return holds;
  // AX chat orders are sent by their own card worker; this session sends the pre-open AI's orders and adopted signals.
  const r=await db.query(`SELECT c.id,c.market,c.symbol,c.side,c.quantity,c.exchange,c.price::float8,c.trading_date::text AS "tradingDate",c.origin,c.ai_gate,c.source,
      coalesce(a.expires_at>$5,false) AS owner
    FROM candidates c LEFT JOIN orders o ON o.candidate_id=c.id LEFT JOIN live_approvals a ON a.candidate_id=c.id
    LEFT JOIN order_proposals p ON p.candidate_id=c.id
    WHERE c.market=$1 AND c.trading_date=$2 AND (o.id IS NULL OR o.status='not_sent') AND c.origin IN ('strategy','signal')
      AND (p.candidate_id IS NULL OR p.status='accepted')
      -- An adopted strategy's candidate goes out only while the strategy is still adopted, unless the owner accepted it.
      -- A candidate whose intent was cancelled (전략 중지) never goes out, even after re-adoption or an earlier acceptance;
      -- one made under an earlier adoption (stopped since) does not come back with a new one either.
      -- An accepted proposal does not outlive the stop either: the owner's acceptance was given to the running strategy.
      AND (c.source IS DISTINCT FROM 'adopted' OR (NOT EXISTS(SELECT 1 FROM strategy_intents i WHERE i.candidate_id=c.id AND i.status='cancelled') AND EXISTS(SELECT 1 FROM strategy_allocations s WHERE s.strategy_id=c.strategy_id AND s.adopted_at<=c.created_at)))
      AND ($3='paper' OR a.expires_at>$5 OR (c.origin='strategy' AND $4)) ORDER BY c.created_at,c.id`,[market,day,account,controls.autonomous_live,clock()]);
  // A risk filing published after the pre-open decision still stops the automatic buy before it is sent.
  const risky = market==='KR' ? await riskFlags(db,r.rows.filter(x=>x.side==='buy'&&x.origin==='strategy').map(x=>x.symbol),day) : new Map();
  const log=preflightLog(market,day,controls.preflight,clock,changed);
  const early:FinishedCheck[]=[];
  try {
    for (const {origin,ai_gate,owner,source,...row} of r.rows) {
      const autonomous=orderClass(origin,owner)==='autonomous';
      const record=autonomous&&source==='preopen'?log.track(row as Intent):undefined;
      if (autonomous&&!controls.running) {record?.('paused');early.push(finishCheck(row as Intent,'paused'));continue;}
      // AI 재량 매수 정지: the decision stays on record (and is scored) but is never sent.
      if (origin==='strategy'&&row.side==='buy'&&ai_gate==='stopped') { holds.aigate = (holds.aigate ?? 0) + 1; record?.('aigate'); early.push(finishCheck(row as Intent,'aigate')); continue; }
      if (origin==='strategy'&&row.side==='buy'&&risky.has(row.symbol)) { holds.risk = (holds.risk ?? 0) + 1; record?.('risk'); early.push(finishCheck(row as Intent,'risk')); continue; }
      if (autonomous) {
        // Over the owner's mandate: kept as a proposal the owner can accept (then it is a directed order) instead of being dropped.
        // Read the mandate for each candidate: the owner may change it while an earlier one waits on the broker.
        // The claim in sendIntent checks it once more under lock before anything is sent.
        const mandate=await readMandate();
        const hold=await checkMandate(db,row,mandate,clock());
        if (hold) {
          await proposeOrder(db,row.id,hold); holds.mandate = (holds.mandate ?? 0) + 1; record?.('mandate');
          const check=beginCheck();
          check.facts.mandateVersion=mandate.version;
          check.facts.detail=hold.reason;
          early.push(finishCheck(row as Intent,'mandate',check));continue;
        }
      }
      const status = await sendIntent(gw,account,row as Intent,clock,record).catch(error => {
        record?.('error');
        throw error;
      });
      // sendIntent has already recorded the quantity result or exact reason for these two outcomes.
      if (status!=='power' && status!=='blocked') record?.(status);
      if (['invalid','power','quote','blocked','closed','mandate'].includes(status)) holds[status] = (holds[status] ?? 0) + 1;
      if (status === 'uncertain' || status === 'closed') break;
    }
  } finally {
    await log.flush();
    if(account==='paper')await saveChecks(early);
  }
  return holds;
}
export async function linkReceipt(gw:ExecutionGateway,id:string,brokerId:string){
  const {rows:[o]}=await db.query("SELECT *,trading_date::text AS day FROM orders WHERE id=$1 AND status IN ('sending','uncertain')",[id]);
  if(!o)return false;
  const date=o.day.replaceAll('-','');
  const orders=await gw.executions({market:o.market,from:date,to:date});
  const key=(s:string)=>s.replace(/^0+(?=\d)/u,'');
  const match=orders.filter(r=>key(r.brokerOrderId)===key(brokerId)&&r.symbol===o.symbol&&r.market===o.market&&r.side===o.side&&r.orderedQuantity===o.quantity&&r.tradingDate.replaceAll('-','')===date&&
    (r.limitPrice==null||r.limitPrice===Number(o.price)));
  if(match.length!==1)return false;
  const linked=await transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify([o.market,o.day,key(brokerId)])]);
    if((await c.query('SELECT 1 FROM orders WHERE id<>$1 AND market=$2 AND trading_date=$3 AND kis_broker_key(broker_id)=kis_broker_key($4) AND (branch IS NULL OR $5::text IS NULL OR kis_broker_key(branch)=kis_broker_key($5))',[id,o.market,o.day,brokerId,match[0].branch])).rowCount)return false;
    const r=await c.query("UPDATE orders SET broker_id=$2,branch=$3,status='open',updated_at=now() WHERE id=$1 AND status IN ('sending','uncertain') RETURNING id",[id,brokerId,match[0].branch]);
    if(r.rowCount)await c.query("INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES($1,$2,now(),'오너 대조','KIS 주문번호와 시장·종목·방향·거래일·수량 확인') ON CONFLICT DO NOTHING",[id+'-link',id]);
    return !!r.rowCount;
  });
  if(!linked)return false;
  await reconcile(gw,o.market,o.day);return true;
}
