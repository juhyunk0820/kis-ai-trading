import type pg from 'pg';
import { automationProgress, type Controls, type OrderPath } from './automation-progress.ts';
import { fixtureAt } from './fixture.ts';
import { marketClock, type Session } from './market-calendar.ts';
import type { Market } from './kis/types.ts';
import { powerPanel,powerStateKey } from './us-power.ts';

type StateRow = pg.QueryResultRow;
type Facts = {
  market: Market; candidates: number; accepted: number; openOrders: number; unresolved: number;
  rejected: number; notSent: number; buyShares: number; sellShares: number; external: number;
  unclassified: number; strategyVersion: number | null;
};
const markets: Market[] = ['KR', 'US'];
const koDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' });
const koTime = new Intl.DateTimeFormat('ko-KR', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZone:'Asia/Seoul' });
const timestamp = (date: Date | string) => koTime.format(new Date(date)) + ' KST';
const phases = { pre: '장전', open: '정규장', post: '장 마감', closed: '휴장', unknown: '거래 일정 미확인' };

export function automationSession(market: Market, now: Date) {
  const current = marketClock(market, now);
  let nextOpen: Session | null = null;
  let unknownDay: string | null = null;
  for (let days = 0; days <= 31; days++) {
    const session = marketClock(market, new Date(+now + days * 86_400_000));
    if (session.phase === 'unknown') {
      unknownDay = session.date;
      break;
    }
    if (session.open && Date.parse(session.open) > +now) {
      nextOpen = session;
      break;
    }
  }
  // After the prior US close, the next US session may already be today's event in Korea.
  // Keep the just-closed US session visible through the post-close reconciliation.
  const upcomingToday = current.phase === 'post' && current.close && +now >= Date.parse(current.close)+2*3600_000 && nextOpen?.open &&
    koDate.format(new Date(nextOpen.open)) === koDate.format(now);
  const useNext = nextOpen && ((!current.open && current.phase === 'closed') || upcomingToday);
  const session = useNext ? nextOpen! : current;
  const beforeOpen = session.open !== null && +now < Date.parse(session.open);
  const phase = beforeOpen ? '개장 전' : phases[session.phase];
  return { day:session.date, phase, beforeOpen, nextOpen:nextOpen?.open ?? null, open:session.open, unknownDay };
}

const holdsDescription: Record<string,string> = {
  power: '매매 가능 수량 확인', quote: '최신 시세 확인', blocked: '주문 조건 재확인',
  closed: '정규장 종료', invalid: '수량·지정가 검증', risk: '위험 공시로 매수 보류',
  aigate: 'AI 재량 매수 정지로 보류',
};

