import {randomUUID} from 'node:crypto';
import {db, transaction} from './db.ts';
import {archiveMarkdown} from './archive-markdown.ts';
import {getChatActions} from './chat-actions.ts';

const validKey = (v:unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{12,80}$/.test(v);
const messageFields = `id::text, thread_id AS "threadId", request_id AS "requestId",question,answer,sources,
  CASE WHEN status='pending' AND as_of < now()-interval '5 minutes' THEN 'interrupted' ELSE status END AS status,
  as_of AS "asOf"`;
export class AxError extends Error {
  readonly status:number;
  constructor(status:number, message:string) { super(message); this.status=status; }
}
type Turn = {
  id:string;threadId:string;requestId:string;question:string;answer:string;
  sources:{id:string;label:string}[];status:string;asOf:Date;
};
export async function presentTurns(rows:Turn[]) {
  const actions = rows.length ? await getChatActions(rows.map(r=>r.id)) : new Map();
  return rows.map(r=>({...r,blocks:archiveMarkdown(r.answer),action:actions.get(r.id) ?? null}));
}
export async function readThreads(path:string, params:URLSearchParams, owner:boolean) {
  if (!owner) return {status:403,body:{error:'대화 기록은 오너 로그인 후 볼 수 있습니다.'}};
  const route = /^\/api\/threads(?:\/([a-zA-Z0-9_-]{12,80}))?$/.exec(path);
  const missing = {status:404,body:{error:'대화를 찾을 수 없습니다.'}};
  if (!route) return missing;
  const before = params.get('before');
  if (before !== null && (!/^[1-9]\d{0,18}$/.test(before) || BigInt(before)>9223372036854775807n))
    return {status:400,body:{error:'이전 기록 위치를 확인하세요.'}};
  const thread = route[1];
  if (!thread) {
    const result = await db.query(`SELECT t.id,t.title,t.last_message_id::text AS cursor, m.as_of AS "updatedAt"
      FROM chat_threads t JOIN chat_messages m ON m.id=t.last_message_id
      WHERE ($1::bigint IS NULL OR t.last_message_id<$1) ORDER BY t.last_message_id DESC LIMIT 31`, [before]);
    const items = result.rows.slice(0,30);
    return {status:200,body:{items,next:result.rows.length>30?items.at(-1)?.cursor:null}};
  }
  const summary = (await db.query('SELECT id,title FROM chat_threads WHERE id=$1',[thread])).rows[0];
  if (!summary) return missing;
  const result = await db.query<Turn>(`SELECT ${messageFields} FROM chat_messages
    WHERE thread_id=$1 AND ($2::bigint IS NULL OR id<$2) ORDER BY chat_messages.id DESC LIMIT 31`, [thread,before]);
  const rows = result.rows.slice(0,30).reverse();
  return {status:200,body:{...summary,items:await presentTurns(rows),next:result.rows.length>30?rows[0].id:null}};
}

export async function reserveTurn(question:string, thread:unknown, request:unknown) {
  // Older clients used one ongoing stream. They can still ask and read saved answers.
  const threadId = thread === undefined ? 'previous-messages' : thread;
  const requestId = request === undefined ? randomUUID() : request;
  if (!validKey(threadId) || !validKey(requestId))
    throw new AxError(400,'대화 또는 메시지 식별자를 확인하세요.');
  return transaction(async c=>{
    const title = threadId === 'previous-messages' ? '이전 대화' : Array.from(question.replace(/\s+/g,' ')).slice(0,56).join('');
    await c.query('INSERT INTO chat_threads(id,title) VALUES($1,$2) ON CONFLICT DO NOTHING',[threadId,title]);
    await c.query('SELECT id FROM chat_threads WHERE id=$1 FOR UPDATE',[threadId]);
    const replay=(await c.query<Turn>(`SELECT ${messageFields} FROM chat_messages WHERE thread_id=$1 AND request_id=$2`,[threadId,requestId])).rows[0];
    if(replay) {
      if(replay.question!==question) throw new AxError(409,'같은 메시지로 다른 질문을 전송할 수 없습니다.');
      return {turn:replay,fresh:false};
    }
    if ((await c.query("SELECT 1 FROM chat_messages WHERE thread_id=$1 AND status='pending' AND as_of>=now()-interval '5 minutes' LIMIT 1",[threadId])).rowCount)
      throw new AxError(409,'이 대화에서 이전 답변을 작성 중입니다.');
    const turn=(await c.query<Turn>(`INSERT INTO chat_messages(question,answer,sources,status,thread_id,request_id)
      VALUES($1,'','[]','pending',$2,$3) RETURNING ${messageFields}`,[question,threadId,requestId])).rows[0];
    await c.query('UPDATE chat_threads SET last_message_id=$2 WHERE id=$1',[threadId,turn.id]);
    return {turn,fresh:true};
  });
}
