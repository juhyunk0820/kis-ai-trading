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

  function header(d) {
    const mode = lookup({ fixture:"합성 예시", paper:"KIS 모의계좌", live:"실전계좌" },d.mode);
    return '<div class="ev-toolbar"><div><strong>' + esc(mode) + ' · 읽기 전용</strong>' +
      '<small>자료 기준 ' + esc(clock(d.asOf)) + ' · 평가본 <span title="' + esc(d.revision) + '">' + esc(d.revision.slice(0,10)) + '</span></small></div>' +
      '<button type="button" data-ev-reload>새로고침</button></div>' +
      (d.stale ? '<p class="ev-warn" role="status">최신 평가에 실패해 직전 성공본을 표시합니다. 자료 기준 시각을 확인하세요.</p>' : '') +
      '<div class="ev-toolbar"><div class="ev-switch" role="group" aria-label="평가 화면">' +
      button('tab','trace','판단 추적',st.tab==='trace') + button('tab','stats','성과 집계',st.tab==='stats') +
      '</div><div class="ev-switch" role="group" aria-label="판단일 포함 거래일 수"><small>판단일 포함</small>' +
      [1,5,20].map(h => button('h',h,h+'거래일',st.h===h)).join('') + '</div></div>';
  }

  function orderText(r) {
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
      (typeof ontologyView==="undefined"?"":ontologyView.evaluation(r));
    const audit = '<details class="ev-audit"><summary>판단 당시 자료와 버전</summary>' +
      '<p>모델 ' + esc(r.model || '미확인') + ' · 프롬프트 ' + esc(r.prompt || '미확인') + ' · 전략 ' + esc(r.strategy ?? '미확인') + '</p>' +
      (r.symbol ? '<p>후보 순위 ' + unit(r.rank,'위') + ' · 보유 ' + unit(r.held,'주') + ' · 구매 가능 ' + unit(r.buyable,'주') +
        '<br>종가 기준일 ' + esc(r.closeDay || "미확인") + ' · 전일 대비 ' + signed(r.changePct) + '</p>' : '') +
      (r.order?.observedAt ? '<p>주문 상태 확인 ' + esc(clock(r.order.observedAt)) + '</p>' : '') +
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
        ' · 종목 보류 ' + fmt(s.holds) + ' · 미선정 ' + fmt(s.unselected) + ' · 판단 미확인 ' + fmt(s.invalid)) + '</p></section>';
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
      '<section class="panel"><h2>계좌 전체 성과</h2><dl class="ev-steps">' +
      metric("누적 수익률",signed(p.returnPct)) + metric("최대 낙폭",signed(p.drawdownPct)) +
      metric("일간 위험 대비 성과",unit(p.riskAdjusted,"")) + '</dl>' + (p.reason ? note(p.reason) : '') +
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
      root.innerHTML = '<section class="panel"><p role="alert">' +
        (e.status===409 ? '새 평가본이 나왔습니다. 다시 조회하면 첫 페이지에서 시작합니다.' :
        e.status===503 ? '첫 평가를 불러오지 못했습니다. 잠시 후 다시 조회하세요.' :
        e.status===401 || e.status===403 ? '오너 로그인이 필요합니다.' : '판단 기록을 불러오지 못했습니다.') + '</p>' + retry + '</section>';
    }
  }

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
    const { evH, evTab, evIndex, evPage, evReload, evClear } = b.dataset;
    if (evReload != null) { st.offset = 0; st.data = null; return void load(); }
    if (evClear != null) { st.kind = st.market = ""; st.offset = 0; return void load(); }
    if (evPage) { st.offset = Math.max(0,st.offset + Number(evPage)*limit); return void load(); }
    if (evIndex != null) st.index = Number(evIndex);
    else if (evH) st.h = Number(evH);
    else if (evTab) st.tab = evTab;
    else return;
    draw(evIndex != null ? '[data-ev-index="'+st.index+'"]' : evH ? '[data-ev-h="'+st.h+'"]' : '[data-ev-tab="'+st.tab+'"]');
  });
  function reset() { visit++; st = blank(); root.replaceChildren(); }
  return {open:load,reset};
})();