export function presentMarketAutomation(
  facts: Facts, session: ReturnType<typeof automationSession>, state: StateRow[], now: Date,
) {
  const {market} = facts;
  const dated = (key: string) => state.find(s => s.key === key && s.value?.day === session.day);
  const marker = state.find(s => s.key === 'plan-' + market + '-' + session.day);
  const decisionNote = dated('decision-' + market);
  const execution = dated('execution-' + market);
  const legacy = dated('trading-' + market);
  const pickCount = marker?.value?.picks;
  const windowStart = session.open ? Date.parse(session.open) - 30 * 60_000 : null;
  let decision: string;
  if (pickCount === 0) decision = '판단 완료 · 전부 보류';
  else if (typeof pickCount === 'number') decision = '판단 완료 · ' + pickCount + '종목 선정';
  else if (facts.candidates) decision = '후보 ' + facts.candidates + '종목 기록';
  else if (decisionNote?.value?.message) decision = decisionNote.value.message;
  else if (facts.strategyVersion !== null) decision = '전략 v' + facts.strategyVersion + ' 적용 · 판단 완료 기록 대기';
  else if (session.beforeOpen && windowStart !== null && +now < windowStart) decision = '장전 판단 시간 대기';
  else decision = '이 거래일의 AI 판단 완료 기록 없음';

  const orderNotes: string[] = [];
  if (facts.openOrders) orderNotes.push('미체결·부분체결 ' + facts.openOrders + '건');
  if (facts.unresolved) orderNotes.push('전송 결과 확인 중 ' + facts.unresolved + '건');
  if (facts.rejected) orderNotes.push('거절 ' + facts.rejected + '건');
  if (facts.notSent) orderNotes.push('미전송 ' + facts.notSent + '건');
  for (const [code, count] of Object.entries(execution?.value?.holds ?? {})) {
    if (code in holdsDescription && typeof count === 'number' && count > 0)
      orderNotes.push(holdsDescription[code] + ' ' + count + '건');
  }
  if (execution?.value?.ok === false && execution.value.message) orderNotes.push(execution.value.message);
  const details: string[] = [];
  if (typeof marker?.value?.shortlist === 'number')
    details.push('1차 검토 ' + marker.value.shortlist + '종목 · GPT 최종 선정 ' + pickCount + '종목');
  const reasons = marker?.value?.holdReasons;
  const review=marker?.value?.powerReview;
  if(market==='US' && review?.blocked>0){
    const counts=review.excluded;
    details.push('매수 제외 '+review.blocked+'건 · 미확인 '+counts.unknown+' · 수량 부족 '+counts.quantity+' · 공통 예산 초과 '+counts.budget);
  }
  if (market === 'US' && pickCount === 0 && reasons) {
    for (const [side, label] of [['buy','매수'], ['sell','매도']]) {
      const reason = typeof reasons[side] === 'string' ? reasons[side].trim() : '';
      details.push(label + ' 보류 · ' + (reason || '모델 사유 미제공'));
    }
  }
  const gate = marker?.value?.aiGate;
  if (gate && (gate.status === 'reduced' || gate.status === 'stopped') && typeof gate.reason === 'string') details.push(gate.reason);
  if (orderNotes.length) details.push(orderNotes.join(' · '));
  if (!execution && !decisionNote && legacy?.value?.ok === false && legacy.updatedAt)
    details.push('이전 점검 기록 (' + timestamp(legacy.updatedAt) + ') ' + legacy.value.message);
  if (facts.external || facts.unclassified)
    details.push('증권사 별도 관측 · 외부 주문 ' + facts.external + '건 · 출처 확인 중 ' + facts.unclassified + '건');
  const schedule = session.nextOpen
    ? '장전 판단 ' + timestamp(new Date(Date.parse(session.nextOpen) - 30 * 60_000)) + '부터 · 개장 ' + timestamp(session.nextOpen)
    : session.unknownDay === session.day
      ? session.day + ' 거래 일정 미확정 · 장전 판단과 신규 주문 중지 · 기존 주문 대사 유지 · 거래소 공지와 달력을 확인하세요.'
      : session.unknownDay
        ? '다음 거래 일정 확인 필요 · ' + session.unknownDay + ' 미확정 · 해당일의 판단과 신규 주문은 확인 전까지 보류합니다.'
        : '다음 거래 일정 확인 대기';
  return {
    market, day:session.day, phase:session.phase, decision,
    candidates:facts.candidates, accepted:facts.accepted, buyShares:facts.buyShares, sellShares:facts.sellShares,
    schedule, details,
  };
}

