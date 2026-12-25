import type {PoolClient} from 'pg';
import {db,transaction} from './db.ts';
import {mode} from './config.ts';
import type {Market} from './kis/types.ts';
import {writeChatReport} from './chat-report.ts';

export type AxOrder = {kind:'order';market:Market;name:string;symbol:string;exchange:string;side:'buy'|'sell';quantity:number;price:number;day:string};
export type AxItemPayload = AxOrder | {kind:'report';market:Market|null};
export type AxItemDraft = {title:string;description:string;payload:AxItemPayload|null};
export type AxItemState = 'pending'|'invalid'|'approved'|'processing'|'done'|'skipped'|'failed';
export type AxItemView = {
  id:number;kind:AxItemPayload['kind']|null;title:string;description:string;state:AxItemState;
  amount?:number;currency?:'KRW'|'USD';result?:string;orderStatus?:string;reportId?:string;
};
export type AxItemRow = {
  seq:number;title:string;description:string;payload:AxItemPayload|null;state:AxItemState;result:string|null;
  order_status:string|null;filled:number|null;broker_id:string|null;
};
export const orderLabels:Record<string,string> = {sending:'전송 확인 중',uncertain:'KIS 접수 확인 중',not_sent:'미전송',open:'접수',
  partial:'부분 체결',filled:'전량 체결',rejected:'거절',cancelled:'취소',unknown:'최종 상태 확인 필요'};
export const childCandidate = (messageId:string,seq:number) => 'AXB-'+messageId+'-'+seq;
export const childReport = (messageId:string,seq:number) => 'R-AX-'+messageId+'-'+seq;
const actionScope = "account_mode=$1 AND payload->>'kind'='batch'";

export async function storeChatBatch(
  turn:{threadId:string;messageId:string}, items:AxItemDraft[],
) {
  const withOrders=items.some(i=>i.payload?.kind==='order');
  await transaction(async c=>{
    const inserted=await c.query(`INSERT INTO chat_actions(message_id,account_mode,title,description,confirm_label,payload,expires_at)
      SELECT id,$3,$4,$5,'선택 작업 승인','{"kind":"batch"}',now()+make_interval(secs=>$6)
      FROM chat_messages WHERE id=$1 AND thread_id=$2 ON CONFLICT(message_id) DO NOTHING RETURNING message_id`,
      [turn.messageId,turn.threadId,mode,withOrders?'주문 및 작업 검토':'평가서 발행','실행할 항목을 확인하고 선택하세요.',withOrders?90:600]);
    if (!inserted.rowCount) return;
    for (const [index,item] of items.entries()) {
      await c.query(`INSERT INTO chat_action_items(message_id,seq,title,description,payload,state)
        VALUES($1,$2,$3,$4,$5,$6)`,[turn.messageId,index+1,item.title,item.description,item.payload?JSON.stringify(item.payload):null,
        item.payload?'pending':'invalid']);
    }
  });
}

export async function chatBatchViews(ids:string[]) {
  const out=new Map<string,AxItemView[]>();
  if (!ids.length) return out;
  const {rows}=await db.query<AxItemRow & {message:string;report_id:string|null}>(`SELECT x.*,x.message_id::text AS message,o.status AS order_status,
      o.filled,o.broker_id,r.id AS report_id FROM chat_action_items x
      JOIN chat_actions a ON a.message_id=x.message_id
      LEFT JOIN orders o ON o.candidate_id='AXB-'||x.message_id||'-'||x.seq
      LEFT JOIN reports r ON r.id='R-AX-'||x.message_id||'-'||x.seq
      WHERE x.message_id=ANY($1::bigint[]) AND a.account_mode=$2 ORDER BY x.message_id,x.seq`,[ids,mode]);
  for (const row of rows) {
    const {payload,order_status}=row;
    const view:AxItemView={id:row.seq,kind:payload?.kind??null,title:row.title,description:row.description,state:row.state};
    if (payload?.kind==='order') {
      view.amount=Number((payload.price*payload.quantity).toFixed(8));
      view.currency=payload.market==='US'?'USD':'KRW';
    }
    if (order_status) {
      view.orderStatus=order_status;
      view.result=(orderLabels[order_status]??'확인 중')+' · 체결 '+(row.filled??0)+'/'+(payload?.kind==='order'?payload.quantity:0)+'주';
    } else if (row.result) view.result=row.result;
    if (row.report_id) view.reportId=row.report_id;
    if (!out.has(row.message)) out.set(row.message,[]);
    out.get(row.message)!.push(view);
  }
  return out;
}

