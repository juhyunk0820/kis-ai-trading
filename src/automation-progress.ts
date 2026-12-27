import type { Market } from './kis/types.ts';
import type { Mode } from './config.ts';
import type { PreflightItem } from './execution.ts';

export type Controls = { running: boolean; halted?: boolean; mode: Mode; liveEnabled: boolean; autonomousLive?: boolean };
export type OrderPath = {
  id: string; symbol: string; side: 'buy' | 'sell'; quantity: number; gate?: string;
  proposal?: string; reason?: string; directed: boolean;
  status?: string; receipt: boolean; filled: number; sentAt?: string; updatedAt?: string; failure?: string;
};
type Tone = 'waiting' | 'running' | 'done' | 'held' | 'attention';
type Step = {key:string; label:string; status:string; detail:string; tone:Tone; at:string|null};
type Session = {day:string; beforeOpen:boolean; phase:string; open:string|null};
type State = {key?:string; value?:Record<string,any>; updatedAt?: Date|string};
type Scan = {checked:number; total:number; verified:number; buyable:number; checkedAt:string|null};
const reasons:Record<string,string> = {
  paused:'자율 주문 일시중지', aigate:'AI 재량 매수 정지', risk:'위험 공시로 매수 제한', mandate:'위임 한도 확인',
  invalid:'수량·지정가 검증 실패', quote:'최신 시세 검증 대기', closed:'정규장 종료',
  blocked:'주문 조건 재확인', error:'주문 전 검사 오류', power:'매매 가능 수량 확인 대기',
};
const time = (date?:Date|string|null) => date && Number.isFinite(+new Date(date)) ? new Date(date).toISOString() : null;
const latest = (times:(string|undefined)[]) => times.flatMap(t => time(t) ?? []).sort().at(-1) ?? null;
const step = (key:string,label:string):Step => ({key,label,tone:'waiting',status:'대기',detail:'',at:null});
function show(s:Step,tone:Tone,status:string,detail='',at?:Date|string|null) {
  Object.assign(s,{tone,status,detail,at:time(at)});
}

