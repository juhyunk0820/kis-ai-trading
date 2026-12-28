import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {db,transaction} from './db.ts';
import {mode,dataDir} from './config.ts';
import {marketClock} from './market-calendar.ts';
import {publicationReader} from './evaluation-store.ts';
import {oversightLines} from './oversight.ts';
import {goodCapture} from './ontology-plan.ts';
import {formula,verifiedOrderStatus} from './evaluation.ts';
import {fingerprint} from './quality-cases.ts';
import {GrantError} from './quality-grants.ts';
import type {EvaluationCapture} from './strategy.ts';

const minute=60000,day=1440*minute;
const date=(time:number)=>new Date(time).toISOString().slice(0,10);
type Slot={kind:'close'|'weekly';market:'KR'|'US'|'ALL';period:string;pass:number;at:Date;unknown?:boolean};
type Output={title:string;lines:string[];asOf:string;awaitingEvaluation?:boolean};
type Job=Slot & {id:string;generation:string;failures:number;checkpoint:Output|null;input_hash:string|null};
const readEvaluation=publicationReader(join(dataDir,'evaluations',mode),mode);

export function qualitySlots(from:Date,through:Date):Slot[]{
  const slots:Slot[]=[];
  const add=(s:Slot)=>{if(s.at>from&&s.at<=through)slots.push(s);};
  // Noon UTC denotes the same exchange date on both calendars. A US recheck
  // can fall on the next UTC day, while Monday 07:00 Seoul is Sunday UTC.
  for(let d=Math.floor(+from/day)*day-day;d<=+through+day;d+=day){
    const noon=new Date(d+12*60*minute);
    if(noon.getUTCDay()===1)add({kind:'weekly',market:'ALL',period:date(d-7*day),at:new Date(d-120*minute),pass:1});
    for(const market of ['KR','US'] as const){
      const session=marketClock(market,noon);
      if(session.phase==='unknown'){
        add({kind:'close',market,period:session.date,pass:1,at:noon,unknown:true});
      }else if(session.close){
        for(const [i,lag] of [30,360].entries())add({kind:'close',market,period:session.date,pass:i+1,
          at:new Date(Date.parse(session.close)+lag*minute)});
      }
    }
  }
  return slots.sort((a,b)=>+a.at-+b.at);
}