export async function approveChatBatch(id:string, approve:boolean, selected:unknown) {
  return await transaction(async c=>{
    const {rows:[parent]}=await c.query<{status:string;expired:boolean}>(
      "SELECT status,expires_at<=now() AS expired FROM chat_actions WHERE "+actionScope+" AND message_id=$2 FOR UPDATE",[mode,id]);
    if (!parent) return null;
    if (parent.status!=='pending' || parent.expired) return {ok:true} as const;
    const {rows}=await c.query<{seq:number}>("SELECT seq FROM chat_action_items WHERE message_id=$1 AND state='pending'",[id]);
    const valid=new Set(rows.map(r=>r.seq));
    if (approve && (!Array.isArray(selected)||!selected.length||selected.length>valid.size||
        new Set(selected).size!==selected.length||selected.some(v=>typeof v!=='number'||!valid.has(v)))) {
      return {ok:false,error:'카드에서 승인할 항목을 선택해 주세요.'} as const;
    }
    const ids:number[]=approve?selected as number[]:[];
    await c.query(`UPDATE chat_action_items SET state=CASE WHEN seq=ANY($2::int[]) THEN 'approved' ELSE 'skipped' END
      WHERE message_id=$1 AND state='pending'`,[id,ids]);
    await c.query("UPDATE chat_actions SET status=$2,updated_at=now() WHERE message_id=$1",[id,approve?'processing':'cancelled']);
    return {ok:true} as const;
  });
}

export async function batchItems(c:Pick<PoolClient,'query'>,id:string) {
  return (await c.query<AxItemRow>(`SELECT x.seq,x.title,x.description,x.payload,x.state,x.result,
      o.status AS order_status,o.filled,o.broker_id
    FROM chat_action_items x LEFT JOIN orders o ON o.candidate_id='AXB-'||x.message_id||'-'||x.seq
    WHERE x.message_id=$1 ORDER BY x.seq`,[id])).rows;
}

type Executor=(candidateId:string,order:AxOrder)=>Promise<{state:'done'|'failed';result:string}>;
export async function processNextChatBatch(executeOrder:Executor) {
  const lock=await db.connect();
  let locked=false;
  const claim=async(id:string,seq:number)=>await db.query(
    "UPDATE chat_action_items SET state='processing' WHERE message_id=$1 AND seq=$2 AND state='approved'",[id,seq]);
  try {
    locked=(await lock.query('SELECT pg_try_advisory_lock(4172526) AS ok')).rows[0].ok;
    if (!locked) return false;
    const {rows:[job]}=await lock.query<{id:string;expires:Date}>(
      "SELECT message_id::text AS id,expires_at AS expires FROM chat_actions WHERE "+actionScope+
      " AND status='processing' ORDER BY updated_at,message_id LIMIT 1",[mode]);
    if (!job) return false;
    const id=job.id;
    const items=await batchItems(lock,id);
    let halt=false;
    for (const item of items.filter(i=>i.payload?.kind==='order')) {
      if (['sending','unknown','uncertain'].includes(item.order_status??'')) halt=true;
      if (item.order_status && ['processing','approved'].includes(item.state)) {
        await finishItem(id,item.seq,{state:item.order_status==='rejected'||item.order_status==='not_sent'?'failed':'done',result:'주문 원장 확인'});
        continue;
      }
      if (!['processing','approved'].includes(item.state)||item.payload?.kind!=='order') continue;
      if (halt || job.expires.valueOf()<=Date.now()) {
        await finishItem(id,item.seq,{state:'skipped',result:halt?'앞선 주문의 접수 확인이 필요해 미전송':'승인 유효 시간이 지나 미전송'});
        continue;
      }
      await claim(id,item.seq);
      const result=await executeOrder(childCandidate(id,item.seq),item.payload);
      await finishItem(id,item.seq,result);
      const row=(await lock.query('SELECT status FROM orders WHERE candidate_id=$1',[childCandidate(id,item.seq)])).rows[0];
      if (['sending','unknown','uncertain'].includes(row?.status)) halt=true;
    }
    for (const item of items.filter(i=>i.payload?.kind==='report' && ['approved','processing'].includes(i.state))) {
      if (item.payload?.kind!=='report') continue;
      await claim(id,item.seq);
      await transaction(async c=>{
        await writeChatReport(c,id,item.seq,item.payload?.kind==='report'?item.payload.market:null,orderLabels);
        await c.query("UPDATE chat_action_items SET state='done',result='평가서 보관 완료' WHERE message_id=$1 AND seq=$2",[id,item.seq]);
      });
    }
    await db.query("UPDATE chat_actions SET status='done',updated_at=now() WHERE message_id=$1",[id]);
    return true;
  } finally {
    let discard=false;
    try { if (locked) await lock.query('SELECT pg_advisory_unlock(4172526)'); }
    catch {discard=true;}
    lock.release(discard);
  }
}

async function finishItem(id:string,seq:number,value:{state:AxItemState;result:string}) {
  await db.query('UPDATE chat_action_items SET state=$3,result=$4 WHERE message_id=$1 AND seq=$2',
    [id,seq,value.state,value.result]);
}
