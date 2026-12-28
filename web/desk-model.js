// Read-only projections shared by Metro and the browser. Never infer a fill from a
// holding, or join a decision to a separate order just because its ticker matches.
const id = x => typeof x === 'string' && x.length > 0;
const shares = x => Number.isSafeInteger(x) && x >= 0 ? x : null;
const sideOf = x => x === 'buy' || x === 'sell' ? x : undefined;
const label = (status,tone,reason='') => ({status,tone,reason});
const unconfirmed = label('결과 미확인','warn','접수 근거와 체결 내역을 대사해야 합니다.');

// A missing receipt during dispatch is different from an unresolved final fill.
// Only the former can be linked by the server's linkReceipt operation.
export function receiptReview(snapshot, order) {
  if (snapshot.canManageStrategy !== true || !['paper','live'].includes(snapshot.mode)) return null;
  if (order.status === 'unknown')
    return {canLink:false, hint:'최종 상태를 확인 중입니다. 체결·대사 일지와 증권사 주문 내역을 대조하세요. 주문을 다시 보내지 마세요.'};
  if (order.receipt !== false || !['sending','uncertain'].includes(order.status)) return null;
  const wait = order.status === 'sending' ? '전송 중이므로 접수 응답을 먼저 기다리세요. ' : '';
  return {canLink:true, hint:wait + '주문을 다시 보내지 마세요. 접수 응답이 없고 증권사에서 같은 원주문을 확인한 경우에만 주문번호를 대조하세요.'};
}

export function execution(o) {
  const q = shares(o.quantity), f = shares(o.filled);
  if (!q || f == null || f > q) return unconfirmed;
  if (o.receipt === false && f === 0) {
    if (o.status === 'not_sent') return label('미전송','warn');
    if (o.status === 'rejected') return label('주문 거절','warn');
    if (o.status === 'sending') return label('전송 중','blue','전송 예약 후 접수 응답을 기다립니다.');
  }
  if (o.receipt !== true) return unconfirmed;
  // Same consistency conditions as verifiedOrderStatus in src/evaluation.ts.
  if (o.status === 'open' && f === 0) return label('접수 · 체결 대기','blue');
  if (o.status === 'partial' && f > 0 && f < q) return label('부분 체결','blue');
  if (o.status === 'filled' && f === q) return label('체결 완료','mint');
  if (o.status === 'cancelled' && f < q) return label(f ? '잔량 취소' : '취소','muted');
  return unconfirmed;
}

function source(x) {
  if (x.origin === 'owner_chat') return 'AX 지시';
  if (x.origin === 'signal') return '시그널 지시';
  if (x.origin !== 'strategy') return '출처 미확인';
  if (x.orderClass === 'directed' || x.proposal?.status === 'accepted') return '오너 승인';
  if (x.source === 'adopted') return '규칙 전략';
  return x.source === 'preopen' ? '장전 AI' : '전략 출처 미확인';
}

const blocks = {
  unknown:'구매력 미확인', quantity:'매수 가능 수량 부족', budget:'공동 예산 초과', risk:'위험 공시 제한',
  stopped:'AI 재량 매수 정지', aigate:'AI 재량 매수 정지', paused:'자율 주문 일시중지',
  mandate:'위임 한도 확인', invalid:'수량·지정가 검증 실패', power:'매매 가능 수량 확인 대기',
  quote:'시세 검증 대기', blocked:'주문 조건 재확인', closed:'정규장 외', error:'주문 전 검사 오류'
};
function beforeOrder(d,c,check) {
  if (d?.kind === 'market_hold') return label('시장 보류','muted','방향별 보류 사유는 판단 근거에서 확인하세요.');
  if (d?.kind === 'hold') return label('종목 보류','muted','이 종목을 명시적으로 보류했습니다.');
  if (d?.kind === 'unselected') return label('미선정','muted','판단 대상 중 매매·보류가 명시되지 않았습니다.');
  if (d?.kind === 'invalid') return label('판독 불가','warn');
  const proposal = c?.proposal;
  if (proposal?.status === 'pending') return label('승인 대기','warn',proposal.reason);
  if (proposal?.status === 'dismissed') return label('제안 거부','muted',proposal.reason);
  const block = d?.blocked ?? c?.aiGate;
  if (block && block !== 'reduced') return label('검사 차단','warn',blocks[block]);
  if (!c) return label('연결 미확인','warn','조회 범위에서 일치하는 주문 후보를 찾지 못했습니다.');
  if (check?.status === 'checking') return label('주문 검사 중','blue');
  if (check?.status === 'sending' || check?.status === 'uncertain' || check?.status === 'submitted') return unconfirmed;
  if (check?.status === 'rejected') return label('주문 거절','warn',check.detail);
  if (check?.status) return label('주문 보류','warn',check.detail || blocks[check.status]);
  if (proposal?.status === 'accepted') return label('승인 · 주문 미확인','blue');
  return label(block === 'reduced' ? '수량 축소' : '주문 후보','blue');
}