async function enqueue(now:Date){
  return transaction(async c=>{
    const {rows:[p]}=await c.query('SELECT * FROM ax_job_schedule WHERE mode=$1 FOR UPDATE',[mode]);
    if(!p?.enabled)return false;
    if(now<=p.checked_through)return true;
    const end=new Date(Math.min(+now,+p.checked_through+7*day));
    for(const slot of qualitySlots(p.checked_through,end)){
      await c.query(`INSERT INTO ax_jobs(id,mode,kind,market,period,pass,scheduled_at,status,reason)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
        [randomUUID(),mode,slot.kind,slot.market,slot.period,slot.pass,slot.at,
          slot.unknown?'waiting_data':'queued',slot.unknown?'거래 달력 확인 대기':null]);
    }
    await c.query('UPDATE ax_job_schedule SET checked_through=$2 WHERE mode=$1',[mode,end]);
    return true;
  });
}

async function weekly(period:string){
  const start=Date.parse(period+'T00:00:00+09:00');
  const {rows:[s]}=await db.query(`WITH calls AS (
      SELECT count(*) n,count(*) FILTER(WHERE NOT ok) failures,count(*) FILTER(WHERE cost_usd IS NULL) unknown,
        count(*) FILTER(WHERE role='supervisor') ax_calls,count(*) FILTER(WHERE role='report') report_calls,
        sum(cost_usd) cost,percentile_disc(.95) WITHIN GROUP(ORDER BY ms) p95
        FROM ai_calls WHERE at>=$1 AND at<$2
    ), prior AS (
      SELECT count(*) previous, count(*) FILTER(WHERE NOT ok) previous_failures
        FROM ai_calls WHERE at >= $1::timestamptz-interval '168 hours' AND at<$1
    ), attention AS (
      SELECT (SELECT trace_id FROM ai_calls WHERE at>=$1 AND at<$2 AND NOT ok AND trace_id IS NOT NULL ORDER BY at DESC LIMIT 1) failed_trace,
        (SELECT trace_id FROM ai_calls WHERE at>=$1 AND at<$2 AND trace_id IS NOT NULL ORDER BY ms DESC LIMIT 1) slow_trace,
        (SELECT trace_id FROM ax_claim_checks WHERE mode=$3 AND at>=$1 AND at<$2 AND trace_id IS NOT NULL
          AND cardinality(issues)>0 ORDER BY at DESC LIMIT 1) issue_trace,
        (SELECT max(created_at) FROM ax_eval_runs WHERE mode=$3 AND created_at<$1) last_review
    ), claims AS (
      SELECT count(*) checked,count(*) FILTER(WHERE cardinality(issues)>0) issues
        FROM ax_claim_checks WHERE mode=$3 AND at>=$1 AND at<$2
    ), comparison AS (
      SELECT count(*) tests,sum(cost_usd) trial_cost,count(*) FILTER(WHERE cost_usd IS NULL) trial_unknown
      FROM ai_cost_reservations WHERE mode=$3 AND scope='experiment' AND created_at>=$1 AND created_at<$2
    ), reviews AS (
      SELECT count(*) runs,count(*) FILTER(WHERE scenario IN ('model-ax','model-report')) comparisons
      FROM ax_eval_runs WHERE mode=$3 AND created_at>=$1 AND created_at<$2
    ), samples AS (
      SELECT count(*) samples,count(*) FILTER(WHERE result->>'pass'='true') passed
        FROM ax_eval_attempts a JOIN ax_eval_runs r ON r.id=a.run_id
        WHERE r.mode=$3 AND r.created_at>=$1 AND r.created_at<$2 AND r.scenario IN ('model-ax','model-report')
    ) SELECT * FROM calls,comparison,reviews,prior,attention,claims,samples`,[new Date(start),new Date(start+7*day),mode]);
  const refs=[['실패',s.failed_trace],['최장 지연',s.slow_trace],['근거 확인',s.issue_trace]]
    .filter(([,id])=>id).map(([label,id])=>label+' · trace:'+id);
  return {title:period+' 주간 AX 품질',
    lines:['운영 요청 '+s.n+'건 · 실패 '+s.failures+'건 · p95 '+(s.p95==null?'미측정':s.p95+'ms'),
      Number(s.n)&&Number(s.previous)?
        '전주 요청 '+s.previous+'건 · 실패 '+s.previous_failures+'건 · 요청 수 증감 '+(Number(s.n)-Number(s.previous))+'건':
        '전주 대비 산출 대기 · 두 주 모두 요청 표본 필요',
      'AX 요청 '+s.ax_calls+'건 · 보고서 요청 '+s.report_calls+'건 · 근거 검사 '+s.checked+'건 · 확인 필요 '+s.issues+'건',
      '운영 확인 비용 '+(s.cost??'—')+' USD · 미확정 '+s.unknown+'건',
      '실험 요청 '+s.tests+'건 · 확인 비용 '+(s.trial_cost??'—')+' USD · 미확정 '+s.trial_unknown+'건',
      Number(s.runs)?'평가 '+s.runs+'회 · 실제 모델 비교 '+s.comparisons+'회 · 합성 문항 통과 '+s.passed+'/'+s.samples:
        '이번 주 평가 미실행 · 이전 실행 '+(s.last_review?.toISOString()??'없음'),...refs]};
}

async function close(j:Job,now:Date){
  const {rows:[snapshot]}=await db.query(`WITH captured AS (
      SELECT event,encode(sha256(convert_to(event::text,'UTF8')),'hex') AS hash
      FROM evaluation_runs e JOIN worker_state w ON w.key=e.marker AND w.updated_at<=$3
      WHERE e.market=$1 AND e.trading_date=$2 AND e.recorded_at<=$3
    ) SELECT (SELECT event FROM captured) AS event,(SELECT hash FROM captured) AS hash,
    (SELECT jsonb_agg(jsonb_build_object('symbol',o.symbol,'id',o.id,'key',c.id,'q',o.quantity,'f',s.filled,'status',s.status,
        'side',o.side,'exchange',o.exchange,'price',o.price,'amount',s.filled_amount,'basis',s.cost_basis,
        'ref','observation:'||s.sequence,'receipt',s.has_receipt,
        'consistent',o.created_at>=c.created_at AND
          (o.market,o.trading_date,o.symbol,o.exchange,o.side,o.quantity,o.price)
          IS NOT DISTINCT FROM (c.market,c.trading_date,c.symbol,c.exchange,c.side,c.quantity,c.price)
        ) ORDER BY o.id)
      FROM orders o JOIN candidates c ON c.id=o.candidate_id
      LEFT JOIN LATERAL (SELECT filled,status,sequence,filled_amount,cost_basis,has_receipt FROM report_order_states
        WHERE order_id=o.id AND origin='app' AND observed_at BETWEEN o.created_at AND $3
        ORDER BY observed_at DESC,sequence DESC LIMIT 1) s ON true
      WHERE o.market=$1 AND o.trading_date=$2 AND o.created_at<=$3 AND c.origin='strategy' AND c.source='preopen') AS orders,
    (SELECT count(*) FROM order_proposals p JOIN candidates c ON p.candidate_id=c.id
      WHERE c.market=$1 AND c.trading_date=$2 AND c.source='preopen' AND p.status='pending' AND p.created_at<=$3) AS pending`,
    [j.market,j.period,now]);
  const raw=snapshot.event as EvaluationCapture|null;
  const event=goodCapture(raw,'plan-'+j.market+'-'+j.period)&&Date.parse(raw.decidedAt)<=+now?raw:null;
  const lines:string[]=[];
  const candidates=new Map(event?.inputs.filter(i=>i.candidateId).map(i=>[i.candidateId,i]));
  type CloseOrder={key:string;symbol:string;side:string;exchange:string;price:number;id:string;
    q:number;f:number|null;amount:number|null;basis:number|null;status:string|null;
    ref:string|null;consistent:boolean;receipt:boolean|null};
  const orders:CloseOrder[]=snapshot.orders??[];
  const attributed=new Map<string,CloseOrder>();
  if(event){
    const n=(kind:string)=>event.inputs.filter(i=>i.kind===kind).length;
    lines.push('매수 '+n('buy')+' · 매도 '+n('sell')+' · 종목 보류 '+n('hold')+' · 미선정 '+n('unselected'),
      '시장 보류 '+(['buy','sell'] as const).filter(side=>event.holdReasons[side]).length+
      ' · 구매력 차단 '+event.inputs.filter(i=>i.blocked&&i.blocked!=='risk').length+
      ' · 위험 차단 '+event.inputs.filter(i=>i.blocked==='risk').length+
      ' · 매수 중지 '+event.inputs.filter(i=>!i.blocked&&i.gate==='stopped').length+' · 승인 대기 '+snapshot.pending);
    for(const side of ['buy','sell'] as const)if(event.holdReasons[side])
      lines.push((side==='buy'?'매수':'매도')+' 보류 · '+event.holdReasons[side]);
    lines.push('장전 판단 · '+event.marker+(event.call?.traceId?' · trace:'+event.call.traceId:''));
  }else lines.push('장전 확정 기록 미확인 · 운용 데스크에서 후보 수집과 판단 상태 확인 필요');
  for(const o of orders){
    const i=candidates.get(o.key);
    if(o.consistent&&i&&i.symbol===o.symbol&&i.exchange===o.exchange&&i.side===o.side&&
      i.price===o.price&&i.effectiveQuantity===o.q)attributed.set(o.key,o);
    const pending=o.q-(o.f??0);
    const state=verifiedOrderStatus(o.status,o.receipt,o.q,o.f);
    const detail=!state?'접수·최종 상태 미확인':
      state==='not_sent'||state==='rejected'?'미전송 또는 거절':
      o.f+'/'+o.q+'주 체결'+(!pending?'':' · '+pending+'주 '+(o.status==='cancelled'?'취소 확인':'최종 상태 미확인'));
    lines.push(o.symbol+' · '+detail+' · order:'+o.id+(o.ref?' · '+o.ref:'')+(attributed.has(o.key)?'':' · 판단 연결 미확인'));
  }
  if(!snapshot.orders?.length)lines.push('장전 후보 연결 주문 없음');
  const published=await readEvaluation().catch(()=>null);
  const records=event&&published&&published.result.mode===mode&&published.result.formula===formula&&
      Date.parse(published.result.asOf)<=+now&&Date.parse(published.result.asOf)>=Date.parse(event.decidedAt)
    ?published.result.records.filter(r=>r.market===j.market&&r.day===j.period&&!r.legacy&&
      r.callId===event.call.callId&&r.traceId===event.call.traceId&&r.prompt===event.call.promptVersion&&
      r.strategyHash===event.strategyHash&&r.eventHash===snapshot.hash):[];
  // A new correction can have the same timestamp and filled quantity. A different
  // sequence or amount must wait for the evaluation covering that exact observation.
  const linked=event&&attributed.size===orders.length&&event.inputs.every(i=>{
    const r=records.find(d=>d.decisionRef==='decision:'+event.marker+':'+i.ref);
    if(!r||r.symbol!==i.symbol||r.kind!==i.kind||r.side!==i.side||r.executionState==='unlinked')return false;
    const o=i.candidateId?attributed.get(i.candidateId):undefined;
    if(!o)return !r.order?.quantity;
    const a=r.order;
    return a&&a.candidateId===o.key&&a.status===o.status&&a.quantity===o.q&&a.filled===o.f&&
      a.amount===o.amount&&a.basis===o.basis&&a.observationRef===o.ref&&a.receipt===(o.receipt===true);
  });
  if(!published||!linked)lines.push('해당 거래일 평가본 확인 대기');
  else{
    const levels=records.flatMap(r=>r.levels);
    lines.push('평가 '+published.revision.slice(0,10)+' · '+published.result.asOf+(published.stale?' · 이전 검증본':''),
      '평가일 대기 '+levels.filter(l=>l.state==='waiting').length+' · 시세 누락 '+levels.filter(l=>l.state.startsWith('missing')).length+
      ' · 달력 미확인 '+levels.filter(l=>l.state==='calendar').length+' · 판단 시각 미확인 '+levels.filter(l=>l.state==='unknown_time').length);
  }
  return {title:(j.market==='KR'?'국내':'미국')+' '+j.period+' 장 마감 점검',lines,
    awaitingEvaluation:Boolean(event?.inputs.length&&(!linked||published?.stale))};
}

async function take(now:Date){
  const {rows:[j]}=await db.query<Job>(`WITH picked AS (
    SELECT id FROM ax_jobs j WHERE mode=$1 AND scheduled_at<=$2
      AND EXISTS(SELECT 1 FROM ax_job_schedule s WHERE s.mode=j.mode AND enabled)
      AND ((status IN ('queued','waiting_data','retry_wait') AND (next_attempt IS NULL OR next_attempt <= $2))
        OR (status='running' AND lease_until<=$2))
    ORDER BY scheduled_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE ax_jobs SET generation=generation+1,status='running',attempts=attempts+1,
      lease_until=$2::timestamptz+interval '5 minutes',next_attempt=NULL,updated_at=now()
    WHERE id IN (SELECT id FROM picked)
    RETURNING id,kind,market,period::text,pass,scheduled_at AS at,generation,failures,checkpoint,input_hash`,[mode,now]);
  return j;
}
const hash=(v:Output)=>fingerprint([v.title,v.lines,v.asOf,!!v.awaitingEvaluation]);

async function finish(job:Job,output:Output,stamp:string){
  if(hash(output)!==stamp||!output.title||!output.lines.length||output.lines.some(x=>typeof x!=='string'))
    throw Error('invalid checkpoint');
  await transaction(async c=>{
    const policy=await c.query('SELECT enabled FROM ax_job_schedule WHERE mode=$1 FOR UPDATE',[mode]);
    const live=await c.query(`SELECT id FROM ax_jobs WHERE id=$1 AND generation=$2 AND status='running'
      AND input_hash=$3 FOR UPDATE`,[job.id,job.generation,stamp]);
    if(!live.rowCount||!policy.rows[0].enabled)return;
    const args=[mode,job.kind,job.market,job.period];
    const {rows:[old]}=await c.query(`SELECT * FROM ax_job_results WHERE mode=$1 AND kind=$2 AND market=$3 AND period=$4
      ORDER BY revision DESC LIMIT 1`,args);
    const digest=fingerprint([output.title,output.lines]);
    if(old?.content_hash!==digest && (!old||Date.parse(output.asOf)>=+old.as_of)){
      const revision=(old?.revision??0)+1;
      await c.query(`INSERT INTO ax_job_results(mode,kind,market,period,revision,job_id,content_hash,result,as_of)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[...args,revision,job.id,digest,{...output,revision},output.asOf]);
      // Store the notification in the same transaction as the verified result.
      await c.query(`INSERT INTO app_events(kind,title,body,dedupe) VALUES('ai.quality_check',$1,$2,$3)
        ON CONFLICT(dedupe) DO NOTHING`,[output.title,'자동 점검 '+revision+'판 · AI 운영에서 확인하세요.',
        ['check',...args,revision].join(':')]);
    }
    // A checked evaluation can be published just after our ledger snapshot.
    // Expose the ledger now, then retry only this non-monetary dependency.
    const at=Date.parse(output.asOf);
    const wait=output.awaitingEvaluation&&at<+job.at+(job.pass===1?330:1440)*minute;
    await c.query(`UPDATE ax_jobs SET status=$2,stage='published',updated_at=now(),reason=$3,failures=0,
      next_attempt=$4,lease_until=NULL,checkpoint=CASE WHEN $5 THEN NULL ELSE checkpoint END,
      input_hash=CASE WHEN $5 THEN NULL ELSE input_hash END WHERE id=$1`,
      [job.id,wait?'waiting_data':'published',wait?'원장 점검 완료 · 검증된 평가본 대기':null,
        wait?new Date(at+15*minute):null,!!wait]);
  });
}

async function processJob(job:Job,now:Date){
  const args=[job.id,job.generation];
  if(job.market!=='ALL'){
    const session=marketClock(job.market,new Date(job.period+'T12:00:00Z'));
    if(session.phase==='unknown'||!session.close){
      const waiting=session.phase==='unknown';
      await db.query(`UPDATE ax_jobs SET status=$3,reason=$4,next_attempt=$5,updated_at=now()
        WHERE id=$1 AND generation=$2`,[...args,waiting?'waiting_data':'skipped',waiting?'거래 달력 확인 대기':'휴장',
        waiting?new Date(+now+60*minute):null]);
      return;
    }
    const at=new Date(Date.parse(session.close)+(job.pass===1?30:360)*minute);
    if(job.at.getTime()!==+at){
      // An unresolved trading calendar may later supply an early close.
      if(job.pass===1)await db.query(`INSERT INTO ax_jobs(id,mode,kind,market,period,pass,scheduled_at)
        VALUES($1,$2,'close',$3,$4,2,$5) ON CONFLICT DO NOTHING`,
        [randomUUID(),mode,job.market,job.period,new Date(Date.parse(session.close)+360*minute)]);
      await db.query(`UPDATE ax_jobs SET scheduled_at=$3,status='queued',reason=NULL,
        checkpoint=NULL,input_hash=NULL WHERE id=$1 AND generation=$2`,[...args,at]);
      return;
    }
  }
  if(job.checkpoint&&job.input_hash)return finish(job,job.checkpoint,job.input_hash);
  const output={...await (job.kind==='close'?close(job,now):weekly(job.period)),asOf:now.toISOString()};
  output.lines.push(...await oversightLines(job,now));
  const stamp=hash(output);
  const saved=await db.query(`UPDATE ax_jobs SET stage='summarized',checkpoint=$3,input_hash=$4,updated_at=now()
    WHERE id=$1 AND generation=$2 AND status='running'`,[...args,output,stamp]);
  if(saved.rowCount)await finish(job,output,stamp);
}

export async function tickQualityJobs(now:Date){
  if(mode==='live'||!await enqueue(now))return;
  for(let i=0;i<8;i++){
    const job=await take(now);
    if(!job)break;
    try {await processJob(job,now);}
    catch {
      const delay=[1,5,15][job.failures];
      await db.query(`UPDATE ax_jobs SET failures=failures+1,status=$3,next_attempt=$4,reason=$5,
        updated_at=now(),lease_until=NULL WHERE id=$1 AND generation=$2 AND status='running'`,
        [job.id,job.generation,delay?'retry_wait':'failed',delay?new Date(+now+delay*minute):null,
          delay?'자료 대사 또는 저장 실패 · 재시도 대기':'재시도 소진 · 확인 후 재개']);
    }
  }
}

export async function jobState(){
  const {rows:[schedule]}=await db.query('SELECT enabled,revision FROM ax_job_schedule WHERE mode=$1',[mode]);
  const {rows:jobs}=await db.query(`SELECT j.id,j.kind,j.market,j.period::text,j.pass,j.status,j.stage,j.reason,j.attempts,
    j.scheduled_at AS "scheduledAt",j.updated_at AS "updatedAt",j.next_attempt AS "nextAttempt",
    j.status IN ('failed','waiting_data','retry_wait') AS "canResume",j.status='published' AS "canRecheck",r.result
    FROM ax_jobs j LEFT JOIN LATERAL (SELECT result FROM ax_job_results x WHERE x.mode=j.mode AND x.kind=j.kind
      AND x.market=j.market AND x.period=j.period AND x.as_of<=COALESCE((j.checkpoint->>'asOf')::timestamptz,'infinity')
      ORDER BY revision DESC LIMIT 1) r ON true WHERE j.mode=$1 ORDER BY j.scheduled_at DESC LIMIT 80`,[mode]);
  return {...schedule,enabled:mode!=='live'&&Boolean(schedule?.enabled),jobs};
}

export async function updateJob(data:Record<string,unknown>){
  if(mode==='live')throw new GrantError(403,'실전 계좌에서는 자동 점검을 변경할 수 없습니다.');
  await transaction(async c=>{
    const {rows:[policy]}=await c.query('SELECT * FROM ax_job_schedule WHERE mode=$1 FOR UPDATE',[mode]);
    if(data.action==='schedule'&&typeof data.enabled==='boolean'){
      if(policy.revision!==data.expectedRevision)throw new GrantError(409,'일정이 변경됐습니다.');
      if(policy.enabled===data.enabled)return;
      await c.query(`UPDATE ax_job_schedule SET enabled=$2,revision=revision+1,checked_through=clock_timestamp() WHERE mode=$1`,
        [mode,data.enabled]);
      if(!data.enabled)await c.query(`UPDATE ax_jobs SET generation=generation+1,status='queued',lease_until=NULL
        WHERE mode=$1 AND status='running'`,[mode]);
      return;
    }
    if(!policy.enabled)throw new GrantError(409,'일정이 중지됐습니다.');
    if((data.action!=='resume'&&data.action!=='recheck')||typeof data.id!=='string')throw new GrantError(422,'점검 항목을 확인하세요.');
    const recheck=data.action==='recheck';
    const changed=await c.query(`UPDATE ax_jobs SET status='queued',generation=generation+1,reason=NULL,
      next_attempt=NULL,failures=0,updated_at=now(),stage=CASE WHEN $4 THEN 'queued' ELSE stage END,
      checkpoint=CASE WHEN $4 THEN NULL ELSE checkpoint END,input_hash=CASE WHEN $4 THEN NULL ELSE input_hash END
      WHERE mode=$1 AND id::text=$2 AND status=ANY($3::text[])`,
      [mode,data.id,recheck?['published']:['failed','waiting_data','retry_wait'],recheck]);
    if(!changed.rowCount)throw new GrantError(409,'이미 처리 중이거나 재개할 수 없습니다.');
  });
  return jobState();
}
