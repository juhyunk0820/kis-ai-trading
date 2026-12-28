"use strict";
// 시그널: 시장 신호 (market-wide signals, no orders) and 신호 성적표, then proposals from strategies switched on.
// Adopting a strategy proposal creates an order candidate; rejecting records a reason.
const signalsView = (() => {
  const root = document.getElementById("signals");
  const fresh = () => ({ tab: "market", market: "", data: null, error: "", busy: "", editing: null, rejecting: null, notice: "",
    mkt: "KR", kind: "", period: "1y", day: null, score: null });
  const periods = { "3m": "최근 3개월", "1y": "1년", "3y": "3년", "5y": "5년" };
  const opText = (o) => ({ ">": "&gt;", "<": "&lt;" })[o] ?? esc(o);
  let st = fresh(), visit = 0;
  const reasons = { price: "비싸서", evidence: "근거 부족", weight: "비중 초과", other: "다른 이유" };
  const statusNames = { open: "판단 대기", adopted: "채택", rejected: "거절", expired: "만료" };
  const orderNames = { not_sent: "장 시작 대기", sending: "전송 중", open: "접수", partial: "부분 체결", filled: "체결", cancelled: "취소", canceled: "취소", rejected: "거절", uncertain: "확인 중", unknown: "최종 상태 확인 필요" };
  const num = (v, d = 2) => (v == null ? "—" : Number(v).toLocaleString("ko-KR", { maximumFractionDigits: d }));
  const pct = (v) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%");
  const tone = (v) => (v == null || Number(v) === 0 ? "" : Number(v) > 0 ? "up" : "down");
  const unit = (m) => (m === "KR" ? "원" : " USD");
  const when = (t) => new Date(t).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

  const intentNames = { new: "처리 대기", routed: "주문 후보로 보냄", proposed: "제안 카드로 올림", held: "보류", expired: "만료", cancelled: "채택 해제로 취소" };
  function card(x) {
    const side = x.side === "buy" ? '<span class="sig-badge buy">매수</span>' : '<span class="sig-badge sell">매도</span>';
    const amount = x.quantity ? num(x.quantity * x.limitPrice, 0) + unit(x.market) : "수량은 채택할 때 정함";
    const fig = (v) => num(v, Math.abs(v) >= 1000 ? 0 : 2);
    const evidence = x.checks?.length
      ? x.checks.map((k) => '<span class="' + (k.pass ? "gain" : "down") + '">' + (k.pass ? "✓" : "✗") + "</span> " + esc(k.label) +
        (k.value == null ? "" : " (" + fig(k.value) + (k.target == null ? "" : " / " + fig(k.target)) + ")")).join(" · ")
      : (x.evidence ?? []).map((e) => esc(e.label) + " " + fig(e.value)).join(" · ");
    // 채택 전략의 매매 의도: the router (AX) owns the signal while the intent waits, was sent or was proposed.
    const intent = x.intentMode ? '<p class="meta"><span class="chip rec-chip">채택 전략 · ' + (x.intentMode === "auto" ? "자동" : "알림") + "</span> " +
      esc(intentNames[x.intentStatus] ?? x.intentStatus ?? "") + (x.intentNote ? " · " + esc(x.intentNote) : "") + "</p>" : "";
    const routed = !!x.intentMode && ["new", "routed", "proposed"].includes(x.intentStatus);
    const graded = x.grade ? '<span class="grade-badge small grade-' + esc(x.grade) + '">' + esc(x.grade) + "</span> 검증 " + pct(x.testReturnPct) + " · 낙폭 " + pct(x.testDrawdownPct) : "검증 결과 없음";
    let actions = "";
    if (x.status === "open" && !routed) {
      if (st.editing === x.id) actions = '<div class="controls sig-edit"><label>수량<input type="number" min="1" step="1" id="sigQty" value="' + (x.quantity || "") + '"></label>' +
        '<label>지정가<input type="number" min="0" step="any" id="sigPrice" value="' + x.limitPrice + '"></label>' +
        '<button type="button" class="primary" data-adopt="' + x.id + '"' + (st.busy ? " disabled" : "") + '>이 조건으로 채택</button><button type="button" data-cancel>취소</button></div>';
      else if (st.rejecting === x.id) actions = '<div class="controls"><span class="meta">거절 이유</span>' +
        Object.entries(reasons).map(([k, v]) => '<button type="button" class="chip" data-reject="' + x.id + '" data-reason="' + k + '"' + (st.busy ? " disabled" : "") + ">" + v + "</button>").join("") +
        '<button type="button" data-cancel>취소</button></div>';
      else actions = '<div class="controls">' + (x.quantity ? '<button type="button" class="primary" data-adopt="' + x.id + '"' + (st.busy ? " disabled" : "") + ">채택하기</button>" : "") +
        '<button type="button" data-edit="' + x.id + '">' + (x.quantity ? "수량/가격 바꿔 채택" : "수량 정해 채택") + '</button><button type="button" data-rejecting="' + x.id + '">거절</button>' +
        '<button type="button" data-chart="' + esc(x.symbol) + '" data-chart-market="' + x.market + '">차트 보기</button></div>';
    } else {
      const outcome = x.outcomes ? [1, 5, 20].map((h) => h + "일 " + '<span class="' + tone(x.outcomes[h]) + '">' + pct(x.outcomes[h]) + "</span>").join(" · ") : "사후 수익 집계 전";
      actions = '<p class="meta">' + esc(statusNames[x.status]) + (x.decision === "adopt" ? " · " + num(x.decidedQuantity, 0) + "주 @ " + num(x.decidedPrice) + unit(x.market) +
        " · 주문 " + esc(orderNames[x.orderStatus] ?? (x.orderStatus ? x.orderStatus : "후보 등록")) : "") +
        (x.decision === "reject" ? " · " + esc(reasons[x.reasonCode] ?? "") + (x.note ? " · " + esc(x.note) : "") : "") + "</p><p class=\"meta\">시그널 이후 " + outcome + "</p>";
    }
    return '<article class="sig-card"><div class="sig-head"><div>' + side + " <strong>" + esc(x.name) + '</strong> <span class="meta">' + esc(x.symbol) + "</span></div>" +
      '<span class="meta">일봉 ' + esc(x.barDay) + " 마감 기준</span></div>" +
      '<p class="meta">' + esc(x.strategyName + " v" + x.version) + " · " + graded + "</p>" +
      '<div class="sig-numbers"><div><span class="meta">기준가</span><b>' + num(x.referencePrice) + unit(x.market) + '</b></div><div><span class="meta">제안 지정가</span><b>' + num(x.limitPrice) + unit(x.market) +
      '</b></div><div><span class="meta">수량</span><b>' + (x.quantity ? num(x.quantity, 0) + "주" : "—") + '</b></div><div><span class="meta">금액</span><b>' + amount + "</b></div></div>" +
      "<p>" + esc(x.reason) + (evidence ? ' <span class="meta">' + evidence + "</span>" : "") + "</p>" + intent +
      (x.risk?.length ? '<p class="status-note">위험 공시·지정: ' + esc(x.risk.map((f) => f.label + (f.date ? " " + f.date : "")).join(", ")) + ". 자동 매수에서는 빠지는 종목입니다. 채택은 직접 판단하세요.</p>" : "") +
      '<p class="meta">주문일 ' + esc(x.tradingDate) + " · 유효 기한 " + esc(when(x.expiresAt)) + "</p>" + actions + "</article>";
  }

  const checks = (list) => (list ?? []).map((k) => '<span class="sig-check">' + esc(k.label) + " " + num(k.value, Math.abs(k.value) >= 1000 ? 0 : 2) + " " + opText(k.op) + " " +
    esc(k.refLabel) + " " + num(k.ref, Math.abs(k.ref) >= 1000 ? 0 : 2) + (k.pass ? ' <span class="gain">✓</span>' : "") + "</span>").join("");
  function record(k) {
    if (!k || !k.n[1]) return "성적 집계 전";
    return "5일 뒤 평균 " + '<span class="' + tone(k.avg[1]) + '">' + pct(k.avg[1]) + "</span> · 지수 대비 " + '<span class="' + tone(k.excess5) + '">' +
      (k.excess5 == null ? "—" : (k.excess5 > 0 ? "+" : "") + Number(k.excess5).toFixed(2) + "%p") + "</span> · 적중 " + (k.hit5 == null ? "—" : Number(k.hit5).toFixed(0) + "%") + " · " + num(k.n[1], 0) + "건";
  }
  function marketTab() {
    const d = st.day, sc = st.score, by = Object.fromEntries((sc?.kinds ?? []).map((k) => [k.kind, k]));
    const kinds = (sc?.kinds ?? []).map((k) => k.kind);
    const head = '<div class="controls sig-toggle" role="group" aria-label="시장">' + [["KR", "국내"], ["US", "미국"]].map(([m, l]) =>
      '<button type="button" data-mkt="' + m + '" aria-pressed="' + (st.mkt === m) + '">' + l + "</button>").join("") + "</div>";
    if (!d) return head + note("시장 신호를 불러오는 중입니다.");
    const chips = '<div class="controls sig-kinds"><button type="button" class="chip" data-kind="" aria-pressed="' + !st.kind + '">전체 ' + num(Object.values(d.counts).reduce((a, b) => a + b, 0), 0) + "</button>" +
      kinds.filter((k) => d.counts[k]).map((k) => '<button type="button" class="chip" data-kind="' + k + '" aria-pressed="' + (st.kind === k) + '">' + esc(by[k].label) + " " + num(d.counts[k], 0) + "</button>").join("") + "</div>";
    const groups = new Map();
    for (const x of d.items) { if (!groups.has(x.kind)) groups.set(x.kind, []); groups.get(x.kind).push(x); }
    const body = [...groups].map(([kind, list]) => {
      const k = by[kind], shown = st.kind ? list : list.slice(0, 8);
      return '<section class="sig-group"><div class="sig-head"><div>' + '<span class="sig-badge ' + (k?.side ?? "buy") + '">' + (k?.side === "sell" ? "매도" : "매수") + "</span> <strong>" + esc(k?.label ?? kind) +
        '</strong> <span class="meta">' + num(d.counts[kind] ?? list.length, 0) + '종목</span></div><span class="meta">지난 1년 ' + record(k) + "</span></div>" +
        '<p class="meta">' + esc(k?.about ?? "") + "</p>" +
        '<div class="tablewrap"><table class="sig-table sig-list"><thead><tr><th>종목</th><th>종가</th><th>근거</th><th></th></tr></thead><tbody>' +
        shown.map((x) => "<tr><td><strong>" + esc(x.name) + '</strong> <span class="meta">' + esc(x.symbol) + "</span>" + (x.held ? ' <span class="chip mine">보유</span>' : "") + "</td>" +
          "<td>" + num(x.close) + unit(d.market) + '</td><td class="sig-checks">' + checks(x.checks) + '</td><td><button type="button" data-chart="' + esc(x.symbol) + '" data-chart-market="' + d.market + '">차트</button></td></tr>').join("") +
        "</tbody></table></div>" + (!st.kind && list.length > shown.length ? '<button type="button" data-kind="' + kind + '">' + esc(k?.label ?? kind) + " " + num(d.counts[kind], 0) + "종목 모두 보기</button>" : "") + "</section>";
    }).join("");
    return head + '<p class="meta">' + esc(d.note) + " · " + esc(d.timing) + "</p>" + (d.day ? chips : "") +
      (body || note(d.day ? "이 날짜에 해당하는 신호가 없습니다." : d.note));
  }
  function scoreTab() {
    const sc = st.score;
    const head = '<div class="controls"><div class="controls sig-toggle" role="group" aria-label="시장">' + [["KR", "국내"], ["US", "미국"]].map(([m, l]) =>
      '<button type="button" data-mkt="' + m + '" aria-pressed="' + (st.mkt === m) + '">' + l + "</button>").join("") + '</div><div class="controls sig-toggle" role="group" aria-label="기간">' +
      Object.entries(periods).map(([p, l]) => '<button type="button" data-period="' + p + '" aria-pressed="' + (st.period === p) + '">' + l + "</button>").join("") + "</div></div>";
    if (!sc) return head + note("신호 성적표를 불러오는 중입니다.");
    const cell = (v) => '<td class="' + tone(v) + '">' + pct(v) + "</td>";
    return head + '<p class="meta">' + esc(sc.from) + " ~ " + esc(sc.to) + " · " + esc(sc.note) + "</p>" +
      '<div class="tablewrap"><table class="sig-table"><thead><tr><th>신호</th><th>발생</th><th>1일 뒤</th><th>5일 뒤</th><th>20일 뒤</th><th>5일 적중</th><th>지수 대비(5일)</th><th>판정</th></tr></thead><tbody>' +
      sc.kinds.map((k) => '<tr><td><span class="sig-badge ' + k.side + '">' + (k.side === "sell" ? "매도" : "매수") + "</span> " + esc(k.label) + "</td><td>" + num(k.count, 0) + '<span class="meta"> · ' + num(k.symbols, 0) + "종목</span></td>" +
        cell(k.avg[0]) + cell(k.avg[1]) + cell(k.avg[2]) + "<td>" + (k.hit5 == null ? "—" : Number(k.hit5).toFixed(0) + "%") + "</td>" +
        '<td class="' + tone(k.excess5) + '">' + (k.excess5 == null ? "—" : (k.excess5 > 0 ? "+" : "") + Number(k.excess5).toFixed(2) + "%p") + '</td><td class="sig-verdict">' + esc(k.verdict) + "</td></tr>").join("") +
      "</tbody></table></div><p class=\"meta\">과거 일봉을 채우는 중에는 표본이 적습니다. 성적이 좋은 신호는 다음 단계에서 청산 규칙과 묶어 추천 전략으로 검증합니다.</p>";
  }
  function draw() {
    if (root.hidden) return;
    const d = st.data, c = d?.counts ?? {};
    const tabs = [["market", "시장 신호"], ["score", "신호 성적표"], ["today", "내 전략 · 판단 대기" + (c.open ? " " + c.open : "")], ["pending", "실행 대기"], ["history", "지난 시그널"]];
    const tablist = '<div class="controls" role="tablist" aria-label="시그널 구분">' +
      tabs.map(([k, l]) => '<button type="button" role="tab" data-tab="' + k + '" aria-selected="' + (st.tab === k) + '">' + l + "</button>").join("") + "</div>";
    if (st.tab === "market" || st.tab === "score") {
      root.innerHTML = '<section class="panel"><div class="panel-head">' + tablist + '<div class="controls"><button type="button" data-refresh>새로고침</button></div></div>' +
        (st.error ? '<p class="status-note" role="alert">' + esc(st.error) + "</p>" : "") + (st.tab === "market" ? marketTab() : scoreTab()) + "</section>";
      return;
    }
    root.innerHTML = '<section class="panel"><div class="panel-head">' + tablist + '<div class="controls"><select id="sigMarket"><option value="">전체 시장</option><option value="KR"' + (st.market === "KR" ? " selected" : "") + '>국내</option><option value="US"' +
      (st.market === "US" ? " selected" : "") + '>미국</option></select><button type="button" data-refresh>새로고침</button></div></div>' +
      '<p class="meta">' + esc(d?.note ?? "") + " · 직접 채택한 시그널은 지시 주문입니다. 모의계좌에서는 자율 주문 일시중지 중에도 정규장에 검사 후 전송될 수 있습니다. 비상 정지는 모든 신규 주문을 막습니다. 실전은 시장·후보에서 추가 승인이 필요합니다.</p>" +
      (st.notice ? '<p class="gain" role="status">' + esc(st.notice) + "</p>" : "") +
      (st.error ? '<p class="status-note" role="alert">' + esc(st.error) + "</p>" : "") +
      (!d ? note("시그널을 불러오는 중입니다.") : d.items.length ? '<div class="sig-cards">' + d.items.map(card).join("") + "</div>" :
        note(st.tab === "today" ? "지금 판단할 시그널이 없습니다. 전략 보관함에서 결과 카드를 열고 \"시그널로 켜기\"를 누르면 장 마감 뒤 이곳에 나타납니다." : "해당하는 시그널이 없습니다.")) + "</section>";
  }
  async function load() {
    const mine = ++visit;
    if (st.tab === "market" || st.tab === "score") {
      try {
        const m = "?market=" + st.mkt;
        const [day, score] = await Promise.all([
          st.tab === "market" ? request("/api/market-signals" + m + (st.kind ? "&kind=" + st.kind : "")) : null,
          request("/api/market-signals/scorecard" + m + "&period=" + (st.tab === "market" ? "1y" : st.period)),
        ]);
        if (mine === visit) { st.day = day; st.score = score; st.error = ""; }
      } catch (e) { if (mine === visit) st.error = e.message; }
      if (mine === visit) draw();
      return;
    }
    try {
      const q = "?tab=" + st.tab + (st.market ? "&market=" + st.market : "");
      const d = await request("/api/signals" + q);
      if (mine === visit) { st.data = d; st.error = ""; }
    } catch (e) { if (mine === visit) st.error = e.message; }
    if (mine === visit) draw();
  }
  async function decide(id, body, done) {
    st.busy = id; st.error = ""; draw();
    try { const r = await request("/api/signals/" + id, body); st.notice = done(r); st.editing = st.rejecting = null; }
    catch (e) { st.error = e.message; }
    st.busy = ""; await load();
  }
  root.addEventListener("change", (e) => { if (e.target.id === "sigMarket") { st.market = e.target.value; st.data = null; draw(); void load(); } });
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    if (b.dataset.tab) { st.tab = b.dataset.tab; st.data = null; st.day = st.score = null; st.notice = ""; draw(); void load(); return; }
    if (b.dataset.mkt) { st.mkt = b.dataset.mkt; st.kind = ""; st.day = st.score = null; draw(); void load(); return; }
    if (b.dataset.period) { st.period = b.dataset.period; st.score = null; draw(); void load(); return; }
    if ("kind" in b.dataset) { st.kind = b.dataset.kind; st.day = null; draw(); void load(); return; }
    if (b.hasAttribute("data-refresh")) { void load(); return; }
    if (b.hasAttribute("data-cancel")) { st.editing = st.rejecting = null; draw(); return; }
    if (b.dataset.edit) { st.editing = b.dataset.edit; st.rejecting = null; draw(); return; }
    if (b.dataset.rejecting) { st.rejecting = b.dataset.rejecting; st.editing = null; draw(); return; }
    if (b.dataset.chart) { navigate("markets"); marketView.show(b.dataset.chartMarket, b.dataset.chart); return; }
    if (b.dataset.adopt) {
      const body = { decision: "adopt" };
      if (st.editing === b.dataset.adopt) { body.quantity = Number(document.getElementById("sigQty").value); body.price = Number(document.getElementById("sigPrice").value); }
      void decide(b.dataset.adopt, body, (r) => "채택했습니다. " + r.tradingDate + " 주문 후보로 등록했습니다.");
      return;
    }
    if (b.dataset.reject) void decide(b.dataset.reject, { decision: "reject", reason: b.dataset.reason }, () => "거절 이유를 기록했습니다. 사후 수익은 계속 채점합니다.");
  });
  function open() { st.notice = ""; draw(); void load(); }
  function reset() { visit++; st = fresh(); root.innerHTML = ""; }
  return { open, reset };
})();