/** Only this trading day's automated plan counts. A desk refresh of us-power can never advance these steps. */
export function automationProgress(market:Market, session:Session, controls:Controls, state:State[],
  rows:OrderPath[], now:Date) {
  const {day,beforeOpen,open,phase} = session;
  const dated = (prefix:string) => state.find(s => s.key===prefix+'-'+market && s.value?.day===day);
  const plan = state.find(s => s.key==='plan-'+market+'-'+day);
  const live = dated('planning');
  const decision = dated('decision');
  const execution = dated('execution');
  const checks:Record<string,PreflightItem> = dated('preflight')?.value?.items ?? {};
  const data = plan?.value ?? live?.value;
  const completed = typeof plan?.value?.picks==='number';
  const stage = !completed && live?.value?.stage;
  const failed = stage==='failed' && live?.value?.failedStage;
  const closed = phase==='장 마감';
  const recent = (at?:string|Date) => !!at && !closed && +now - +new Date(at) < 3*60_000;
  const fresh = recent(live?.updatedAt);
  const stale = stage && !failed && !fresh;
  const scan:Scan|undefined = data?.power;
  const selection = step('selection','후보 선정'), power = step('power','구매력 조회');
  const model = step('model','GPT 판단'), order = step('order','주문 접수'), fill = step('fill','체결');
  // Only US paper accounts have a broker scan before the model. Both markets recheck before submission.
  const preScan = market==='US' && controls.mode==='paper';
  const steps = preScan ? [selection,power,model,order,fill] : [selection,model,power,order,fill];
  const notes:string[] = [];
  const result = (headline:string,tone:Tone) => ({headline,tone,steps,notes});
  const pause = controls.halted ? '비상 정지' : !controls.running && controls.mode!=='fixture' ? '자율 주문 일시중지' :
    controls.mode==='live' && (!controls.liveEnabled || !controls.autonomousLive) ? '실전 자율 주문 비활성' : '';
  const tooEarly = beforeOpen && open && +now < Date.parse(open)-30*60_000;
  const explanation = live?.value?.waiting || decision?.value?.message;
  const worker = state.find(s=>s.key==='worker');
  const unavailable = controls.mode!=='fixture' && worker?.value?.message==='KIS 자격 등록 대기';
  if (!completed && !rows.length && (!stage || stage==='selection' || failed==='selection')) {
    if (stage==='selection' && fresh) {
      show(selection,'running','선정 중','일봉과 전략 조건을 대조하고 있습니다.',data?.startedAt);
    } else if (failed || explanation) {
      const target = !failed && explanation?.includes('OpenAI') ? model : selection;
      show(target,'held','진행 보류',explanation || '후보 선정 결과 확인 대기',live?.updatedAt ?? decision?.updatedAt);
      return result(target.label+' 보류','held');
    } else if (pause) show(selection,'held',pause);
    else if (unavailable) show(selection,'held','KIS 자격 등록 대기');
    else if (!open) show(selection,'attention','거래 일정 미확인');
    else if (tooEarly) show(selection,'waiting','장전 판단 대기');
    else show(selection,'attention',stale ? '선정 상태 확인 필요' : '자동 판단 기록 없음',
      closed ? '장 마감까지 완료 기록을 확인하지 못했습니다.' : '서버의 장전 판단 기록을 기다립니다.',live?.updatedAt);
    return result(selection.status,selection.tone);
  }
  if (typeof data?.shortlist==='number') {
    const estimate = market==='KR' && data.estimate;
    const hint = estimate ? ' · 원화 예수금 기준 1주 이상 추정 '+estimate.buyable+'종목'+
      (estimate.known<estimate.total?' (미확인 '+(estimate.total-estimate.known)+'종목)':'') : '';
    show(selection,'done','선정 완료','1차 후보 '+data.shortlist+'종목'+hint,data.selectedAt);
  } else show(selection,'attention','수량 기록 없음');
  if (preScan) {
    if (scan) {
      const tally = 'KIS 확인 '+scan.verified+'/'+scan.total+'종목 · 1주 이상 '+scan.buyable+'종목';
      const missing = scan.total-scan.verified;
      const zero = scan.verified-scan.buyable;
      show(power,missing>0?'attention':!scan.buyable?'held':'done',!scan.verified?'수량 미확인':missing>0?'일부 미확인':!scan.buyable?'매수 가능 없음':'조회 완료',
        tally+(zero?' · 0주 '+zero+'종목':'')+(missing>0?' · 미확인 '+missing+'종목':''),scan.checkedAt);
    } else if (completed) show(power,'attention','장전 조회 기록 없음');
    if (stage==='power' || failed==='power') {
      show(power,stale||failed?'attention':'running',failed?'조회 중단':stale?'조회 상태 확인 필요':'조회 중',
        failed ? explanation || '구매력 조회 결과 확인 대기' : '종목별 조회 '+(scan?.checked??0)+'/'+data?.shortlist+' · 확인 '+(scan?.verified??0)+'종목',live?.updatedAt);
      return result('구매력 '+power.status,power.tone);
    }
  }
  if (!completed && !rows.length) {
    show(model,failed||stale?'attention':'running',failed?'판단 중단':stale?'응답 확인 필요':'응답 대기',
      failed ? explanation || 'GPT 판단 결과 확인 대기' : '매수·매도 후보와 수량을 검토합니다.',data?.modelStartedAt);
    return result('GPT '+model.status,model.tone);
  }

  const review = data?.powerReview;
  const excluded = review?.excluded ?? {};
  const buys = data?.proposedBuys ?? rows.filter(x=>x.side==='buy').length;
  const sells = data?.proposedSells ?? rows.filter(x=>x.side==='sell').length;
  const proposed = buys+sells;
  const filtered = (review?.blocked??0)+(data?.riskBlocked??0);
  const held = !proposed && !filtered && completed && data?.picks===0;
  const split = data?.proposedBuys != null;
  show(model,held?'held':'done',held?'전부 보류':split?'판단 완료':'저장 결과',
    split ? '매수 '+buys+'건 · 매도 '+sells+'건 제안' : '서버 반영 '+(data?.picks??rows.length)+'종목',plan?.updatedAt);
  for (const [side,label,count] of [['buy','매수',buys],['sell','매도',sells]] as const) {
    if (count || !(held || split)) continue;
    const reason = data?.holdReasons?.[side];
    notes.push(label+' 보류 · '+(typeof reason==='string' && reason.trim() || '모델 사유 미제공'));
  }
  if (review?.blocked) notes.push(['서버 매수 제외 '+review.blocked+'건',excluded.unknown?'구매력 미확인 '+excluded.unknown+'건':'',
    excluded.quantity?'가능 수량 부족 '+excluded.quantity+'건':'',excluded.budget?'공통 예산 초과 '+excluded.budget+'건':''].filter(Boolean).join(' · '));
  if (data?.riskBlocked) notes.push('위험 공시로 매수 '+data.riskBlocked+'건 제외');
  if (['stopped','reduced'].includes(data?.aiGate?.status) && data?.aiGate?.reason) notes.push(data.aiGate.reason);
  if (held || (!rows.length && filtered && !data?.picks)) {
    if (!preScan) show(power,'waiting','조회 대상 없음');
    show(order,'waiting','주문 대상 없음');
    return result(held?'GPT 매수·매도 보류':'서버 검증에서 매수 제외','held');
  }
  if (!rows.length) {
    show(order,'attention','후보 기록 확인 필요');
    return result(order.status,order.tone);
  }

  const auto = rows.filter(x=>!x.directed);
  if (rows.length>auto.length) notes.push('오너 지시로 전환된 '+(rows.length-auto.length)+'건은 자동 접수·체결에서 제외했습니다.');
  const preflight = auto.flatMap(r => checks[r.id] ?? []);
  const pending = auto.filter(x=>!x.status || x.status==='not_sent');
  const delayed = pending.some(x=>['checking','sending'].includes(checks[x.id]?.status) && !recent(checks[x.id].at));
  const waiting = pending.filter(x=>checks[x.id]?.status==='checking' && !checks[x.id].power && recent(checks[x.id].at));
  const verified = preflight.filter(x=>x.power==='sufficient').length;
  const unknown = preflight.filter(x=>x.power==='unknown').length;
  const low = preflight.filter(x=>x.power==='insufficient').length;
  const checked = verified+unknown+low;
  if (checked || waiting.length) {
    const tally = '주문 직전 '+verified+'건 충족'+(low?' · 부족 '+low+'건':'')+(unknown?' · 미확인 '+unknown+'건':'');
    show(power,waiting.length?'running':unknown?'attention':low?'held':'done',
      waiting.length?'수량 확인 중':unknown?'수량 미확인':low?'수량 부족':'수량 확인',
      [power.detail,tally].filter(Boolean).join(' / '),latest(preflight.map(x=>x.checkedAt ?? x.at)));
  } else if (!preScan) {
    if (auto.length && !pending.length) show(power,'attention','개별 조회 기록 없음');
    else show(power,'waiting','주문 직전 확인','매수 가능 수량과 매도 가능 잔고를 확인합니다.');
  }
  const error = execution?.value?.ok===false && execution.value.message;
  const active = auto.filter(r=>r.status==='open'||r.status==='partial');
  const submitted = auto.filter(r=>r.receipt);
  const uncertain = auto.filter(r=>r.status==='uncertain'||r.status==='unknown'||r.status==='sending'&&!recent(r.updatedAt));
  const sending = auto.filter(r=>r.status==='sending' && recent(r.updatedAt));
  const rejected = auto.filter(r=>r.status==='rejected');
  const cancelled = auto.filter(r=>r.status==='cancelled');
  const heldOrders:string[] = [], planned:string[] = [];
  for (const r of pending) {
    const check = checks[r.id];
    const kind = r.side==='buy'?'매수':'매도';
    const reason = r.proposal ? (r.proposal==='pending'?'오너 확인 대기':'제안 거부')+' · '+r.reason :
      r.gate==='stopped' && r.side==='buy' ? 'AI 재량 매수 정지' :
      check?.power==='unknown' ? kind+' 가능 수량 미확인' : check?.power==='insufficient' ? kind+' 가능 수량 부족' :
      check?.detail || r.failure || reasons[check?.status];
    if (reason) heldOrders.push(r.symbol+' '+kind+' · '+reason);
    else planned.push(r.symbol+' '+kind+' '+r.quantity+'주');
  }
  const calendarHold = phase==='거래 일정 미확인' ? '거래 일정 미확정 · 신규 주문 중지' : '';
  const hold = pending.length && (pause || calendarHold || (unavailable?'KIS 자격 등록 대기':'') || (error?'주문 검사 보류':'') ||
    (heldOrders.length?'주문 조건 보류':'') || (closed?'장 마감 · 미접수':''));
  if (error && (pending.length || active.length)) notes.push(error);
  notes.push(...heldOrders);
  if (planned.length) notes.push('주문 전 후보 · '+planned.join(', '));
  for (const r of rejected) notes.push(r.symbol+' 주문 거절'+(r.failure?' · '+r.failure:''));
  const receipt = ['접수 '+submitted.length+'건',rejected.length?'거절 '+rejected.length+'건':'',
    pending.length?'미접수 '+pending.length+'건':'',sending.length?'전송 중 '+sending.length+'건':''].filter(Boolean).join(' · ');
  const status = delayed?'주문 검사 확인 필요':uncertain.length?'최종 상태 확인 필요':sending.length?'전송 중':hold || (rejected.length?'주문 거절':
    pending.length?(beforeOpen?'개장 대기':'주문 전 검사'):submitted.length?'접수 확인':'자동 주문 없음');
  show(order,uncertain.length||delayed?'attention':sending.length?'running':hold||rejected.length?'held':
    pending.length?(beforeOpen?'waiting':'running'):submitted.length?'done':'waiting',status,receipt,
    latest(auto.map(r=>checks[r.id]?.status==='submitted' ? checks[r.id].at : r.sentAt ?? checks[r.id]?.at)));
  const shares = (side:string)=>auto.reduce((n,x)=>n+(x.side===side?x.filled:0),0);
  const remaining = active.reduce((n,x)=>n+x.quantity-x.filled,0);
  const fillable = submitted.filter(r=>r.status!=='rejected');
  if (fillable.length || uncertain.length) {
    const review = uncertain.length || active.length && (closed || error);
    const partial = active.some(r=>r.filled>0);
    show(fill,review?'attention':active.length?'running':cancelled.length?'held':'done',
      review?'체결 확인 필요':active.length?partial?'부분 체결':'체결 대기':cancelled.length?'취소 포함':'체결 완료',
      '매수 '+shares('buy')+'주 · 매도 '+shares('sell')+'주'+(remaining?' · 미체결 '+remaining+'주':'')+
      (cancelled.length?' · 취소 '+cancelled.length+'건':''),latest(auto.filter(r=>r.receipt).map(r=>r.updatedAt)));
    if (uncertain.length) notes.push('결과 미확인 '+uncertain.length+'건 · 미체결이나 취소로 확정할 수 없습니다.');
    for (const r of fillable) notes.push(r.symbol+' '+(r.side==='buy'?'매수':'매도')+' · '+r.filled+'/'+r.quantity+'주 체결'+
      (r.status==='cancelled'?' · 취소':r.status==='unknown'?' · 최종 상태 미확인':''));
  }
  if (uncertain.length || fill.tone==='attention') return result('주문·체결 확인 필요','attention');
  if (waiting.length && !hold) return result('주문 가능 수량 확인 중','running');
  if (order.tone!=='done') return result(status,order.tone);
  return result(fill.status,fill.tone);
}