function matches(c,o) {
  return c.symbol === o.symbol && c.side === o.side && c.origin === o.origin && c.source === o.source &&
    (!c.quantity || c.quantity === o.quantity) && (c.price == null || c.price === o.price);
}

const timestamp = t => typeof t === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(t) && Number.isFinite(Date.parse(t)) ? t : null;
// The broker balance is read in several calls. The request start and the final
// response bound the interval, but neither links one fill to a position.
function balanceIndex(s) {
  const positions = new Map();
  const comparable = !s.accountDetails?.mode || s.accountDetails.mode === s.mode;
  const asOf = comparable ? timestamp(s.asOf) : null;
  const startedAt = comparable ? timestamp(s.accountDetails?.balanceStartedAt) : null;
  if (asOf) for (const h of s.holdings ?? []) {
    const key = h.market+':'+h.symbol;
    // Do not sum repeated pages or choose between different listings.
    positions.set(key,positions.has(key) ? null : h);
  }
  return {positions,asOf,startedAt,comparable};
}

function compareBalance({positions,asOf,startedAt,comparable},o,state) {
  const observedAt = timestamp(o.updatedAt);
  const observedFilled = o.receipt === true && state !== unconfirmed ? o.filled : null;
  const h = positions.get(o.market+':'+o.symbol);
  // The domestic balance endpoint reports the venue (KRX) while orders
  // may retain the listing board. Two explicit, different boards never match.
  const match = h && id(o.exchange) && (h.exchange === o.exchange ||
    (o.market === 'KR' && h.exchange === 'KRX' && ['KOSPI','KOSDAQ'].includes(o.exchange)));
  const quantity = match ? shares(h.quantity) : null;
  const valueKrw = quantity !== null && Number.isFinite(h.valueKrw) ? h.valueKrw : null;
  const result = (status,detail) => ({status,detail,asOf,startedAt,quantity,valueKrw,observedAt,observedFilled});
  if (!comparable) return result('대조 필요','주문과 잔고의 운용 환경이 다릅니다.');
  if (state === unconfirmed) return result('체결 대사 필요','접수 근거와 누적 체결을 먼저 확인하세요.');
  if (o.status === 'sending' || o.status === 'open') return result('체결 대기','아직 확인된 체결이 없습니다.');
  if (!observedFilled) return result('반영 대상 없음','미전송·거절 또는 체결 없이 취소된 주문입니다.');
  if (!observedAt || (o.createdAt && Date.parse(o.createdAt)>Date.parse(observedAt)))
    return result('대조 필요','주문 관측 시각을 확인할 수 없습니다.');
  if (!asOf || Date.parse(asOf)<Date.parse(observedAt))
    return result('새 잔고 대기','최근 주문 관측 이후의 잔고를 아직 받지 못했습니다.');
  if (!startedAt || Date.parse(startedAt)>Date.parse(asOf))
    return result('대조 필요','잔고 조회 구간이 불명확해 체결 반영 여부를 확인할 수 없습니다.');
  if (Date.parse(startedAt)<=Date.parse(observedAt))
    return result('대조 필요','잔고 조회 중 주문 상태가 갱신됐습니다. 다음 잔고와 비교하세요.');
  if (quantity === null) return result('대조 필요','최근 잔고에서 일치하는 보유 수량을 확인할 수 없습니다.');
  return result('대조 필요','주문 관측 이후의 잔고입니다. 총 보유량만으로 개별 주문의 반영을 확정할 수 없습니다.');
}

export function orderBalance(snapshot,order) {
  return compareBalance(balanceIndex(snapshot),order,execution(order));
}

