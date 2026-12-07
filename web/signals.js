"use strict";
// 시그널: proposals from strategies switched on. Adopting creates an order candidate; rejecting records a reason.
const signalsView = (() => {
  const root = document.getElementById("signals");
  const fresh = () => ({ tab: "today", market: "", data: null, error: "", busy: "", editing: null, rejecting: null, notice: "" });
  let st = fresh(), visit = 0;
  const reasons = { price: "비싸서", evidence: "근거 부족", weight: "비중 초과", other: "다른 이유" };
  const statusNames = { open: "판단 대기", adopted: "채택", rejected: "거절", expired: "만료" };
  const orderNames = { not_sent: "장 시작 대기", sending: "전송 중", open: "접수", partial: "부분 체결", filled: "체결", cancelled: "취소", canceled: "취소", rejected: "거절", uncertain: "확인 중" };
  const num = (v, d = 2) => (v == null ? "—" : Number(v).toLocaleString("ko-KR", { maximumFractionDigits: d }));
  const pct = (v) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%");
  const tone = (v) => (v == null || Number(v) === 0 ? "" : Number(v) > 0 ? "up" : "down");
  const unit = (m) => (m === "KR" ? "원" : " USD");
  const when = (t) => new Date(t).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

  function card(x) {
    const side = x.side === "buy" ? '<span class="sig-badge buy">매수</span>' : '<span class="sig-badge sell">매도</span>';
    const amount = x.quantity ? num(x.quantity * x.limitPrice, 0) + unit(x.market) : "수량은 채택할 때 정함";
    const evidence = (x.evidence ?? []).map((e) => esc(e.label) + " " + num(e.value, Math.abs(e.value) >= 1000 ? 0 : 2)).join(" · ");
    const graded = x.grade ? '<span class="grade-badge small grade-' + esc(x.grade) + '">' + esc(x.grade) + "</span> 검증 " + pct(x.testReturnPct) + " · 낙폭 " + pct(x.testDrawdownPct) : "검증 결과 없음";
    let actions = "";
    if (x.status === "open") {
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
      "<p>" + esc(x.reason) + (evidence ? ' <span class="meta">' + evidence + "</span>" : "") + "</p>" +
      (x.risk?.length ? '<p class="status-note">위험 공시·지정: ' + esc(x.risk.map((f) => f.label + (f.date ? " " + f.date : "")).join(", ")) + ". 자동 매수에서는 빠지는 종목입니다. 채택은 직접 판단하세요.</p>" : "") +
      '<p class="meta">주문일 ' + esc(x.tradingDate) + " · 유효 기한 " + esc(when(x.expiresAt)) + "</p>" + actions + "</article>";
  }
  function draw() {
    if (root.hidden) return;
    const d = st.data, c = d?.counts ?? {};
    const tabs = [["today", "오늘 · 판단 대기" + (c.open ? " " + c.open : "")], ["pending", "실행 대기"], ["history", "지난 시그널"]];
    root.innerHTML = '<section class="panel"><div class="panel-head"><div class="controls" role="tablist" aria-label="시그널 구분">' +
      tabs.map(([k, l]) => '<button type="button" role="tab" data-tab="' + k + '" aria-selected="' + (st.tab === k) + '">' + l + "</button>").join("") +
      '</div><div class="controls"><select id="sigMarket"><option value="">전체 시장</option><option value="KR"' + (st.market === "KR" ? " selected" : "") + '>국내</option><option value="US"' +
      (st.market === "US" ? " selected" : "") + '>미국</option></select><button type="button" data-refresh>새로고침</button></div></div>' +
      '<p class="meta">' + esc(d?.note ?? "") + " · 채택하면 주문 후보가 되고, 모의계좌는 운용 중일 때 장 시작 후 자동 전송, 실전은 시장·후보에서 비밀번호 승인이 한 번 더 필요합니다.</p>" +
      (st.notice ? '<p class="gain" role="status">' + esc(st.notice) + "</p>" : "") +
      (st.error ? '<p class="status-note" role="alert">' + esc(st.error) + "</p>" : "") +
      (!d ? note("시그널을 불러오는 중입니다.") : d.items.length ? '<div class="sig-cards">' + d.items.map(card).join("") + "</div>" :
        note(st.tab === "today" ? "지금 판단할 시그널이 없습니다. 전략 보관함에서 결과 카드를 열고 \"시그널로 켜기\"를 누르면 장 마감 뒤 이곳에 나타납니다." : "해당하는 시그널이 없습니다.")) + "</section>";
  }
  async function load() {
    const mine = ++visit;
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
    if (b.dataset.tab) { st.tab = b.dataset.tab; st.data = null; st.notice = ""; draw(); void load(); return; }
    if (b.hasAttribute("data-refresh")) { void load(); return; }
    if (b.hasAttribute("data-cancel")) { st.editing = st.rejecting = null; draw(); return; }
    if (b.dataset.edit) { st.editing = b.dataset.edit; st.rejecting = null; draw(); return; }
    if (b.dataset.rejecting) { st.rejecting = b.dataset.rejecting; st.editing = null; draw(); return; }
    if (b.dataset.chart) { navigate("markets"); return; }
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
