import type {Market} from './evaluation-types.ts';
import {marketClock} from './market-calendar.ts';
import {validDay,type Reader} from './ontology.ts';

// Report the last documented attempt, never infer a reason from today's settings
// or repeat a model / broker error verbatim in an owner report.
export async function missingReason(c:Reader,market:Market,day:string,now:Date):Promise<string|null>{
  if(!validDay(day)||!Number.isFinite(+now))return null;
  const session=marketClock(market,new Date(day+'T12:00Z'));
  if(!session.open||!session.close||Date.parse(session.close)>+now)return null;
  const open=Date.parse(session.open),span=30*60_000;
  const {rows:[row]}=await c.query(`
    WITH states AS (
      SELECT key,value,updated_at FROM worker_state
      WHERE key IN ('planning-'||$1,'decision-'||$1,'trading-'||$1)
        AND value->>'day'=$2 AND updated_at BETWEEN $3 AND $6
    ), screens AS (
      SELECT last_at,stage,message FROM ontology_screens
      WHERE market=$1 AND trading_day=$2::date AND first_at<=last_at AND last_at>=$3 AND last_at<$4
    ), attempts AS (
      SELECT last_at AS at,stage,message,NULL AS failed,false AS budget FROM screens
      UNION ALL
      SELECT updated_at,'failed',value->>'waiting',value->>'failedStage',false FROM states
      WHERE key='planning-'||$1 AND value->>'stage'='failed'
      UNION ALL
      SELECT updated_at,value->>'stage',value->>'message',NULL,value->'budgetBlocked'='true'::jsonb
      FROM states WHERE key='decision-'||$1 AND value->'ok'='false'::jsonb
    )
    SELECT
      EXISTS(SELECT FROM worker_state WHERE key='plan-'||$1||'-'||$2 AND updated_at<=$5)
      OR EXISTS(SELECT FROM evaluation_runs WHERE marker='plan-'||$1||'-'||$2 AND recorded_at<=$5)
      OR EXISTS(SELECT FROM screens WHERE stage='committed')
      OR EXISTS(SELECT FROM states WHERE key='trading-'||$1 AND value->'ok'='true'::jsonb) AS committed,
      (SELECT to_jsonb(a) FROM attempts a ORDER BY at DESC LIMIT 1) AS attempt,
      EXISTS(SELECT FROM ai_traces WHERE name='preopen.plan' AND subject='plan:'||$1||':'||$2
        AND started_at>=$3 AND started_at<$4 AND ended_at BETWEEN started_at AND $5 AND ok=false) AS failed,
      (SELECT action FROM activity WHERE action IN ('worker.pause','worker.resume','worker.halt','worker.unhalt','recovery.locked')
        AND as_of<=$3 ORDER BY as_of DESC,id DESC LIMIT 1) AS control,
      EXISTS(SELECT FROM activity WHERE action='worker.resume' AND as_of BETWEEN $3 AND $4) AS resumed
  `,[market,day,new Date(open-span),new Date(open+span),now,session.close]);
  if(row.committed)return null;
  const a=row.attempt;
  if(a?.stage==='decision'&&a.budget)return 'AI 예산 한도에 따른 판단 생략';
  if(a?.message==='일봉 자료와 설정 조건을 만족하는 후보가 없습니다.')return '선별 조건을 만족하는 후보 없음';
  if(a?.message==='최근 30분 이내의 계좌 잔고를 기다리고 있습니다.')return '최근 계좌 잔고 확인 대기';
  if(a?.message==='OpenAI 모델과 키 등록 대기')return 'OpenAI 모델과 키 등록 대기';
  if(a?.stage==='failed'){
    if(a.failed==='selection'||a.message==='선별 자료 확인 실패')return '선별 자료 확인 실패';
    if(a.failed==='power'||a.message==='구매력 조회 실패')return '구매력 조회 실패';
    if(a.failed==='model'||a.message==='모델 판단 또는 계획 확정 실패')return '모델 판단 또는 계획 확정 실패';
  }
  if(row.failed||a?.stage==='decision')return '장전 판단 처리 실패 기록';
  // Releasing an emergency stop does not resume autonomous planning.
  if(!a&&!row.resumed){
    if(row.control==='worker.pause')return '자율 주문 일시중지 기록';
    if(row.control==='worker.halt'||row.control==='worker.unhalt')return '비상 정지 후 자율 주문 재개 기록 없음';
    if(row.control==='recovery.locked')return '복구 정지 후 자율 주문 재개 기록 없음';
  }
  return null;
}
