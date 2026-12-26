import { db, transaction } from './db.ts';
import { credentials, mode } from './config.ts';
import { makeReport, scheduledReports } from './ax.ts';
import {workChatOrders} from './chat-actions.ts';
import {orderLabels} from './chat-batch.ts';
import {refreshChatReports,enrichChatReport,budgetPause} from './chat-report.ts';
import { buildDailyReport } from './daily-report.ts';
import { marketClock } from './market-calendar.ts';
import { setState } from './market-data.ts';
import { ModelRequestError } from './model.ts';
import type { ModelKey } from './model.ts';
import { reportSlotsBetween, type DailyReportKind } from './report-schedule.ts';
import { allowsReport, readReportPolicy } from './report-policy.ts';

type Job = { id: string; kind: DailyReportKind; day: string; at: Date; failures: number };
const jobFields = 'j.id,j.kind,j.period_date::text AS day,j.scheduled_for AS at,j.failures';
const safeReason = (error: unknown) => error instanceof ModelRequestError ? error.message : '보고서 자료 또는 생성 결과 확인 대기';

export async function enqueueTradingDayReports(now: Date) {
  await transaction(async c => {
    const policy = await readReportPolicy(c, true);
    const row = (await c.query('SELECT checked_through FROM report_schedule_cursor WHERE singleton FOR UPDATE')).rows[0];
    const from: Date = row.checked_through;
    if (now <= from) return;
    // Bound each recovery transaction while preserving all missed days after installation.
    const through = new Date(Math.min(now.getTime(), from.getTime() + 31 * 86_400_000));
    for (const s of reportSlotsBetween(from, through)) {
      if (!allowsReport(policy, s.at)) continue;
      await c.query('INSERT INTO daily_report_jobs(id,kind,period_date,scheduled_for) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [s.id,s.kind,s.day,s.at]);
    }
    await c.query('UPDATE report_schedule_cursor SET checked_through=$1 WHERE singleton',[through]);
  });
}

async function retry(job: Job, error: unknown) {
  const pause=budgetPause(error);
  if(pause){
    await db.query('UPDATE daily_report_jobs SET last_error=$2,next_attempt=$3 WHERE id=$1',
      [job.id,pause.message,pause.nextAttempt]);
    return;
  }
  const seconds = error instanceof ModelRequestError ? error.retrySeconds : Math.min(900, 60 * (job.failures + 1));
  await db.query(`UPDATE daily_report_jobs SET failures=failures+1,last_error=$2,
    next_attempt=clock_timestamp()+make_interval(secs=>$3) WHERE id=$1`,[job.id,safeReason(error),seconds]);
}

// These functions run under separate database locks: slow model calls cannot delay the base publication or orders.
export async function publishDueReports(now: Date, changed: () => void) {
  await enqueueTradingDayReports(now);
  const {rows} = await db.query<Job>(`SELECT ${jobFields} FROM daily_report_jobs j LEFT JOIN reports r ON r.id=j.id
    CROSS JOIN report_policy p WHERE p.enabled AND (p.resume_after IS NULL OR j.scheduled_for>p.resume_after)
    AND r.id IS NULL AND j.next_attempt <= now() ORDER BY j.scheduled_for,j.kind LIMIT 12`);
  for (const job of rows) {
    try {
      const r = await buildDailyReport(job.kind,job.day,job.at,mode,null);
      await transaction(async c => {
        if (!allowsReport(await readReportPolicy(c, true), job.at)) return;
        await c.query(`INSERT INTO reports(id,kind,period_date,scheduled_for,title,body,sources,as_of,analysis_status)
          VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp(),$8) ON CONFLICT(id) DO NOTHING`,
          [job.id,job.kind,job.day,job.at,r.title,r.body,JSON.stringify(r.sources),mode==='fixture'?'ready':'pending']);
        await c.query('UPDATE daily_report_jobs SET failures=0,last_error=NULL,next_attempt=now() WHERE id=$1',[job.id]);
      });
    } catch(error) { await retry(job,error); }
    changed();
  }
}

export async function enrichNextReport(key: ModelKey, changed: () => void) {
  const {rows:[job]} = await db.query<Job>(`SELECT ${jobFields} FROM daily_report_jobs j JOIN reports r ON r.id=j.id
    CROSS JOIN report_policy p WHERE p.enabled AND (p.resume_after IS NULL OR j.scheduled_for>p.resume_after)
    AND r.analysis_status='pending' AND j.next_attempt<=now() ORDER BY j.scheduled_for,j.kind LIMIT 1`);
  if (!job) return;
  try {
    const policy = await readReportPolicy();
    if (!allowsReport(policy, job.at)) return;
    const r = await buildDailyReport(job.kind,job.day,job.at,mode,key,policy.prompts[job.kind]);
    await transaction(async c => {
      if (!allowsReport(await readReportPolicy(c, true), job.at)) return;
      await c.query("UPDATE reports SET body=$2,sources=$3,analysis_status='ready' WHERE id=$1 AND analysis_status='pending'",
        [job.id,r.body,JSON.stringify(r.sources)]);
      await c.query('UPDATE daily_report_jobs SET last_error=NULL,failures=0 WHERE id=$1',[job.id]);
    });
  } catch(error) { await retry(job,error); throw error; }
  finally { changed(); }
}

async function withLock(lock: number, action: () => Promise<void>) {
  const c = await db.connect();
  // Never pool a session whose advisory lock release could not be confirmed.
  let destroy = false;
  try {
    if (!(await c.query('SELECT pg_try_advisory_lock($1) AS acquired',[lock])).rows[0].acquired) return;
    try { await action(); }
    finally { await c.query('SELECT pg_advisory_unlock($1)',[lock]); }
  } catch (e) { destroy = true; throw e; }
  finally { c.release(destroy); }
}

function periodic(interval: number, work: () => Promise<void>) {
  let stopped = false, active: Promise<void> | undefined, timer: NodeJS.Timeout;
  function start(delay: number) {
    timer = setTimeout(() => {
      active = work().catch(() => console.error('보고서 작업 재시도 대기')).finally(() => {
        if (!stopped) start(interval);
      });
    }, delay);
  }
  start(0);
  return async () => { stopped=true; clearTimeout(timer); await active; };
}

export function startReportWorker(changed: () => void) {
  let modelRetry = 0, legacyRetry = 0;
  const stopPublish = periodic(10_000, () => withLock(4172520, () => publishDueReports(new Date(),changed)));
  const stopChat = periodic(3_000, async ()=>{
    if (await workChatOrders()) changed();
    await withLock(4172527,async()=>{if (await refreshChatReports(orderLabels)) changed();});
  });
  const stopAnalysis = periodic(15_000, async () => {
    if (Date.now()<modelRetry) return;
    await withLock(4172521, async () => {
      const now = new Date();
      const key = (await credentials()).openai;
      if (mode!=='fixture'&&!key) return;
      try {
        if (key) await enrichNextReport(key,changed);
        if (await enrichChatReport(orderLabels,now)) changed();
        if (now.getTime() < legacyRetry) return;
        legacyRetry = now.getTime()+60_000;
        await scheduledReports(now);
        if (mode!=='fixture') {
          for (const market of ['KR','US'] as const) {
            const s=marketClock(market,now);
            if (s.phase==='post' && s.close) {
              await makeReport('R-CLOSE-'+market+'-'+s.date,market+' '+s.date+' 마감 일지', {kind:'market_close',at:new Date(s.close)});
            }
          }
        }
        await setState('report-model',{ok:true,message:'보고서 작업 정상'}); changed();
      } catch(error) {
        const pause=budgetPause(error);
        modelRetry=pause?.until??Date.now()+1000*(error instanceof ModelRequestError?error.retrySeconds:60);
        await setState('report-model',{ok:false,message:pause?.message??safeReason(error),nextAttempt:new Date(modelRetry).toISOString()});
        changed();
      }
    });
  });
  return async () => { await Promise.all([stopPublish(),stopAnalysis(),stopChat()]); };
}
