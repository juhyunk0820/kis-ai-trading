import type pg from 'pg';
import { db } from './db.ts';
import { credentials, mode, secAgentOf } from './config.ts';
import { seedFixture } from './fixture.ts';
import { ModelRequestError } from './model.ts';
import { budgetPause } from './chat-report.ts';
import { collectHeadlines } from './headlines.ts';
import { createSbhPoller } from './sbh-news.ts';
import { MarketFeed } from './feed.ts';
import { KisClient } from './kis/client.ts';
import {closedHistoryRange,collectPaperHistory,quietHistoryWindow} from './kis/accounting-store.ts';
import { setState } from './market-data.ts';
import { isPlanningWindow, marketClock } from './market-calendar.ts';
import { tradeSession, reconcile } from './execution.ts';
import { expireSignals, generateSignals, scoreSignals } from './signals.ts';
import { expireIntents } from './adoption.ts';
import { checkWatchAlerts } from './watchlist.ts';
import { computeBreadth } from './market-temperature.ts';
import { routeIntents } from './intent-router.ts';
import { refreshScorecards } from './scorecards.ts';
import { weeklyReview } from './weekly-review.ts';
import { planSession,refreshUsPower } from './strategy.ts';
import { collectDisclosures } from './dart.ts';
import { financialCollector } from './financial-backfill.ts';
import { collectGurus, mapCusips } from './gurus.ts';
import { backfillTick, refreshIndices, reportProgress } from './history.ts';
import { scanSignals } from './market-signals.ts';
import { recommendTick } from './recommend.ts';
import { storageTick } from './backup.ts';
import { indexTick } from './knowledge.ts';
import { ObjectStore, r2Config } from './object-store.ts';

