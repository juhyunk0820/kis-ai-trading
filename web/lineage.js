"use strict";
// 경위 서랍과 근거 열기: 앱 데이터 이해 계층(src/semantic)의 합성 조회를 화면에서 쓴다. AI와 같은 답을 본다.
// - 주문·후보 상세에 "경위"(시그널 → 전략 → 의도 → 후보 → 제안 → 주문 → 일지 → 결과)와 "그때 자료로 보기"(판단 재현)를 붙인다.
// - 어디서든 data-ref 버튼(예: order:O-017, stock:KR:005930)을 누르면 그 기록을 연다. AX 답변 속 ref 글자도 버튼으로 바꾼다.
// Windows 앱 desktop/src/Lineage.tsx와 같은 내용.
const lineageView = (() => {
  const refPattern = /\b(?:order|candidate|proposal|intent|signal|strategy|stock|report|news|disclosure|journal|event|chat):[A-Za-z0-9._:-]*[A-Za-z0-9]/g;
  const pathKinds = ["order", "candidate", "proposal", "intent", "signal"];
  const replayKinds = ["order", "candidate", "proposal", "signal"];
  const kindName = { order: "주문", candidate: "후보", proposal: "제안", intent: "매매 의도", signal: "시그널", strategy: "전략", stock: "종목",
    report: "보고서", news: "뉴스", disclosure: "공시", journal: "매매 일지", event: "알림", chat: "AX 대화" };
  const refButton = (ref, label) => '<button type="button" class="ref" data-ref="' + esc(ref) + '">' + esc(label || ref) + "</button>";
  const when = (v) => (v ? clock(v) : "시각 없음");
  let ticket = 0;

  function timeline(l) {
    if (l.found === false) return note(l.note);
    return '<div class="lineage">' +
      '<p class="lineage-status"><b>지금 상태</b> ' + esc(l.status) + (l.strategy ? " · 전략 " + refButton(l.strategy.ref, l.strategy.name) : "") +
      (l.stock ? " · " + refButton(l.stock, "종목 한눈에") : "") + "</p>" +
      '<ol class="lineage-steps">' + l.steps.map((s) => '<li data-step="' + esc(s.step.startsWith("알림") ? "event" : s.step.startsWith("일지") ? "journal" : "main") + '">' +
        '<div class="lineage-head"><b>' + esc(s.step) + "</b><small>" + esc(when(s.at)) + "</small></div>" +
        (s.summary ? "<p>" + esc(s.summary) + "</p>" : "") + '<div class="refs">' + refButton(s.ref) + "</div></li>").join("") + "</ol>" +
      (l.outcomes?.length ? '<p class="lineage-status"><b>시그널 결과</b> ' + l.outcomes.map((o) => esc(o.horizonDays + "거래일 뒤 " + (o.returnPct > 0 ? "+" : "") + o.returnPct + "%")).join(" · ") + "</p>" : "") +
      "</div>";
  }
  function replay(r) {
    if (r.found === false) return note(r.note);
    const list = (title, rows, line) => "<h4>" + esc(title) + "</h4>" + (rows?.length ? "<ul class=\"lineage-list\">" + rows.map((x) => "<li>" + line(x) + "</li>").join("") + "</ul>" : note("없음"));
    const close = (c) => esc(c.day + " 종가 " + Number(c.close).toLocaleString("ko-KR"));
    const k = r.knownThen, a = r.learnedLater;
    return '<div class="lineage-replay"><section><h3>그때 알던 자료</h3>' + note(when(r.decision.at) + " 판단 이전 기록만") +
      list("일봉", k.closes, close) + list("공시", k.disclosures, (d) => refButton(d.ref, d.day + " " + d.title) + (d.severity === "block" ? " · 자동매매 제외" : d.severity === "caution" ? " · 주의" : "")) +
      list("뉴스·자료", k.news, (n) => refButton(n.ref, n.title)) + list("보고서", k.reports, (n) => refButton(n.ref, n.title)) +
      (k.scorecard ? note("전략 성적표 " + k.scorecard.day + " · " + k.scorecard.status) : "") +
      '</section><section><h3>나중에 안 것</h3>' + note("판단 뒤에 생긴 자료 · 그때 근거가 될 수 없습니다") +
      list("이후 일봉", a.closes, close) + list("시그널 결과", a.outcomes, (o) => esc(o.horizon + "거래일 뒤 " + o.returnPct + "%")) +
      (a.order ? note("주문 " + a.order.status + " · 체결 " + a.order.filled + "/" + a.order.quantity + "주") : "") + "</section></div>";
  }
  function symbol(v) {
    const list = (title, rows) => "<h4>" + esc(title) + "</h4>" + (rows.length ? '<div class="refs">' + rows.map((x) => refButton(x.ref, x.title || x.ref)).join("") + "</div>" : note("없음"));
    return '<p class="lineage-status"><b>' + esc(v.name) + "</b> " + esc(v.summary) + "</p>" +
      (v.quote ? row("시세", clock(v.quote.asOf), Number(v.quote.price).toLocaleString("ko-KR") + " " + v.quote.currency) : "") +
      list("최근 시그널", v.signals) + list("진행 중 의도", v.intents) + list("주문 안 된 후보", v.candidates) + list("주문", v.orders) +
      list("공시", v.disclosures) + list("알림", v.events);
  }
  function strategy(v) {
    if (v.found === false) return note(v.note);
    const counts = (rows) => (rows?.length ? rows.map((r) => r.status + " " + r.n).join(" · ") : "없음");
    return '<p class="lineage-status"><b>' + esc(v.name) + "</b> " + esc(v.status) + (v.pausedReason ? " · " + esc(v.pausedReason) : "") + "</p>" +
      row("백테스트", v.backtest ? v.backtest.symbol + " · v" + v.backtest.version : "", v.backtest ? v.backtest.grade + " 등급" : "없음") +
      row("채택 예산", v.allocation ? (v.allocation.mode === "auto" ? "자동 실행" : "알림") : "", v.allocation ? v.allocation.budgetPct + "%" : "채택 전") +
      row("성적표", v.scorecard?.day || "", v.scorecard?.status || "없음") +
      row("30일 시그널", "", counts(v.last30d.signals)) + row("30일 의도", "", counts(v.last30d.intents)) + row("주문", "", counts(v.orders)) +
      row("시그널 결과", "1·5·20거래일 평균", v.outcomes.length ? v.outcomes.map((o) => o.horizon + "일 " + o.avgReturnPct + "% (" + o.winPct + "%↑)").join(" · ") : "없음") +
      note(v.note) + (v.recentSignals.length ? '<div class="refs">' + v.recentSignals.map((x) => refButton(x.ref, x.barDay + " " + x.name + " " + x.side)).join("") + "</div>" : "");
  }
  function entity(v) {
    if (v.found === false) return note(v.note);
    const data = Object.entries(v.data || {}).filter(([, x]) => x !== null && x !== "" && !(Array.isArray(x) && !x.length));
    return note(v.time?.meaning ? v.time.meaning + " · " + when(v.time.value) : "") +
      '<dl class="lineage-data">' + data.slice(0, 24).map(([k, x]) => "<dt>" + esc(k) + "</dt><dd>" + esc(typeof x === "object" ? JSON.stringify(x).slice(0, 300) : String(x)) + "</dd>").join("") + "</dl>" +
      (v.links?.length ? "<h4>이어진 기록</h4><div class=\"refs\">" + v.links.map((l) => refButton(l.ref, l.about + " · " + l.ref)).join("") + "</div>" : "");
  }

  /** Opens any ref in the shared detail dialog: the order path for order-ish refs, one-glance views for stocks and strategies, the record otherwise. */
  async function open(ref, mode) {
    const kind = String(ref).split(":")[0];
    if (kind === "report") return archiveView.detail("reports", ref.slice(7));
    const ctx = { kind: "ref", id: ref }, mine = ++ticket;
    const title = (mode === "replay" ? "그때 자료로 보기 · " : pathKinds.includes(kind) ? "경위 · " : (kindName[kind] || "기록") + " · ") + ref;
    dialog(title, note("불러오는 중입니다…"), ctx);
    try {
      let html;
      if (mode === "replay") html = replay(await request("/api/semantic/replay?ref=" + encodeURIComponent(ref)));
      else if (pathKinds.includes(kind)) html = timeline(await request("/api/semantic/lineage?ref=" + encodeURIComponent(ref)));
      else if (kind === "stock") { const [, m, s] = ref.split(":"); html = symbol(await request("/api/semantic/symbol?market=" + m + "&symbol=" + encodeURIComponent(s))); }
      else if (kind === "strategy") html = strategy(await request("/api/semantic/strategy?id=" + encodeURIComponent(ref.slice(9))));
      else html = entity(await request("/api/semantic/entity?ref=" + encodeURIComponent(ref)));
      if (mine !== ticket || dialogContext !== ctx) return;
      const switches = replayKinds.includes(kind) ? '<div class="controls lineage-modes">' +
        '<button type="button" data-ref="' + esc(ref) + '" aria-pressed="' + (mode !== "replay") + '">경위</button>' +
        '<button type="button" data-ref="' + esc(ref) + '" data-ref-mode="replay" aria-pressed="' + (mode === "replay") + '">그때 자료로 보기</button></div>' : "";
      dialog(title, switches + html, ctx);
    } catch (e) { if (mine === ticket && dialogContext === ctx) byId("dialogError").textContent = e.message; }
  }

  /** A placeholder section for an order or candidate detail; fill() loads the path into it after the dialog opens. */
  const section = (ref) => '<section class="lineage-inline" data-lineage="' + esc(ref) + '"><h3>경위</h3>' + note("경위를 불러오는 중입니다…") + "</section>";
  async function fill(root = byId("dialogBody")) {
    const box = root.querySelector("[data-lineage]");
    if (!box) return;
    const ref = box.dataset.lineage, ctx = dialogContext;
    try {
      const l = await request("/api/semantic/lineage?ref=" + encodeURIComponent(ref));
      if (dialogContext !== ctx || !box.isConnected) return;
      box.innerHTML = "<h3>경위</h3>" + timeline(l) + (replayKinds.includes(ref.split(":")[0]) ? '<div class="refs"><button type="button" class="ref" data-ref="' + esc(ref) + '" data-ref-mode="replay">그때 자료로 보기</button></div>' : "");
    } catch (e) { if (box.isConnected) box.innerHTML = "<h3>경위</h3>" + note(e.message); }
  }

  /** Turns ref text (order:O-017, stock:KR:005930) inside rendered answers into buttons that open the record. */
  function linkify(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest("button, a, code, pre") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const nodes = [];
    while (walker.nextNode()) { refPattern.lastIndex = 0; if (refPattern.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode); }
    for (const node of nodes) {
      const text = node.nodeValue, frag = document.createDocumentFragment();
      let last = 0;
      refPattern.lastIndex = 0;
      for (const m of text.matchAll(refPattern)) {
        frag.append(text.slice(last, m.index));
        const b = document.createElement("button");
        b.type = "button"; b.className = "ref"; b.dataset.ref = m[0]; b.textContent = m[0];
        frag.append(b);
        last = m.index + m[0].length;
      }
      frag.append(text.slice(last));
      node.replaceWith(frag);
    }
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-ref]");
    if (!b) return;
    e.preventDefault();
    void open(b.dataset.ref, b.dataset.refMode);
  });
  return { open, section, fill, linkify, refButton };
})();
