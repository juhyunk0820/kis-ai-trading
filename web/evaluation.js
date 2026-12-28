"use strict";
// The desk supplies esc, fmt, clock and the authenticated request helper. Nothing is persisted in the browser.
const evaluationView = (() => {
  const root = document.getElementById("evaluations");
  const blank = () => ({ tab:"trace", h:5, market:"", kind:"", index:0, offset:0, data:null });
  let st = blank(), visit = 0;
  const limit = 50;
  const kinds = { buy:"매수", sell:"매도", hold:"종목 보류", market_hold:"시장 보류", unselected:"미선정", invalid:"판단 미확인" };
  const reasons = { risk:"위험 공시·거래소 지정", unknown:"구매력 미확인", quantity:"주문 가능 수량 초과", budget:"구매 예산 초과",
    reduced:"매수 수량 축소", stopped:"매수 자동 정지" };
  const outcome = { scored:"평가 완료", observed:"관찰 완료", waiting:"평가일 종가 대기", calendar:"거래일 미확인",
    late:"장중 판단 · 시가 비교 제외", unknown_time:"판단 시각 미확인", missing_close:"종목 종가 누락",
    adjustment:"체결가와 수정주가의 비교 기준 미확인", missing_open:"종목 시가 누락", missing_index:"지수 시세 미확인", excluded:"평가 제외" };
  const orderStates = { pending:"오너 확인 대기", accepted:"오너 승인", dismissed:"오너 거절", not_sent:"미전송",
    sending:"전송 중", uncertain:"접수 확인 중", unknown:"최종 상태 미확인", open:"접수", rejected:"거절",
    partial:"부분체결", filled:"전량 체결", cancelled:"취소" };
  const executionStates = { unconfirmed:"체결 상태 미확인", unlinked:"주문 연결 미확인", unobserved:"주문 기록 미확인",
    no_order:"미주문", directed:"오너 지시", awaiting:"오너 확인 대기", rejected:"주문 거절", accepted:"접수 · 미체결",
    partial:"부분 체결", filled:"전량 체결", cancelled:"취소" };
  const lookup = (map, key) => Object.hasOwn(map,key) ? map[key] : "미확인";
  const label = r => lookup(kinds,r.kind) + (r.kind.endsWith("hold") ? " · " + lookup(kinds,r.side) : "");
  const unit = (v,suffix) => Number.isFinite(v) ? fmt(v) + suffix : "—";
  const money = (v,r) => unit(v,r.market === "US" ? " USD" : "원");
  const signed = (v,suffix="%") => Number.isFinite(v)
    ? '<span class="' + (v>0 ? 'ev-pos' : v<0 ? 'ev-neg' : '') + '">' + (v>0 ? '+' : '') + v.toFixed(2) + suffix + '</span>' : "—";
  const at = levels => levels.find(l => l.h === st.h);
  const tag = r => '<span class="ev-tag ' + (r.kind==="buy" ? 'ev-pos' : r.kind==="sell" ? 'ev-neg' : '') + '">' + esc(label(r)) + '</span>';
  const metric = (title,html,caption="") => '<div><dt>' + esc(title) + '</dt><dd>' + html + '</dd><small>' + esc(caption) + '</small></div>';
  const button = (name,key,text,active) => '<button type="button" data-ev-' + name + '="' + key +
    '" aria-pressed="' + active + '">' + esc(text) + '</button>';
  const retry = '<button type="button" data-ev-reload>다시 조회</button>';
  const resetFilter = '<button type="button" data-ev-clear>필터 초기화</button>';
  const canReview = () => snapshot?.mode === "paper" && snapshot.canManageStrategy === true;
  const canCompare = () => snapshot?.canManageStrategy === true && ["paper","fixture"].includes(snapshot.mode);
  const tabs = () => '<div class="ev-switch" role="group" aria-label="평가 화면">' +
    button('tab','trace','판단 추적',st.tab==='trace') + button('tab','stats','성과 집계',st.tab==='stats') +
    (canCompare() ? button('tab','cohorts','장기 비교',st.tab==='cohorts') : '') +
    (canReview() ? button('tab','nav','일별 명세 확인',st.tab==='nav') : '') + '</div>';

  function header(d) {
    const mode = lookup({ fixture:"합성 예시", paper:"KIS 모의계좌", live:"실전계좌" },d.mode);
    return '<div class="ev-toolbar"><div><strong>' + esc(mode) + ' · 읽기 전용</strong>' +
      '<small>자료 기준 ' + esc(clock(d.asOf)) + ' · 평가본 <span title="' + esc(d.revision) + '">' + esc(d.revision.slice(0,10)) + '</span></small></div>' +
      '<button type="button" data-ev-reload>새로고침</button></div>' +
      (d.stale ? '<p class="ev-warn" role="status">최신 평가에 실패해 직전 성공본을 표시합니다. 자료 기준 시각을 확인하세요.</p>' : '') +
      '<div class="ev-toolbar">' + tabs() + '<div class="ev-switch" role="group" aria-label="판단일 포함 거래일 수"><small>판단일 포함</small>' +
      [1,5,20].map(h => button('h',h,h+'거래일',st.h===h)).join('') + '</div></div>';
  }

  function orderText(r) {
    if (r.executionState) {
      const state = lookup(executionStates,r.executionState), o = r.order;
      if (r.executionState==="cancelled" && o?.filled) return "부분 체결 후 취소 · " + fmt(o.filled) + "/" + fmt(o.quantity) + "주";
      if (!o?.quantity || !['partial','filled','cancelled','accepted'].includes(r.executionState)) return state;
      return state + " · " + fmt(o.filled) + "/" + fmt(o.quantity) + "주";
    }
    if (!r.order) return r.blocked && r.blocked!=="reduced" ? "차단 · 미제출" : "주문 기록 없음";
    const o = r.order;
    const status = o.status === "open" && !o.receipt ? "접수 미확인" : lookup(orderStates,o.status);
    return (o.directed ? "오너 개입 · " : "") + status + (o.quantity ? " · " + fmt(o.filled) + "/" + fmt(o.quantity) + "주" : "");
  }

  // Only three end points are provided. Do not draw a continuous price series over missing sessions.
  function chart(r) {
    const series = r.symbol ? [["stockPct","종목"],["indexPct",r.benchmark]] : [["indexPct",r.benchmark]];
    const points = r.levels.flatMap(l => series.map(([key]) => l[key])).filter(Number.isFinite);
    if (!points.length) return "";
    const bound = Math.max(0.01,...points.map(Math.abs));
    return '<figure class="ev-chart"><figcaption>판단일 시가 대비 등락률</figcaption>' + r.levels.map(l =>
      '<div class="ev-period' + (l.h === st.h ? ' ev-current' : '') + '"><b>' + fmt(l.h) + '일</b><div>' +
      series.map(([key,name]) => {
        const v = l[key], length = Number.isFinite(v) ? Math.abs(v)/bound*49 : 0;
        return '<div class="ev-series"><small>' + esc(name) + '</small><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">' +
          '<path d="M50 0V8" stroke="currentColor" stroke-width="1" vector-effect="non-scaling-stroke"/>' +
          '<rect x="' + (v<0 ? 50-length : 50) + '" y="1.5" width="' + length + '" height="5" /></svg>' +
          '<strong>' + signed(v) + '</strong></div>';
      }).join('') + '</div></div>').join('') + '</figure>';
  }

  function detail(r) {
    const level = at(r.levels), action = r.kind==="buy" || r.kind==="sell";
    const reason = r.kind==="unselected" ? "모델에 전달했지만 매매 제안이나 명시적 보류 기록이 없습니다." :
      r.kind==="invalid" ? "종목별 보류 응답을 확인할 수 없어 통계에서 제외했습니다." : r.reason || "저장된 판단 근거가 없습니다.";
    const intro = '<div class="ev-heading"><h2>' + esc(r.name) + '</h2>' + tag(r) +
      (r.legacy ? '<span class="ev-warn">과거 일부 복원</span>' : '') + '</div>' +
      '<p class="ev-meta">' + esc(["현지 거래일 " + r.day,marketName(r.market),r.symbol,r.decidedAt ? clock(r.decidedAt) : "판단 시각 미확인"].filter(Boolean).join(" · ")) + '</p>' +
      '<p class="ev-reason">' + esc(reason) + '</p>' +
      (typeof ontologyView==="undefined"?"":ontologyView.evaluation(r,st.data.asOf)) +
      (r.executionIssue ? '<p class="ev-warn">' + esc(r.executionIssue) + '</p>' : '');
    const audit = '<details class="ev-audit"><summary>판단 당시 자료와 버전</summary>' +
      '<p>모델 ' + esc(r.model || '미확인') + ' · 프롬프트 ' + esc(r.prompt || '미확인') + ' · 전략 ' + esc(r.strategy ?? '미확인') + '</p>' +
      (r.symbol ? '<p>후보 순위 ' + unit(r.rank,'위') + ' · 보유 ' + unit(r.held,'주') + ' · 구매 가능 ' + unit(r.buyable,'주') +
        '<br>종가 기준일 ' + esc(r.closeDay || "미확인") + ' · 전일 대비 ' + signed(r.changePct) + '</p>' : '') +
      (r.order?.observedAt ? '<p>주문 상태 확인 ' + esc(clock(r.order.observedAt)) + '</p>' : '') +
      (r.decisionRef ? '<p>판단 원본 · ' + esc(r.decisionRef) + '</p>' : '') +
      (r.order?.observationRef ? '<p>체결 관측 · ' + esc(r.order.observationRef) + '</p>' : '') +
      (r.evidence.length ? '<p>입력 자료 ID · ' + esc(r.evidence.join(' · ')) + '</p>' : '') + '</details>';
    if (r.kind === "unselected" || r.kind === "invalid") return intro + audit;
    const steps = action ?
      metric("AI 제안",unit(r.proposed,"주"),"지정가 " + money(r.limit,r)) +
      metric("검사 후 수량",unit(r.allowed,"주"),r.blocked ? lookup(reasons,r.blocked) : "") +
      metric("주문·체결",esc(orderText(r)),r.order?.directed ? "자동 주문 집계 제외" : "평균 " + money(r.avg,r)) :
      metric("보류 범위",r.symbol ? "개별 종목" : "시장 전체",lookup(kinds,r.side) + " 제안 없음");
    const basis = r.kind==="sell" ? "지수 − 종목" : "종목 − 지수";
    return intro + '<dl class="ev-steps">' + steps +
      metric(st.h+"일 평가",esc(lookup(outcome,level.state)),level.day || "목표일 미확인") + '</dl>' +
      '<div class="ev-outcome">' + chart(r) + '<dl class="ev-numbers">' +
      (r.symbol ? metric("종목 등락률",signed(level.stockPct),money(level.open,r) + " → " + money(level.close,r)) : "") +
      metric(r.benchmark+" 등락률",signed(level.indexPct),unit(level.indexOpen,"") + " → " + unit(level.indexClose,"")) +
      (action ? metric("방향별 초과 성과",signed(level.relative,"%p"),basis) +
        metric("체결가 기준 방향 성과",signed(level.mark),"평균 체결가 대비") : "") + '</dl></div>' +
      (r.kind==="sell" ? '<p class="ev-realized">비용 차감 전 실현손익 <strong>' + esc(money(r.realized,r)) +
        '</strong> · 매입 단가 ' + esc(money(r.order?.basis,r)) + '</p>' : '') +
      '<p class="ev-meta">' + (action ? (r.kind==="sell" ? "매도 후 하락하면 방향 성과는 양수입니다. " : "") +
        "체결가 기준 성과는 확인된 자동 체결분만 사용합니다. 빈 값은 미확인이거나 해당되지 않는 항목입니다." :
        "보류한 구간의 등락만 관찰합니다. 수익이나 적중으로 집계하지 않습니다.") + '</p>' + audit;
  }

  function filter(key,title,options) {
    return '<select aria-label="' + title + '" data-ev-filter="' + key + '">' +
      Object.entries({"":title,...options}).map(([code,name]) => '<option value="' + esc(code) + '"' +
        (st[key] === code ? " selected" : "") + '>' + esc(name) + '</option>').join("") + '</select>';
  }

  function trace(d) {
    const rows = d.records;
    return '<div class="ev-desk"><section class="panel ev-nav"><div class="ev-filter">' +
      filter("market","전체 시장",{KR:"국내",US:"미국"}) + filter("kind","모든 분류",kinds) + '</div>' +
      '<div class="ev-list" aria-label="판단 목록">' +
      rows.map((r,i) => '<button type="button" data-ev-index="' + i + '" aria-pressed="' + (st.index===i) +
        '"><span><b>' + esc(r.name) + '</b>' + tag(r) + '</span><small>' +
        esc([r.day,marketName(r.market),r.symbol,r.legacy ? "과거" : ""].filter(Boolean).join(" · ")) + '</small></button>').join("") +
      '</div><div class="ev-pages"><button type="button" data-ev-page="-1"' + (!st.offset ? " disabled" : "") +
      '>이전</button><small>' + (rows.length ? fmt(st.offset+1) + "–" + fmt(st.offset+rows.length) : "0") + ' / ' + fmt(d.total) +
      '</small><button type="button" data-ev-page="1"' + (st.offset+rows.length >= d.total ? " disabled" : "") + '>다음</button></div></section>' +
      '<article class="panel ev-detail" aria-live="polite">' + (rows.length ? detail(rows[st.index]) :
        '<p>선택한 조건의 판단 기록이 없습니다.</p>' + resetFilter) + '</article></div>';
  }

  function sample(s,legacy) {
    const name = legacy ? "과거 자료 · 일부 복원" : "자동 매매 · 전체 시장";
    return '<section class="panel"><h2>' + name + '</h2><dl class="ev-steps">' +
      (legacy ? '' : metric('모델 전달',unit(s.inputs,'종목')) + metric('원제안',unit(s.proposals,'건'))) +
      metric('자동 접수',unit(s.accepted,'건')) + metric('체결',unit(s.filled,'건'),'전량 ' + unit(s.full,'건')) +
      metric('평균 초과 성과',signed(s.mean,'%p'),'평가 ' + unit(s.scored,'건')) +
      metric('평균 체결가 기준 성과',signed(s.mark),'체결 평가 ' + unit(s.marked,'건')) + '</dl>' +
      '<p class="ev-meta">자동 매수 ' + fmt(s.buy) + ' · 자동 매도 ' + fmt(s.sell) + ' · 오너 개입 ' + fmt(s.directed) +
      ' · 시장 보류 ' + fmt(s.marketHolds) + (legacy ? ' · 원제안·종목 보류·미선정은 확인할 수 없습니다.' :
        ' · 종목 보류 ' + fmt(s.holds) + ' · 미선정 ' + fmt(s.unselected) + ' · 판단 미확인 ' + fmt(s.invalid)) +
      (s.unlinked != null ? ' · 주문 연결 미확인 ' + fmt(s.unlinked) + ' · 체결 상태 미확인 ' + fmt(s.unconfirmed) : '') + '</p></section>';
  }

  function summary(d) {
    const p = d.portfolio;
    return '<p class="ev-meta">목록 필터와 관계없이 전체 기록을 집계합니다. 판단일 포함 ' + st.h + '거래일 기준입니다.</p>' +
      (d.runCount > d.legacyRuns ? sample(at(d.stats),false) : '') +
      (d.legacyRuns ? sample(at(d.legacyStats),true) : '') +
      '<section class="panel"><h2>모델·프롬프트별 자동 판단</h2>' +
      (d.groups.length ? dataRows(['시장·방향','모델·전략','표본','초과 성과 평균','중앙값','평가 대기'],
        d.groups.map(g => {
          const s = at(g.stats);
          return [esc(marketName(g.market) + ' ' + marketName(g.side)) + '<small>' + esc(g.from + ' ~ ' + g.to) + '</small>',esc(g.model + ' · 전략 ' + (g.strategy ?? '미확인')) +
            '<small>' + esc(g.prompt) + '</small>',unit(s.scored,'건') + ' / ' + unit(s.auto,'건'),signed(s.mean,'%p'),signed(s.median,'%p'),unit(s.waiting,'건')];
        })) : note('모델과 프롬프트를 확인한 자동 판단이 없습니다.')) +
      '<p class="ev-meta">표본은 평가 가능한 건수와 전체 자동 판단 건수입니다. 표본 크기와 기간이 다르면 단순 순위로 비교하기 어렵습니다.</p></section>' +
      '<section class="panel"><h2>계좌 전체 성과</h2>' + note("평가본 기준 · 수동 주문 포함") + '<dl class="ev-steps">' +
      metric("누적 수익률",signed(p.returnPct)) + metric("최대 낙폭",signed(p.drawdownPct)) +
      metric("일간 위험 대비 성과",unit(p.riskAdjusted,"")) + '</dl>' + (p.reason ? note(p.reason) : '') +
      (p.reviewed?.returnPct!=null ? note('명세 확인 구간 ' + p.reviewed.from + ' ~ ' + p.reviewed.to +
        ' · 누적 수익률 ' + p.reviewed.returnPct.toFixed(2) + '% · 순손익 ' + krw(p.reviewed.netPnlKrw)) : '') +
      note("자동 판단 외 주문 · AX " + fmt(d.other.owner) + "건 · 규칙·시그널 " + fmt(d.other.rule) + "건 · 외부 " + fmt(d.other.external) + "건") +
      '</section>';
  }

  function draw(focus) {
    const d = st.data;
    if (!d) return;
    const scroll = root.querySelector(".ev-list")?.scrollTop ?? 0;
    root.innerHTML = header(d) + (d.runCount === 0 ? '<section class="panel"><h2>저장된 판단이 없습니다</h2>' +
      note("첫 장전 판단이 확정되고 평가를 마치면 여기에 표시합니다.") + '</section>' :
      st.tab === "stats" ? summary(d) : trace(d));
    const list = root.querySelector(".ev-list");
    if (list) list.scrollTop = scroll;
    if (focus) root.querySelector(focus)?.focus({preventScroll:true});
  }
  async function load(focus) {
    if (snapshot?.canManageStrategy !== true) return reset();
    const mine = ++visit;
    const q = new URLSearchParams({offset:String(st.offset),limit:String(limit)});
    if (st.data?.revision) q.set('revision',st.data.revision);
    if (st.market) q.set('market',st.market);
    if (st.kind) q.set('kind',st.kind);
    root.innerHTML = '<p role="status">판단과 체결 결과를 조회하고 있습니다.</p>';
    try {
      const d = await request('/api/evaluations?' + q);
      if (mine !== visit || snapshot?.canManageStrategy !== true) return;
      if (d.mode !== snapshot.mode) throw Error('mode mismatch');
      st.data = d;
      st.index = 0;
      st.offset = d.offset;
      draw(focus);
    } catch (e) {
      if (mine !== visit) return;
      st.data = null;
      root.innerHTML = (canCompare() && e.status!==401 && e.status!==403 ? tabs() : '') + '<section class="panel"><p role="alert">' +
        (e.status===409 ? '새 평가본이 나왔습니다. 다시 조회하면 첫 페이지에서 시작합니다.' :
        e.status===503 ? '첫 평가를 불러오지 못했습니다. 잠시 후 다시 조회하세요.' :
        e.status===401 || e.status===403 ? '오너 로그인이 필요합니다.' : '판단 기록을 불러오지 못했습니다.') + '</p>' + retry + '</section>';
    }
  }

  // The statement ledger is independent of the read-only publication. It must work
  // even before the first judgment exists or while the evaluator is unavailable.
  const navPath = "/api/evaluation/nav";
  const timingNames = { none:"입출금 없음", end:"기말", intraday:"장중" };
  const rateText = value => Number.isFinite(value) ? value.toLocaleString('ko-KR',{maximumFractionDigits:6}) : "—";
  const dayButton = (day,caption) => '<button type="button" data-ev-day="' + esc(day) + '"' +
    (day == null ? ' disabled' : '') + '>' + caption + '</button>';
  const selectField = (name,title,choices,value,locked=false) =>
    '<label>' + title + '<select name="' + name + '" required' + (locked ? ' disabled' : '') + '>' +
    '<option value="">선택하세요</option>' + Object.entries(choices).map(([key,caption]) =>
      '<option value="' + key + '"' + (String(value)===key?' selected':'') + '>' + caption + '</option>').join('') + '</select></label>';

  const cohortPath = "/api/evaluation/cohorts";
  const splitNames = {review:"검토", holdout:"검증", pending:"보류"};
  const cohortTitle = c => marketName(c.market) + " · " + c.from + " ~ " + c.to;
  const cohortOrigin = c => lookup({auto:"자동 고정",manual:"수동 고정"},c.kind);
  const cohortCoverage = c => "고정 당시 원본 확인 " + fmt(c.verified) + "/" + unit(c.expected,"회");

  const comparePageSize=10;
  const setPageSize=3;
  const compareAxes={all:'전체',model:'모델',prompt:'프롬프트',strategy:'전략'};
  const compareSplits={...splitNames,pending:'구분 보류'};
  const indexNames={KOSPI:'KOSPI',KOSDAQ:'KOSDAQ',SP500:'S&P 500'};
  function comparePages(attr,length,page,size) {
    if(length<=size)return '';
    const start=page*size;
    return '<div class="ev-pages">' +
      '<button type="button" data-ev-'+attr+'="-1"'+(page===0?' disabled':'')+'>이전</button>' +
      '<small>'+fmt(start+1)+'–'+fmt(Math.min(length,start+size))+' / '+unit(length,'건')+'</small>' +
      '<button type="button" data-ev-'+attr+'="1"'+(start+size>=length?' disabled':'')+'>다음</button></div>';
  }
  const evidenceButton=i=>'<button type="button" class="ev-proof-button" data-ev-evidence="'+i+'">판단 근거</button>';
  const proofGroups={then:"판단 당시",outcome:"이후 결과",document:"관련 자료",limit:"확인 제한"};
  function comparisonProof(reply,body,ref,subject) {
    if(reply.status!=='ready') return note(reply.reason||'선택한 판단의 근거를 조회할 수 없습니다.');
    const expected=[ref,'cohort:'+body.comparisonId,'result:'+body.comparisonDigest];
    const cutoff=Date.parse(body.asOf);
    const facts=new Map(reply.facts.map(f=>[f.id,f]));
    if(reply.market!==body.market || reply.day!==body.day || Date.parse(reply.asOf)!==cutoff ||
      !reply.facts.some(f=>f.field==='decision' && f.subject===subject && f.path.includes(ref)) ||
      !reply.facts.some(f=>f.field==='comparison' && f.subject===subject && f.path.length===3 &&
        expected.every((part,i)=>f.path[i]===part)) ||
      reply.facts.some(f=>!(Date.parse(f.knownAt)<=cutoff) || f.path.some(p=>
        /^(decision|cohort|result):/.test(p)&&!expected.includes(p))) ||
      !reply.claims.length || reply.claims.some(c=>!c.factIds.length||c.factIds.some(id=>!facts.has(id))))
      return note('판단·시각·성과판이 일치하지 않아 근거를 표시하지 않습니다.');
    return Object.entries(proofGroups).map(([group,title])=>{
      const claims=reply.claims.filter(c=>c.group===group);
      if(!claims.length)return '';
      return '<h4>'+title+'</h4>'+claims.map(c=>'<details><summary>'+esc(c.text)+'</summary>' +
        c.factIds.map(id=>{
          const f=facts.get(id);
          return note(id+' · '+clock(f.knownAt)+' · '+f.path.join(' → '));
        }).join('')+'</details>').join('');
    }).join('');
  }
  async function readComparisonProof(index) {
    const c=st.comparison, el=root.querySelector('.ev-comparison-proof');
    if (!c || !el || !canCompare() || st.tab!=='cohorts' || c.axis!=='all' || c.mode!==snapshot.mode ||
        !Number.isSafeInteger(index) || Math.floor(index/comparePageSize)!==c.page) return;
    const row=(c.market?c.data.marketHolds:c.data.rows)[index];
    if(!row)return;
    const token=++c.request, generation=visit;
    const active=()=>st.comparison===c&&token===c.request&&visit===generation&&canCompare()&&c.mode===snapshot.mode;
    el.hidden=false;
    const input=c.market?'market-'+row.side:row.ref;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(row.day)||row.marker!=='plan-'+c.venue+'-'+row.day||
      !(c.market?/^market-(buy|sell)$/:/^S[1-9]\d{0,6}$/).test(input)){
      el.innerHTML=note('판단 식별자를 확인할 수 없습니다.');
      return;
    }
    const ref='decision:'+row.marker+':'+input;
    const subject=c.market?'시장 '+lookup(kinds,row.side):row.symbol;
    const heading='<h3>'+esc(subject+(c.market?' 보류':' · '+lookup(kinds,row.kind)))+' · 판단 근거</h3>'+
      note(row.day+' · 결과 기준 '+clock(c.data.asOf)+' · 저장 기록 조회');
    el.innerHTML=heading+note('선택한 판단과 성과판을 확인하고 있습니다.');
    el.scrollIntoView?.({block:'nearest'});
    try {
      const body={requestId:Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join(''),
        market:c.venue,day:row.day,question:ref+' 판단 근거와 장기 성과, 체결 결과',asOf:c.data.asOf,
        comparisonId:st.cohortId,comparisonDigest:c.data.digest,useModel:false,semantic:false};
      const reply=await request('/api/ai/quality/graph',body);
      if(active())el.innerHTML=heading+comparisonProof(reply,body,ref,subject);
    } catch(err) {
      if(active())el.innerHTML=heading+note([401,403].includes(err.status)?'오너 권한을 확인하세요.':'근거를 확인하지 못했습니다. 시점과 성과판을 다시 확인하세요.');
    }
  }

  function comparisonRows(data) {
    const {market,page,horizon}=st.comparison;
    const list=market?data.marketHolds:data.rows;
    if(!list.length) return note(market?'시장 전체 보류가 없습니다.':'종목별 표본이 없습니다.');
    const start=page*comparePageSize, rows=list.slice(start,start+comparePageSize);
    const table=market?dataRows(['현지 거래일','보류 방향','보류 근거'],rows.map((r,i)=>[
      esc(r.day)+'<small>'+esc(r.marker)+'</small>'+evidenceButton(start+i),lookup(kinds,r.side),esc(r.reason||'근거 미확인')
    ])):dataRows(['종목·판단','현지 판단일','종목','기준 지수','지수 대비','확인 사항'],rows.map((r,i)=>{
      const l=r.levels.find(x=>x.horizon===horizon);
      return ['<strong>'+esc(r.symbol)+'</strong><small>'+lookup(kinds,r.kind)+'</small>'+evidenceButton(start+i),
        esc(r.day)+'<small>'+esc(r.ref)+'</small>',signed(l?.stockPct)+'<small>'+esc(l?.day||'목표일 미확인')+'</small>',
        signed(l?.benchmarkPct)+'<small>'+esc(lookup(indexNames,r.benchmark))+'</small>',signed(l?.relativePct,'%p'),
        esc(l?.reason || (l?'—':'평가 자료 대기'))];
    }));
    return table+comparePages('compare-page',list.length,page,comparePageSize)+
      '<section class="ev-comparison-proof" aria-live="polite" hidden></section>';
  }

  function comparisonAverages(groups) {
    const value=(pct,count,total,suffix)=>signed(count>0?pct:null,suffix)+'<small>'+fmt(count)+'/'+fmt(total)+'건</small>';
    if(!groups.length)return note('집계할 종목이 없습니다.');
    return '<div class="ev-averages">'+dataRows(['판단','종목 평균','지수 대비 평균'],groups.map(g=>[
      lookup(kinds,g.kind),value(g.stockPct,g.stockCount,g.total,'%'),value(g.relativePct,g.paired,g.total,'%p')
    ]))+'</div>';
  }

  const comparisonSets = c => c.data.breakdowns.filter(x=>x.axis===c.axis && x.split===c.split);
  function comparisonBreakdown(c) {
    const sets=comparisonSets(c), start=c.setPage*setPageSize;
    return '<div class="ev-switch ev-comparison-tabs" role="group" aria-label="기간 구분">' +
      Object.entries(compareSplits).map(([key,name])=>button('compare-split',key,name,key===c.split)).join('')+'</div>' +
      note('서로 다른 날짜와 종목에서 관찰한 결과입니다. 같은 시점의 A/B 실험처럼 차이를 해석하기 어렵습니다.') +
      (sets.length ? sets.slice(start,start+setPageSize).map(s=>
        '<section class="ev-set"><details><summary>'+esc(s.label)+' · '+unit(s.sessions,'회')+'</summary>'+
        note(lookup(compareAxes,c.axis)+' 판본 · '+s.key)+'</details>'+
        comparisonAverages(s.groups.filter(g=>g.horizon===c.horizon))+'</section>'
      ).join('')+comparePages('compare-set-page',sets.length,c.setPage,setPageSize):
        note(lookup(compareSplits,c.split)+' 표본이 없습니다.'));
  }

  function comparisonView() {
    const {data,horizon,market,axis}=st.comparison;
    return '<div class="ev-toolbar"><h3>판단 이후 종목 수익률</h3>' +
      '<div class="ev-switch" role="group" aria-label="장기 비교 시점">' +
      [1,5,20].map(h=>button('compare-h',h,h+'거래일',h===horizon)).join('')+'</div></div>' +
      note("판단일 시가부터 해당 거래일 종가까지의 단순 평균입니다. 매도도 주가가 하락하면 음수입니다.") +
      (Array.isArray(data.breakdowns)?'<div class="ev-switch" role="group" aria-label="비교 기준">'+
        Object.entries(compareAxes).map(([key,name])=>button('compare-axis',key,name,key===axis)).join('')+'</div>':'') +
      (axis==='all'?comparisonAverages(data.groups.filter(g=>g.horizon===horizon)):comparisonBreakdown(st.comparison)) +
      note('표본 수는 유효 건수 / 전체 건수입니다. 지수 대비 평균에는 종목과 지수 수익률이 모두 있는 건만 포함합니다.') +
      (axis==='all'?'<div class="ev-switch ev-comparison-tabs" role="group" aria-label="표본 상세">' +
      button('compare-list','stock','종목별 표본 '+unit(data.rows.length,'건'),!market) +
      button('compare-list','market','시장 보류 '+unit(data.marketHolds.length,'건'),market) + '</div>' +
      (market?note('시장 전체 보류는 종목별 평균에서 제외합니다.'):'') + comparisonRows(data):'');
  }

  function changeComparison({evCompareH,evCompareList,evComparePage,evCompareAxis,evCompareSplit,evCompareSetPage}) {
    const c=st.comparison, section=root.querySelector('.ev-comparison');
    if(!canCompare()||!c||st.tab!=='cohorts'||!section)return;
    let focus;
    if([1,5,20].includes(Number(evCompareH))) {
      c.horizon=Number(evCompareH);
      focus='[data-ev-compare-h][aria-pressed="true"]';
    } else if(Array.isArray(c.data.breakdowns) && Object.hasOwn(compareAxes,evCompareAxis)) {
      c.axis=evCompareAxis;
      c.setPage=0;
      focus='[data-ev-compare-axis][aria-pressed="true"]';
    } else if(c.axis!=='all' && Object.hasOwn(compareSplits,evCompareSplit)) {
      c.split=evCompareSplit;
      c.setPage=0;
      focus='[data-ev-compare-split][aria-pressed="true"]';
    } else if(c.axis!=='all' && ['-1','1'].includes(evCompareSetPage)) {
      const next=c.setPage+Number(evCompareSetPage);
      if(next<0||next*setPageSize>=comparisonSets(c).length)return;
      c.setPage=next;
      focus='[data-ev-compare-set-page="'+evCompareSetPage+'"]:enabled';
    } else if(evCompareList==='stock'||evCompareList==='market') {
      c.market=evCompareList==='market';
      c.page=0;
      focus='[data-ev-compare-list][aria-pressed="true"]';
    } else if(['-1','1'].includes(evComparePage)) {
      const list=c.market?c.data.marketHolds:c.data.rows;
      const next=c.page+Number(evComparePage);
      if(next<0||next*comparePageSize>=list.length)return;
      c.page=next;
      focus='[data-ev-compare-page="'+evComparePage+'"]:enabled';
    } else return;
    c.request++;
    section.innerHTML=comparisonView();
    root.querySelector(focus)?.focus({preventScroll:true});
  }

  function revisionPicker(revision) {
    const options=Object.fromEntries(st.revisions.map(r=>[r.digest,clock(r.asOf)+' · '+r.digest.slice(0,10)]));
    const info=note("새 기간을 고정하거나 백그라운드에서 점검할 때 성과판을 저장합니다. 현재 조회는 새 판을 만들지 않습니다.");
    return (st.revisions.length?'<form data-ev-revision class="ev-cohort-form">'+
      selectField('revision','이전 성과판',options,revision)+
      '<button type="submit">저장판 조회</button><p role="alert" class="ev-warn"></p></form>':
      '<p class="ev-warn" role="status">저장된 성과판이 없습니다.</p>') + info;
  }
  const currentCohortButton=id=>'<button type="button" data-ev-cohort="'+esc(id)+'">현재 다시 조회</button>';

  function cohortDetail(d,revision) {
    if (!d.cohort) return note("고정한 기간을 선택하면 거래일별 표본과 보류 사유를 확인할 수 있습니다.");
    const c=d.cohort;
    return '<div class="ev-toolbar"><h2>'+esc(cohortTitle(c))+'</h2>' +
      currentCohortButton(c.id)+'</div>' +
      note([cohortOrigin(c),clock(c.frozenAt),cohortCoverage(c)].join(' · ')) +
      '<details class="ev-audit"><summary>고정 기록 보기</summary>' +
      note('비교 집단 · '+c.id)+note('원본 지문 · '+c.digest)+
      (d.performance?note('평가 지문 · '+d.performance.digest):'')+'</details>' +
      revisionPicker(revision) +
      (d.performance ? '<p class="ev-edition">'+(revision?'저장된 성과판':'현재 성과')+' · '+esc(clock(d.performance.asOf))+'</p>' +
        '<div class="ev-comparison">'+comparisonView()+'</div><h3>거래일별 고정 기록</h3>' :
        '<p class="ev-warn" role="status">성과 자료를 확인할 수 없습니다. 거래일별 고정 기록만 표시합니다.</p>') +
      (d.sessions.length ? dataRows(['현지 거래일','분류','고정 표본 수','현재 원본','확인 사항'],d.sessions.map(s=>[
        esc(s.day)+'<small>'+esc(s.marker)+'</small>',lookup(splitNames,s.split),unit(s.count,'건'),
        s.eligible?'이용 가능':'<span class="ev-warn">이용 보류</span>',
        esc(s.reason||'—')+(s.archived?'<small>원문 별도 보관·정리</small>':'')
      ])) : note('이 기간의 거래 회차가 없습니다.'));
  }

  function displayCohorts(d,revision,previous) {
    const c=d.cohort, items=st.cohorts;
    st.revisions=(d.revisions??[]).filter(r=>/^[a-f0-9]{64}$/.test(r.digest)&&Number.isFinite(Date.parse(r.asOf)));
    st.comparison=d.performance?{data:d.performance,venue:c.market,mode:snapshot.mode,request:0,horizon:previous?.horizon??5,page:0,market:false,
      axis:Array.isArray(d.performance.breakdowns)?previous?.axis??'all':'all',split:previous?.split??'review',setPage:0}:null;
    st.cohortId=c?.id;
    const form='<form data-ev-freeze class="ev-cohort-form">' +
      selectField('market','시장',{KR:'국내',US:'미국'},c?.market ?? st.market) +
      '<label>시작일<input type="date" required name="from" value="'+esc(c?.from)+'"></label>' +
      '<label>종료일<input type="date" required name="to" value="'+esc(c?.to)+'"></label>' +
      '<button class="primary" type="submit">비교 기간 고정</button><p class="ev-warn" role="alert"></p></form>';
    root.innerHTML=tabs() + panel((snapshot.mode==='paper'?'KIS 모의계좌':'합성 예시')+' · 장기 비교',
      note("거래가 끝난 기간을 최대 731일로 선택하세요. 거래일이 3일 미만이면 검토·검증 분류를 보류합니다.") +
      form+(d.note?note(d.note):''),'<button type="button" data-ev-cohort="">목록 새로고침</button>') +
      '<div class="ev-desk"><section class="panel ev-nav"><div class="ev-list" aria-label="고정한 비교 기간">' +
      (items.length ? items.map(item=>
        '<button type="button" data-ev-cohort="'+esc(item.id)+'" aria-pressed="'+(item.id===c?.id)+'">'+
        '<b>'+esc(cohortTitle(item))+'</b><small>'+esc(cohortOrigin(item)+' · '+cohortCoverage(item))+'</small>' +
        '<small>'+esc(clock(item.frozenAt))+'</small></button>').join('') :
        '<p class="ev-empty">아직 고정한 기간이 없습니다.</p>') +
      '</div></section><article class="panel ev-cohort" aria-live="polite">'+cohortDetail(d,revision)+'</article></div>';
  }

  async function openCohorts(id='',form=null,revision='') {
    if(!canCompare() || st.saving) return;
    const alert=form?.querySelector('[role="alert"]');
    let body;
    if(form) {
      const {market,from,to}=Object.fromEntries(new FormData(form));
      const valid=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&
        new Date(value).toISOString().slice(0,10)===value;
      if(!['KR','US'].includes(market)||!valid(from)||!valid(to)||from>to||Date.parse(to)-Date.parse(from)>730*86400000){
        alert.textContent='시장과 시작일, 종료일 순서를 확인하세요.';
        return;
      }
      body={market,from,to};
    }
    const mine=++visit, mode=snapshot.mode;
    const active=()=>mine===visit && canCompare() && snapshot.mode===mode;
    const previous=id===st.cohortId?st.comparison:null;
    st.tab='cohorts';
    st.review=null;
    if(form) {
      st.saving=mine;
      root.inert=true;
      alert.textContent="선택한 기간의 판단 원본을 확인하고 있습니다.";
    } else {
      st.comparison=null;
      st.revisions=[];
      root.innerHTML=tabs()+'<p role="status">고정한 비교 기록을 조회하고 있습니다.</p>';
    }
    try {
      const params=new URLSearchParams();
      if(id)params.set('id',id);
      if(revision)params.set('revision',revision);
      const d=await request(cohortPath+(params.size?'?'+params:''),body);
      if(!active()) return;
      if ((id && d.cohort?.id!==id) || (body && ['market','from','to'].some(k=>d.cohort?.[k]!==body[k]))) {
        const message='요청한 비교 집단이 일치하지 않습니다. 목록을 새로고침하세요.';
        if (alert) { alert.textContent=message; return; }
        throw Error(message);
      }
      if(d.cohort) {
        const list=st.cohorts??[];
        const exists=list.find(c=>c.id===d.cohort.id);
        if(revision && (exists?.digest!==d.cohort.digest || d.performance?.digest!==revision))
          throw Error("요청한 성과판 또는 비교 집단 지문이 일치하지 않습니다.");
        st.cohorts=exists?list.map(c=>c.id===d.cohort.id?d.cohort:c):[d.cohort,...list];
      } else st.cohorts=d.items;
      displayCohorts(d,revision,previous);
      root.querySelector('.ev-list [aria-pressed="true"]')?.scrollIntoView({block:"nearest"});
    } catch (err) {
      if(!active())return;
      if(revision) {
        root.innerHTML=tabs()+'<p role="alert">이전 성과판을 열 수 없습니다. '+
          esc(err.message||'이용 권한과 자료 보관 여부를 확인하세요.')+'</p><div>'+currentCohortButton(id)+'</div>';
      } else if(err.status===401||err.status===403) {
        root.innerHTML='<p role="alert">오너 권한을 확인하세요.</p>';
      } else if(form) {
        alert.textContent=err.status>=400&&err.status<500?err.message:"저장 여부를 확인할 수 없습니다. 목록을 새로고침하세요.";
      } else {
        root.innerHTML=tabs()+'<p role="alert">'+esc(err.message||"비교 기록을 조회할 수 없습니다.")+
          '</p><div><button type="button" data-ev-cohort="">목록 새로고침</button></div>';
      }
    } finally {
      if(st.saving===mine){root.inert=false;st.saving=false;}
    }
  }

  function reviewedPeriod(p) {
    return panel("계좌 전체 성과 · 수동 주문 포함",
      (p ? note(p.from + ' ~ ' + p.to + ' KST · 선택일로 끝나는 연속 확인 구간') +
        '<dl class="ev-steps">' + metric("순손익",krw(p.netPnlKrw)) + metric("누적 수익률",signed(p.returnPct)) +
        metric("최대 낙폭",signed(p.drawdownPct)) + metric("외부 순입출금",krw(p.externalKrw)) +
        metric("수수료",krw(p.feesKrw)) + metric("세금",krw(p.taxKrw)) + '</dl>' +
        (p.reason ? note(p.reason) : '') : note("연속된 평가일의 명세를 확인하면 구간 성과를 계산합니다.")) +
      note("현재 명세를 기준으로 계산합니다. 성과 집계 탭은 발행 시점의 전체 기간을 보여줍니다."));
  }

  function reviewForm(d) {
    const v=d.valuation, last=d.history[0];
    const exposure=v.usdExposure ?? last?.usdExposure;
    const field=(name,title)=> {
      const fx=name==="fx", disabled=fx && exposure!==true;
      const locked=v[name]!=null;
      return '<label>' + title + (locked?' · 증권사':'') + '<input name="' + name + '" type="number" value="' +
        esc(v[name] ?? last?.[name]) + '" min="' + (fx?'0.000001':name==='navKrw'?'0.01':'0') +
        '" step="' + (fx?'0.000001':'0.01') + '" inputmode="decimal" required' +
        (locked?' readonly':'') + (disabled?' disabled':'') + '></label>';
    };
    const history = d.history.length ? '<details class="ev-audit"><summary>정정 이력 · 최신 순</summary>' +
      dataRows(['판본·확인 시각','평가액','수수료 / 세금','미반영 잔액','입금 / 출금','시점','달러 자산·환율'],
        d.history.map(x=>[fmt(x.revision)+'판<small>'+esc(clock(x.reviewedAt))+'</small>',krw(x.navKrw),
          krw(x.feesKrw)+' / '+krw(x.taxKrw),krw(x.outstandingKrw),krw(x.depositKrw)+' / '+krw(x.withdrawalKrw),
          lookup(timingNames,x.timing),x.usdExposure?'보유 · '+rateText(x.fx):'없음'])) + '</details>' : '';
    return panel(d.day+' 명세 · '+(last?fmt(last.revision)+'판 정정':'확인 전'),
      note((v.previousAt?'직전 평가 '+clock(v.previousAt)+' 이후 · ':'최초 평가 · ')+'평가 시각 '+clock(v.at)+' · 모든 금액은 원화입니다. 거래나 비용이 없으면 0을 입력하세요.') +
      (d.revision>d.history.length?note("평가 시각이 바뀌었습니다. 현재 시각과 일치하는 정정 이력만 표시합니다."):'') +
      '<form data-ev-review class="ev-review" autocomplete="off">' +
      '<div class="ev-fields">'+field('navKrw','계좌 전체 평가액')+
      selectField('usdExposure','달러 자산',{true:'보유',false:'없음'},exposure,v.usdExposure!=null)+
      field('fx','원·달러 환율 (1 USD)')+'</div>'+
      '<div class="ev-fields">' + field('feesKrw','직전 평가 후 수수료') + field('taxKrw','직전 평가 후 세금') +
      field('outstandingKrw','미반영 비용 잔액') + '</div>' +
      '<small>평가액에 아직 반영되지 않은 수수료와 세금의 누적 잔액만 입력하세요. 모두 반영됐다면 0원입니다.</small>' +
      '<div class="ev-fields">' + field('depositKrw','직전 평가 후 외부 입금') + field('withdrawalKrw','직전 평가 후 외부 출금') +
      selectField('timing','입출금 시점',timingNames,last?.timing) + '</div>' +
      '<small>금액은 입금과 출금 모두 양수로 입력하고 내부 환전은 제외하세요. 직전 평가와 이번 평가 사이에 장중 입출금이 있으면 해당 구간 수익률 계산을 보류합니다.</small>' +
      '<p class="ev-warn" role="alert"></p><div class="ev-toolbar"><label class="ev-check"><input type="checkbox" name="confirmed" required>' +
      '증권사 명세와 대조했습니다. 이 값은 성과 평가에만 사용합니다.</label>' +
      '<button class="primary" type="submit">' + (last?'정정 저장':'명세 저장') + '</button></div></form>' + history);
  }

  function reviewContent(d,message) {
    st.review=d;
    root.innerHTML = tabs() +
      '<form data-ev-date class="ev-toolbar"><div><strong>KIS 모의계좌 · 일별 명세</strong><small>한국 시간 기준으로 완료된 날짜를 조회합니다.</small></div>' +
      '<div class="ev-switch">'+dayButton(d.previous,'이전')+'<input type="date" required name="day" aria-label="평가일" value="'+esc(d.day)+'">' +
      '<button type="submit">조회</button>'+dayButton(d.next,'다음')+dayButton('','최근')+'</div></form>' +
      (message ? '<div class="ev-warn" role="status">'+esc(message)+'</div>' : '') +
      (d.day && typeof navBatch!=="undefined" ? navBatch.html : "") +
      (d.valuation ? reviewedPeriod(d.period) + reviewForm(d) : panel("평가 기록 없음",note("해당 날짜에는 확인할 계좌 평가가 없습니다.")));
    const batch=root.querySelector("[data-nav-batch]");
    if (batch) navBatch.mount(batch,navPath+"?batch=1&day="+encodeURIComponent(d.day),readStatement,saveBatch);
  }

  async function saveBatch(path,rows) {
    if (!canReview() || st.tab!=="nav" || st.saving || !st.review || root.querySelector("[data-ev-date] input").value!==st.review.day)
      throw Error("평가일을 다시 조회하세요.");
    const mine=++visit;
    st.saving=mine;
    root.inert=true;
    try {
      const result=await request(path,{confirmed:true,rows});
      if (mine!==visit || !canReview()) return;
      st.data=null;
      return openReview(st.review.day,result.saved+"일 명세를 저장했습니다.");
    } catch(error) {
      if (mine!==visit || !canReview()) return;
      if (error.status===409) return openReview(st.review.day,"명세 또는 평가 시각이 변경되어 전체 저장을 취소했습니다. 새 양식을 받아 주세요.");
      if ([400,401,403,422].includes(error.status)) throw error;
      throw Error("저장 결과를 확인할 수 없습니다. 일별 명세를 다시 조회하세요.");
    } finally {
      if (st.saving===mine) { root.inert=false; st.saving=false; }
    }
  }

  async function openReview(day='',message='') {
    if (!canReview()) return reset();
    const mine=++visit;
    st.tab='nav';
    st.review=null;
    root.innerHTML=tabs()+'<p role="status">일별 명세를 불러오는 중입니다.</p>';
    try {
      const d=await request(navPath+(day?'?day='+encodeURIComponent(day):''));
      if (mine!==visit || !canReview()) return;
      reviewContent(d,message);
    } catch (e) {
      if (mine!==visit || !canReview()) return;
      root.innerHTML=tabs()+'<p role="alert">'+esc(message || '평가일을 확인하고 다시 조회하세요.')+' '+esc(e.message)+'</p>' +
        '<div>'+dayButton(day,'다시 조회')+'</div>';
    }
  }

  function readStatement(d,x) {
    const v=d.valuation;
    if (x.confirmed!=='on') throw Error('증권사 명세와 대조한 뒤 확인해 주세요.');
    const body={day:d.day,valuationAt:v.at,expectedRevision:d.revision,confirmed:true,timing:x.timing};
    if(v.previousAt)body.previousAt=v.previousAt;
    if (v.usdExposure==null && !['true','false'].includes(x.usdExposure)) throw Error('달러 자산 보유 여부를 선택하세요.');
    body.usdExposure=v.usdExposure ?? (x.usdExposure==='true');
    for(const name of ['navKrw','feesKrw','taxKrw','outstandingKrw','depositKrw','withdrawalKrw','fx']){
      if(name==='fx' && !body.usdExposure){body.fx=null;continue;}
      const raw=v[name] ?? x[name], value=Number(raw);
      const valid=name==='fx'?/^\d+(\.\d{1,6})?$/:/^\d+(\.\d{1,2})?$/;
      if (!valid.test(String(raw)) || !Number.isFinite(value) || (!value && (name==='navKrw'||name==='fx')))
        throw Error('금액을 확인하세요. 원화는 소수 둘째 자리, 환율은 여섯째 자리까지 입력할 수 있습니다.');
      body[name]=value;
    }
    if (!Object.hasOwn(timingNames,x.timing) || ((body.depositKrw===0 && body.withdrawalKrw===0)!==(x.timing==='none')))
      throw Error('입금과 출금이 모두 0원일 때만 입출금 없음을 선택하세요.');
    return body;
  }

  root.addEventListener("input", e=>{
    if (e.target.name==='day' && st.review) {
      const button=root.querySelector('[data-ev-review] button[type="submit"]');
      if(button)button.disabled=e.target.value!==st.review.day;
      return;
    }
    const form=e.target.closest('form[data-ev-review]');
    if (!form || e.target.name==='confirmed') return;
    form.elements.namedItem('confirmed').checked=false;
    if (e.target.name==='usdExposure') form.elements.namedItem('fx').disabled=e.target.value!=='true';
  });
  root.addEventListener("submit",async e=>{
    e.preventDefault();
    const f=e.target;
    if(f.dataset.evRevision!=null && st.tab==='cohorts' && canCompare() && st.cohortId) {
      const {revision}=Object.fromEntries(new FormData(f));
      if(!st.revisions?.some(r=>r.digest===revision)) {
        f.querySelector('[role="alert"]').textContent='저장한 성과판을 선택하세요.';
        return;
      }
      return openCohorts(st.cohortId,null,revision);
    }
    if (f.dataset.evFreeze!=null && st.tab==='cohorts') return openCohorts('',f);
    if (!canReview() || st.tab!=='nav' || st.saving) return;
    const x=Object.fromEntries(new FormData(f));
    if (f.dataset.evDate!=null) return openReview(x.day);
    if (f.dataset.evReview==null || !st.review?.valuation) return;
    const date=root.querySelector('[data-ev-date] input');
    if (date && date.value!==st.review.day) return;
    const mine=++visit;
    const alert=f.querySelector('[role="alert"]');
    try {
      const body=readStatement(st.review,x);
      st.saving=mine;
      root.inert=true;
      alert.textContent='명세를 저장하고 있습니다.';
      const d=await request(navPath,body);
      if (mine!==visit || !canReview()) return;
      st.data=null;
      reviewContent(d,'명세를 저장했습니다.');
    } catch(err) {
      if (mine!==visit || !canReview()) return;
      if(err.status===409) return openReview(st.review.day,'평가 또는 정정 이력이 바뀌어 저장하지 않았습니다. 최신 명세를 다시 확인하세요.');
      alert.textContent=([400,401,403,422].includes(err.status) || !st.saving) ? err.message : '저장 여부를 확인할 수 없습니다. 다시 조회해 정정 이력을 확인하세요.';
    } finally {
      if (st.saving===mine) { root.inert=false; st.saving=false; }
    }
  });

  root.addEventListener("change", e => {
    const key = e.target.dataset.evFilter;
    if (key !== "market" && key !== "kind") return;
    st[key] = e.target.value;
    st.offset = 0;
    void load('[data-ev-filter="' + key + '"]');
  });
  root.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    const { evH, evTab, evIndex, evPage, evReload, evClear, evDay } = b.dataset;
    if (st.saving || (evTab==='nav' && st.tab==='nav' && st.review)) return;
    if (b.dataset.evEvidence!=null) return void readComparisonProof(Number(b.dataset.evEvidence));
    if (Object.keys(b.dataset).some(key=>key.startsWith('evCompare'))) return changeComparison(b.dataset);
    if (evTab==='cohorts' || b.dataset.evCohort!=null) return void openCohorts(b.dataset.evCohort);
    if (evTab && st.tab==='cohorts') st.comparison=null;
    if (evDay!=null || evTab==='nav') return void openReview(evDay);
    if (evTab && (st.tab==='nav' || st.tab==='cohorts' || !st.data)) {
      visit++;
      st.tab=evTab;
      st.review=null;
      return void load();
    }
    if (evReload != null) { st.offset = 0; st.data = null; return void load(); }
    if (evClear != null) { st.kind = st.market = ""; st.offset = 0; return void load(); }
    if (evPage) { st.offset = Math.max(0,st.offset + Number(evPage)*limit); return void load(); }
    if (evIndex != null) st.index = Number(evIndex);
    else if (evH) st.h = Number(evH);
    else if (evTab) st.tab = evTab;
    else return;
    draw(evIndex != null ? '[data-ev-index="'+st.index+'"]' : evH ? '[data-ev-h="'+st.h+'"]' : '[data-ev-tab="'+st.tab+'"]');
  });
  function reset() { visit++; root.inert=false; st = blank(); root.replaceChildren(); }
  function openTab(tab) {
    if(st.saving)return;
    if(tab==='nav' && canReview()) return openReview(st.review?.day);
    if(tab==='cohorts' && canCompare()) return openCohorts(st.cohortId);
    if(!['stats','trace'].includes(tab))return;
    st.tab=tab;
    st.review=st.comparison=null;
    return load();
  }
  return {openTab,open:()=>st.tab==='nav'?openReview(st.review?.day):st.tab==='cohorts'?openCohorts(st.cohortId):load(),openReview,reset};
})();
