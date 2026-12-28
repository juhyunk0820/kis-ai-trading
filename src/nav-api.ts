import type {Pool} from 'pg';
import {mode} from './config.ts';
import {atomic} from './db.ts';
import {loadPortfolio} from './evaluation-nav.ts';
import {reviewedPeriod} from './evaluation-portfolio.ts';
import {parseReview,StatementError,type Review} from './nav-review.ts';
import {navTemplate,parseBatch,StaleReview} from './nav-batch.ts';
import {bindScope,ScopeError,validDay,type Reader} from './ontology.ts';

const fail=(status:number,error:string)=>({status,body:{error}});
const stale=()=>fail(409,'계좌 평가 또는 명세가 변경되었습니다. 다시 조회한 뒤 확인하세요.');
const time=async(c:Reader)=>(await c.query("SELECT clock_timestamp()::text AS stamp")).rows[0].stamp as string;

async function revisions(c:Reader,scope:string,day:string,asOf:string) {
  return (await c.query<{at:string;start:string|null;revision:number;reviewedAt:Date;statement:Omit<Review,'revision'|'reviewedAt'>}>(`
    SELECT revision,reviewed_at AS "reviewedAt",statement,
      to_char(previous_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS start,
      to_char(valuation_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
    FROM daily_nav_reviews WHERE scope=$1 AND day=$2 AND reviewed_at<=$3 ORDER BY revision DESC`,
    [scope,day,asOf])).rows;
}

// Throw on any conflict so even a failure on the last row undoes the whole batch.
async function saveReview(c:Reader,scope:string,day:string,revision:number,at:string,
  previousAt:string|null,statement:ReturnType<typeof parseReview>) {
  const inserted=await c.query(`INSERT INTO daily_nav_reviews(scope,day,revision,valuation_at,statement,previous_at)
    SELECT $1,$2,$3,$4,$5,$6 WHERE $4::timestamptz=(SELECT max(as_of) FROM valuations
      WHERE as_of < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Seoul'))
    AND $6::timestamptz IS NOT DISTINCT FROM (SELECT max(as_of) FROM valuations
      WHERE as_of < ($2::date::timestamp AT TIME ZONE 'Asia/Seoul'))
    ON CONFLICT DO NOTHING`,[scope,day,revision,at,statement,previousAt]);
  if (!inserted.rowCount) throw new StaleReview();
  await c.query("INSERT INTO activity(action,detail) VALUES('nav.reviewed',$1)",[day+' #'+revision]);
}

/** The server is the only writer. Never copy an attestation into broker valuations,
 * the mandate, external cash ledger, prompts or a public dashboard. */
export async function navApi(pool:Pool,owner:boolean,method:string,queryDay:string|null,body:unknown,batch=false) {
  if(!owner||mode!=='paper')return fail(403,'모의계좌 오너만 명세를 확인할 수 있습니다.');
  if(method!=='GET'&&method!=='POST')return fail(405,'조회 또는 명세 확인만 가능합니다.');
  const saving=method==='POST';
  const data=(body&&typeof body==='object'&&!Array.isArray(body)?body:{}) as Record<string,unknown>;
  const requested=saving&&!batch?data.day:queryDay;
  if((requested!==null||saving)&&(typeof requested!=='string'||!validDay(requested)||requested.startsWith('0000')))
    return fail(400,'유효한 한국 날짜를 입력하세요.');
  if(saving&&!batch&&(data.confirmed!==true||!Number.isSafeInteger(data.expectedRevision)||typeof data.valuationAt!=='string'))
    return fail(400,'명세와 평가 시각을 확인하고 저장하세요.');
  try{
    return await atomic(pool,async c=>{
      // Serialize corrections before reading the revision. No lock on the broker
      // or trading worker. Late valuations invalidate the old statement by time.
      if(saving)await c.query('SELECT pg_advisory_xact_lock(4172519)');
      const scope=await bindScope(c);
      const cutoff=await time(c);
      const days=await loadPortfolio(c,cutoff,scope,true);
      const day=typeof requested==='string'?requested:days.at(-1)?.day??null;
      if (batch) {
        const {rows}=await c.query<{day:string}>(`SELECT DISTINCT day::text FROM daily_nav_reviews
          WHERE scope=$1 AND day BETWEEN $2::date-30 AND $2::date`,[scope,day]);
        const template=navTemplate(days,scope,day,new Set(rows.map(r=>r.day)));
        if (!saving) return {status:200,body:template};
        const updates=parseBatch(data,days,template);
        for (const row of updates) await saveReview(c,scope,row.day,1,row.valuationAt,row.previousAt,row.statement);
        return {status:200,body:{saved:updates.length}};
      }
      const selected=days.find(d=>d.day===day);
      const previous=day?days.findLast(d=>d.day<day)?.day??null:null;
      const next=day?days.find(d=>d.day>day)?.day??null:null;
      if(!selected||!day)return saving?stale():{status:200,body:{day,previous,next,valuation:null,revision:0,history:[],period:null}};
      let history=await revisions(c,scope,day,cutoff);
      const at=selected.valuationAt!;
      const previousAt=days.find(d=>d.day===previous)?.valuationAt??null;
      let asOf=cutoff;
      if(saving){
        if(data.expectedRevision!==(history[0]?.revision??0)||data.valuationAt!==at||
           (data.previousAt??null)!==previousAt)return stale();
        const statement=parseReview(data,selected);
        const revision=(history[0]?.revision??0)+1;
        await saveReview(c,scope,day,revision,at,previousAt,statement);
        asOf=await time(c);
        history=await revisions(c,scope,day,asOf);
      }
      const reviewed=(await loadPortfolio(c,asOf,scope)).filter(d=>d.day<=day);
      const period=reviewedPeriod(reviewed);
      return {status:200,body:{
        day,previous,next,revision:history[0]?.revision??0,
        valuation:{at,previousAt,navKrw:selected.navKrw,usdExposure:selected.usdExposure,fx:selected.fx},
        history:history.filter(h=>h.at===at&&h.start===previousAt).map(h=>({...h.statement,revision:h.revision,reviewedAt:h.reviewedAt.toISOString()})),
        period,
      }};
    });
  } catch(e){
    if(e instanceof StaleReview)return stale();
    if(e instanceof StatementError)return fail(422,e.message);
    if(e instanceof ScopeError)return fail(409,e.message);
    throw e;
  }
}