export function deskRows(snapshot,market,day,entries=[]) {
  if (!['KR','US'].includes(market) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
  const session = x => x.market === market && x.tradingDate === day && id(x.id);
  const candidates = new Map((snapshot.candidates ?? []).filter(session).map(c => [c.id,c]));
  const orders = (snapshot.orders ?? []).filter(session);
  const balance = balanceIndex(snapshot);
  const checks = snapshot.state?.find(s => s.key === 'preflight-'+market && s.value?.day === day)?.value.items;
  const decisions = new Map(), byCandidate = new Map();
  // Only list entries returned by the owner read API carry a private decision ref.
  for (const d of entries) {
    const prefix = 'decision:plan-'+market+'-'+day+':';
    if (!id(d.ref) || !d.ref.startsWith(prefix) || decisions.has(d.ref)) continue;
    const input = d.ref.slice(prefix.length);
    if (d.kind === 'market_hold' ? !sideOf(d.side) || d.symbol || input !== 'market-'+d.side :
      !id(d.symbol) || !/^S[1-9]\d{0,6}$/.test(input)) continue;
    decisions.set(d.ref,d);
    if (id(d.candidateId) && sideOf(d.kind) && d.side === d.kind) {
      byCandidate.set(d.candidateId,byCandidate.has(d.candidateId) ? null : d);
    }
  }
  function row(c,o,entry) {
    const x = o ?? c;
    const candidateId = c?.id ?? o?.candidateId;
    const match = byCandidate.get(candidateId);
    const d = entry ?? (match && x.origin === 'strategy' && x.source === 'preopen' &&
      match.symbol === x.symbol && match.side === x.side &&
      (match.allowed == null || match.allowed === x.quantity || (!o && match.blocked === 'stopped')) ? match : null);
    if (d) decisions.delete(d.ref);
    const symbol = x?.symbol ?? d.symbol ?? '';
    const side = sideOf(x?.side ?? d?.side);
    const raw = c && checks?.[c.id];
    const check = raw && raw.symbol === symbol && raw.side === side ? raw : undefined;
    const state = o ? execution(o) : beforeOrder(d,c,check);
    const event = o && state.tone === 'warn' && snapshot.journal?.find(j => j.orderId === o.id);
    const comparison = o ? compareBalance(balance,o,state) : null;
    return {
      key:o ? 'order:'+o.id : c ? 'candidate:'+c.id : d.ref,
      market,day,symbol,name:x?.name || c?.name || d?.name || symbol || '시장 전체',
      ...(d ? {decisionRef:d.ref} : {}),...(o ? {orderId:o.id} : {}),
      ...(id(candidateId) ? {candidateId} : {}),
      origin:x ? source(x) : '장전 AI',kind:d?.kind ?? (o ? 'order' : 'candidate'),side,
      proposed:shares(d?.proposed),allowed:d ? shares(d.allowed) :
        c?.aiGate === 'stopped' && c.side === 'buy' ? 0 : shares(c?.quantity),
      price:x?.price ?? null,quantity:shares(o?.quantity),
      filled:comparison?.observedFilled ?? null,balance:comparison,
      receipt:typeof o?.receipt === 'boolean' ? o.receipt : null,
      ...state,reason:event?.detail || state.reason || c?.reason || '추가 근거 기록 없음',
      updatedAt:o?.updatedAt ?? o?.createdAt ?? check?.at ?? c?.proposal?.createdAt ?? null
    };
  }
  const result = orders.map(o => {
    const c = candidates.get(o.candidateId);
    if (!c) return row(null,o);
    if (!matches(c,o)) return row(null,{...o,candidateId:null,origin:null});
    candidates.delete(c.id);
    return row(c,o);
  });
  for (const c of candidates.values()) result.push(row(c,null));
  for (const d of decisions.values()) result.push(row(null,null,d));
  return result;
}

// Keep past unresolved orders visible even when the local trading day has changed.
// A normal open order during the session and a deliberate model hold are not faults.
export function checkItems(snapshot) {
  const items = [];
  const sessions = snapshot.automation?.markets ?? [];
  const add = (action,title,detail,market,at,orderId) => items.push({
    action,title,detail,...(market ? {market} : {}),...(at ? {at} : {}),...(orderId ? {orderId} : {})
  });
  for (const o of snapshot.orders ?? []) {
    const m = sessions.find(x => x.market === o.market);
    const ended = m && o.tradingDate && (o.tradingDate < m.day || (o.tradingDate === m.day && m.phase === '장 마감'));
    const state = execution(o);
    if (state.tone !== 'warn' && !(ended && ['sending','open','partial'].includes(o.status))) continue;
    const log = snapshot.journal?.find(x => x.orderId === o.id);
    add('order',(o.name || o.symbol)+' · '+(state.tone === 'warn' ? state.status : '마감 후 대사 필요'),
      log?.detail || state.reason || '주문 일지에서 증권사 최종 상태를 확인하세요.',o.market,o.updatedAt ?? o.createdAt,o.id);
  }
  if (snapshot.halted) add('account','비상 정지','신규 주문은 모두 중지되며 이전 주문 대사는 계속됩니다.');
  if (snapshot.ready === false) add('account','KIS 연결 대기','계좌 연결 설정을 확인하세요.');
  if (snapshot.automation?.workerDelayed) add('account','서버 작업 갱신 지연',snapshot.automation.heartbeat,
    undefined,snapshot.state?.find(x=>x.key==='worker')?.updatedAt);
  const allocation = snapshot.assetAllocation;
  if (allocation && allocation.scope !== 'combined') add('account','원화 자산 합계 미확인',
    allocation.notice || '잔고와 환율을 확인하세요.',undefined,snapshot.asOf);
  for (const m of sessions) {
    for (const step of m.progress?.steps ?? []) {
      if (step.tone !== 'attention') continue;
      const action = {selection:'market',power:'account',model:'evaluation',order:'order',fill:'order'}[step.key];
      if (action) add(action,(m.market === 'KR' ? '국내' : '미국')+' '+step.label+' · '+step.status,
        step.detail || m.day+' 거래일의 진행 내역을 확인하세요.',m.market,step.at);
    }
  }
  if (snapshot.axReady === false) add('aiops','AI 연결 대기','OpenAI 모델과 키 등록 상태를 확인하세요.');
  for (const delay of snapshot.reportDelays ?? []) {
    add('aiops',delay.day+' 보고서 발행 지연',delay.message);
  }
  const priority=item=>item.orderId?0:item.action==='account'&&!item.market?1:item.action==='aiops'?3:2;
  const at=item=>Date.parse(item.at)||0;
  return items.sort((a,b)=>priority(a)-priority(b)||at(b)-at(a));
}