export async function readAutomationStatus(c: pg.PoolClient, controls:Controls, state:StateRow[], reference?:Date,
  balance?:{cash?:{USD?:number;KRW?:number};exchangeRateUsdKrw?:number}) {
  const now = reference ?? (controls.mode === 'fixture' ? new Date(fixtureAt) : new Date());
  const sessions = {KR:automationSession('KR',now), US:automationSession('US',now)};
  const facts = await c.query<Facts & {paths:OrderPath[]}>(`
    SELECT s.market,o.*,e.external,e.unclassified,r.strategy_version AS "strategyVersion"
    FROM (VALUES ('KR',$1::date),('US',$2::date)) AS s(market,day)
    LEFT JOIN strategy_sessions r ON r.market=s.market AND r.trading_date=s.day
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS candidates,
        count(x.broker_id)::int AS accepted,
        count(*) FILTER (WHERE x.status IN ('open','partial'))::int AS "openOrders",
        count(*) FILTER (WHERE x.status IN ('sending','uncertain','unknown'))::int AS unresolved,
        count(*) FILTER (WHERE x.status='rejected')::int AS rejected,
        count(*) FILTER (WHERE x.status='not_sent')::int AS "notSent",
        coalesce(sum(x.filled) FILTER (WHERE x.side='buy'),0)::float8 AS "buyShares",
        coalesce(sum(x.filled) FILTER (WHERE x.side='sell'),0)::float8 AS "sellShares",
        coalesce(jsonb_agg(jsonb_build_object('id',a.id,'symbol',a.symbol,'side',a.side,'quantity',a.quantity,'gate',a.ai_gate,
          'directed',coalesce(p.status='accepted',false) OR (x.id IS NULL AND (EXISTS(
            SELECT 1 FROM orders d WHERE d.candidate_id=a.id AND d.owner_approved_at IS NOT NULL)
            OR EXISTS(SELECT 1 FROM live_approvals l WHERE l.candidate_id=a.id AND l.expires_at>$3::timestamptz))),
          'proposal',p.status,'reason',p.reason,'status',x.status,'receipt',x.broker_id IS NOT NULL,
          'filled',coalesce(x.filled,0),'sentAt',x.created_at,'updatedAt',x.updated_at,
          'failure',CASE WHEN x.status IN ('rejected','not_sent') THEN (
            SELECT left(j.detail,120) FROM journal j WHERE j.order_id=x.id AND j.event IN ('거절','미전송')
            ORDER BY j.occurred_at DESC,j.id DESC LIMIT 1) END
        ) ORDER BY a.symbol,a.id),'[]'::jsonb) AS paths
      FROM candidates a LEFT JOIN order_proposals p ON p.candidate_id=a.id
      LEFT JOIN orders x ON x.candidate_id=a.id AND x.market=s.market AND x.trading_date=s.day
        AND x.owner_approved_at IS NULL AND p.status IS DISTINCT FROM 'accepted'
      WHERE a.market=s.market AND a.trading_date=s.day AND a.origin='strategy' AND a.source='preopen'
    ) o CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE classification='external')::int AS external,
        count(*) FILTER (WHERE classification='unresolved')::int AS unclassified
      FROM external_order_observations x WHERE x.market=s.market AND x.trading_date=s.day
      AND NOT EXISTS (SELECT 1 FROM orders a WHERE a.market=x.market AND a.trading_date=x.trading_date
        AND kis_broker_key(a.broker_id)=kis_broker_key(x.broker_id) AND a.symbol=x.symbol AND a.side=x.side AND a.quantity=x.quantity
        AND (x.limit_price IS NULL OR a.price=x.limit_price)
        AND (kis_broker_key(a.branch)=kis_broker_key(x.branch) OR a.branch IS NULL OR x.branch IS NULL))
    ) e ORDER BY s.market`, [sessions.KR.day,sessions.US.day,now]);
  const worker = state.find(s => s.key === 'worker');
  let permission = controls.running ? '자율 주문 허용' : '자율 주문 일시중지 · 지시 주문 허용';
  if (controls.halted) permission = '비상 정지 · 모든 신규 주문 중지';
  if (controls.mode === 'live' && !controls.liveEnabled) permission = '실전 주문 비활성';
  if (controls.mode === 'fixture') permission = '합성 계좌 재생';
  const heartbeat = controls.mode === 'fixture' ? '합성 기록 기준 ' + timestamp(now) :
    worker?.updatedAt ? (+now-+new Date(worker.updatedAt)>3*60_000?'서버 작업 갱신 지연 · 마지막 확인 ':'서버 작업 마지막 확인 ')+
      timestamp(worker.updatedAt) : '서버 작업 기록 대기';
  const scan=state.find(s=>s.key===powerStateKey)?.value;
  const day=scan&&scan.day===sessions.US.nextOpen?.slice(0,10)&&marketClock('US',now).phase==='post'
    ? scan.day : sessions.US.day;
  const review=state.find(s=>s.key==='plan-US-'+day)?.value?.powerReview;
  const workerDelayed = controls.mode!=='fixture' && !!worker?.updatedAt && +now-+new Date(worker.updatedAt)>3*60_000;
  return {permission,heartbeat,workerDelayed,...(controls.mode==='paper'?{usBuyingPower:powerPanel(scan,day,review,now,{
    cashKrw:balance?.cash?.KRW??null,cashUsd:balance?.cash?.USD??null,exchangeRate:balance?.exchangeRateUsdKrw??null,
  })}:{}),markets:markets.map(m => {
    const row = facts.rows.find(r=>r.market===m)!;
    return {...presentMarketAutomation(row,sessions[m],state,now),
      progress:automationProgress(m,sessions[m],controls,state,row.paths,now)};
  })};
}