let current: KisClient | null = null;
let manualPower:Promise<void>|null=null;
let usPlan:Promise<void>|null=null;
let nextManual=0;
let stopping=false;
export function requestUsPower(changed:()=>void){
  const gateway=current;
  if(stopping||mode!=='paper'||!gateway||manualPower||usPlan||Date.now()<nextManual)return false;
  nextManual=Date.now()+60_000;
  manualPower=refreshUsPower(gateway,()=>!stopping&&current===gateway&&!usPlan,changed)
    .then(()=>{},()=>{console.error('미국 구매력 조회 중단 또는 재시도 대기');})
    .finally(()=>{manualPower=null;changed();});
  return true;
}
export function currentBroker() {
  return current;
}
export async function startWorker(changed: () => void) {
  stopping=false;
  let usCompleted='';
  if (mode === 'fixture') await seedFixture();
  const sbh = createSbhPoller();
  let leader: pg.PoolClient | null = null;
  let feed: MarketFeed | null = null;
  let closed = false, loaded = '';
  const planRetry = new Map<string, number>();
  const skippedPlan = new Map<string, string>();
  const observations = new Map<string, string>();
  async function observe(key: string, value: Record<string, unknown>) {
    const fingerprint = JSON.stringify(value);
    if (observations.get(key) === fingerprint) return;
    try {
      await setState(key, value);
      observations.set(key, fingerprint);
      if (key.startsWith('execution-') || key.startsWith('decision-') || key.startsWith('trading-')) changed();
    } catch {
      // An unavailable status display must not interrupt an order or change its retry policy.
      console.error('자동매매 상태 기록 대기');
    }
  }
  let timer: NodeJS.Timeout | undefined, working: Promise<void> | undefined;
  let guruRun: Promise<void> | null = null;
  const collectFinancials = financialCollector(db, observe);
  let financialRun: Promise<void> | null = null;
  let financialStop: AbortController | undefined;
  let storageRun: Promise<void> | null = null, kbRun: Promise<void> | null = null, kbNext = 0;
  let embedResume = 0;
  function lost() {
    financialStop?.abort();
    leader = null;
    void feed?.stop();
    current = null;
    feed = null;
    loaded = '';
    observations.clear();
  }
  async function tick() {
    if (!leader) {
      const c = await db.connect();
      // Recover skipped sessions once per leadership change, without adding a DB
      // round trip to each trading tick. A restart must not reopen a skipped plan.
      const lock = await c.query(`SELECT pg_try_advisory_lock(4172510) AS ok,
        (SELECT jsonb_object_agg(key,value->>'day') FROM worker_state
         WHERE key IN ('decision-KR','decision-US') AND value->>'budgetBlocked'='true') AS skipped`);
      if (!lock.rows[0].ok) {
        c.release();
        return;
      }
      leader = c;
      for (const market of ['KR','US']) {
        const day=lock.rows[0].skipped?.['decision-'+market];
        if(typeof day==='string')skippedPlan.set(market,day);
      }
      c.once('error', () => {
        lost();
        c.release(true);
      });
    }
    const owner = leader;
    const now = new Date();
    if (mode === 'fixture') return;
    sbh.tick();
    const secrets = await credentials();
    if(closed||leader!==owner)return;
    // Financial downloads use neither broker nor trading connections.
    if (mode === 'paper' && !closed && leader === owner && !financialRun) {
      financialStop = new AbortController();
      financialRun = collectFinancials({ mode, dartKey: secrets.dart?.apiKey, secAgent: secAgentOf(secrets) },financialStop.signal)
        .catch(() => { console.error('재무 수집 상태 기록 대기'); })
        .finally(() => { financialRun = null; });
    }
    // 저장소 관리(디스크 여유, R2 백업·정리, 오래된 본문 옮기기) runs beside the trading work and needs no KIS key.
    if (!storageRun) {
      const r2 = r2Config(secrets.r2);
      storageRun = storageTick(r2 ? new ObjectStore(r2) : null, now).catch(() => { console.error('저장소 관리 재시도 대기'); })
        .finally(() => { storageRun = null; });
    }
    // 지식 저장소: new reports, news, disclosures, journal and AX turns every 30 minutes; embeddings need the OpenAI key.
    if (!kbRun && Date.now() >= kbNext) {
      kbNext = Date.now() + 30 * 60_000;
      const keywordsOnly=Date.now()<embedResume;
      kbRun = indexTick(keywordsOnly?null:secrets.openai??null).then(async r=>{
        if(r.behind)kbNext=Date.now()+60_000;
        if(keywordsOnly)kbNext=Math.min(kbNext,embedResume);
        else if(embedResume&&secrets.openai){
          embedResume=0;
          await observe('knowledge-budget',{ok:true,message:'임베딩 예산 대기 해제'});
        }
      }).catch(async error=>{
        const pause=budgetPause(error);
        if(!pause){kbNext=Date.now()+5*60_000;console.error('지식 저장소 색인 재시도 대기');return;}
        // Continue keyword indexing without retrying the paid embedding task.
        embedResume=pause.until;
        kbNext=Math.min(Date.now()+60_000,embedResume);
        await observe('knowledge-budget',{ok:false,message:pause.message,nextAttempt:pause.nextAttempt});
      })
        .finally(() => { kbRun = null; });
    }
    if (!secrets.kis) {
      if(feed){
        const previous=feed;
        current=null;
        feed=null;
        loaded='';
        await previous.stop();
      }
      await setState('worker', { ok: true, message: 'KIS 자격 등록 대기' });
      return;
    }
    const id = JSON.stringify(secrets.kis);
    if (id !== loaded) {
      await feed?.stop();
      if(closed||leader!==owner)return;
      current = new KisClient(mode, secrets.kis);
      feed = new MarketFeed(current, changed);
      feed.start();
      loaded = id;
    }
    const gateway = current!,
      data = feed!;
    const controls = (await db.query('SELECT running,live_enabled,halted FROM settings')).rows[0];
    for (const market of ['KR', 'US'] as const) {
      if (closed || leader !== owner) return;
      const session = marketClock(market, now);
      if (controls.running && skippedPlan.get(market)!==session.date && isPlanningWindow(session, now, mode === 'paper') &&
          (planRetry.get(market) ?? 0) <= Date.now()) {
        const decide=async()=>{
          try {
            if (secrets.openai) {
              const plan = await planSession(secrets.openai, market, session.date,fetch,gateway,
                ()=>!closed && leader===owner && current===gateway,changed);
              if (plan && 'waiting' in plan) {
                await observe('decision-' + market, {day:session.date, ok:false, message:plan.waiting});
              } else {
                if(market==='US' && (plan || (await db.query('SELECT 1 FROM worker_state WHERE key=$1',['plan-US-'+session.date])).rowCount))
                  usCompleted=session.date;
                if(plan)await observe('trading-' + market, {ok:true, message:(session.phase === 'pre' ? '장전' : '개장 후 복구') +
                  ' 판단 완료 · 선정 ' + plan.picks + '건', day:session.date});
              }
            } else {
              await observe('decision-' + market, {day:session.date, ok:false, message:'OpenAI 모델과 키 등록 대기'});
            }
          } catch (error) {
            const pause=budgetPause(error);
            if(pause)skippedPlan.set(market,session.date);
            planRetry.set(market,pause?.until??Date.now()+1000*(error instanceof ModelRequestError?error.retrySeconds:30));
            const message=pause?pause.message+' · 해당 거래일의 장전 판단 생략, 소급 주문 없음':
              error instanceof ModelRequestError ? error.message : 'AI 판단 결과 확인 대기';
            const state={day:session.date,ok:false,stage:'decision',message,...(pause?{budgetBlocked:true,nextAttempt:pause.nextAttempt}:{})};
            await observe('decision-' + market, state);
            await observe('trading-' + market, state);
          }
        };
        // Sequential KIS reads may take minutes. Do not block reconciliation,
        // account refresh or owner orders while a US shortlist is checked.
        if(market==='US'&&mode==='paper'){
          if(!usPlan&&usCompleted!==session.date)usPlan=decide().finally(()=>{usPlan=null;});
        }else await decide();
      }
      if (closed || leader !== owner) return;
      // Adopted strategies' intents become candidates on their trading day, before the session sends them.
      try {
        const routed = await routeIntents(market, now);
        if (routed && routed.routed + routed.proposed + routed.held > 0) await observe('intents-' + market, { day: session.date, ok: true, ...routed });
      } catch (error) {
        await observe('intents-' + market, { day: session.date, ok: false, message: error instanceof Error ? error.message : String(error) });
      }
      let stage: 'reconcile' | 'execution' = 'reconcile';
      try {
        // Directed orders (adopted signals, accepted proposals) still go out while only 자율 주문 is paused; 비상 정지 stops all.
        if (session.phase === 'open' && !controls.halted) {
          await reconcile(gateway, market, session.date, changed);
          if (!closed && leader === owner) {
            stage = 'execution';
            const holds = await tradeSession(gateway, mode, market, session.date, undefined, changed);
            await observe('execution-' + market, { day: session.date, ok: true, holds });
          }
        }
        if (controls.halted || session.phase !== 'open') {
          await data.task('reconcile-' + market, 120_000, async () => {
            if (
              session.open ||
              (
                await db.query(
                  "SELECT 1 FROM orders WHERE market=$1 AND status IN ('sending','uncertain','open','partial','unknown') LIMIT 1",
                  [market],
                )
              ).rowCount
            )
              await reconcile(gateway, market, session.date, changed);
          });
        }
      } catch {
        const message = stage === 'reconcile' ? 'KIS 주문·체결 대사 자료 확인 대기' : '주문 전 검사·전송 결과 확인 대기';
        const state = {ok:false, day:session.date, stage, message};
        await observe('execution-' + market, state);
        await observe('trading-' + market, state);
      }
    }
    if (closed || leader !== owner) return;
    await data.tick(now);
    // Paper history only: re-read the last two closed sessions once per
    // quiet window to catch late broker corrections. Never retry in a hot loop.
    if(mode==='paper'&&!usPlan&&!manualPower)for(const market of ['KR','US'] as const){
      if(closed||leader!==owner||current!==gateway)return;
      const name='accounting-backfill-'+market;
      if((data.next.get(name)??0)>Date.now())continue;
      const range=closedHistoryRange(market,new Date());
      if(!range)continue;
      await data.task(name,12*3600_000,async()=>{
        const active=()=>!closed&&!stopping&&leader===owner&&current===gateway&&!usPlan&&!manualPower&&quietHistoryWindow(new Date());
        const result=await collectPaperHistory(db,gateway,market,range.from,range.to,active);
        if(!result.complete)throw new Error('주문 증빙 대사 보류');
      },3600_000).catch(()=>{});
    }
    // 과거 일봉 채우기: one KIS call per turn while a market is closed; index bars after each close.
    await data.task('history-backfill', 2_500, async () => { await backfillTick(data.client, now); });
    await data.task('index-history', 6 * 3600_000, () => refreshIndices(data.client, now));
    await data.task('history-progress', 10 * 60_000, () => reportProgress(now));
    // 시장 신호: recomputed for instruments whose stored daily history changed, outside each market's session.
    await data.task('market-signals', 5 * 60_000, async () => {
      for (const market of ['KR', 'US'] as const) if (marketClock(market, now).phase !== 'open') await scanSignals(market, now);
    });
    // 시장 온도계: market breadth from stored daily bars, recomputed while the market is closed.
    await data.task('market-temperature', 6 * 3600_000, async () => {
      for (const market of ['KR', 'US'] as const) if (marketClock(market, now).phase !== 'open') await computeBreadth(market, now);
    });
    // 관심종목 알림: close-based checks against the last settled session, after that session's bars and signals are stored.
    await data.task('watch-alerts', 10 * 60_000, async () => {
      for (const market of ['KR', 'US'] as const) if (marketClock(market, now).phase !== 'open') await checkWatchAlerts(market, now);
    });
    // 추천 전략: weekly basket tests of signal + exit combinations; promotes and demotes recommendations.
    await data.task('recommend', 3 * 3600_000, () => recommendTick(now));
    await data.task('headlines', 2 * 3600_000, collectHeadlines);
    const dartKey = secrets.dart?.apiKey;
    if (typeof dartKey === 'string' && /^[0-9A-Za-z]{40}$/.test(dartKey))
      await data.task('disclosures', 30 * 60_000, () => collectDisclosures(dartKey));
    // 13F filings arrive quarterly; stored filings are skipped, so a 12-hour check is light.
    // It runs beside the tick so large fund filings never delay order work.
    const secAgent = secAgentOf(secrets);
    if (secAgent && !guruRun) guruRun = data.task('gurus', 12 * 3600_000, async () => {
      await collectGurus(db, secAgent);
      await mapCusips(db).catch(() => 0);
    }).finally(() => { guruRun = null; });
    // Signals read closed daily bars, so they are computed outside the regular session.
    await data.task('signals', 30 * 60_000, async () => {
      await expireSignals(db);
      await expireIntents(db, now);
      for (const market of ['KR', 'US'] as const) if (marketClock(market, now).phase !== 'open') await generateSignals(db, market, now);
      await scoreSignals(db);
      await refreshScorecards(db, now.toISOString().slice(0, 10));
    });
    // 주간 리뷰 after the week's last close; proposals wait for the owner's approval.
    await data.task('weekly-review', 60 * 60_000, async () => {
      for (const market of ['KR', 'US'] as const) await weeklyReview(db, market, now, { key: secrets.openai ?? null, simulated: false });
    });
    await setState('worker', { ok: true, message: '서버 작업 실행 중' });
    changed();
  }
  function schedule(ms: number) {
    if (closed) return;
    timer = setTimeout(() => {
      working = tick()
        .catch(() => {
          console.error('서버 작업 재시도 대기');
        })
        .finally(() => schedule(1500));
    }, ms);
  }
  schedule(0);
  return async () => {
    closed = true;
    stopping=true;
    financialStop?.abort();
    if (timer) clearTimeout(timer);
    await working;
    await usPlan;
    await manualPower;
    await guruRun;
    await financialRun;
    await storageRun;
    await kbRun;
    await sbh.settle();
    await feed?.stop();
    current = null;
    if (leader) {
      const c = leader;
      leader = null;
      await c.query('SELECT pg_advisory_unlock(4172510)').catch(() => {});
      c.release();
    }
  };
}
