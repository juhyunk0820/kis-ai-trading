"use strict";
// 추천 전략: combinations of market signals and exit rules that passed the weekly basket test. They never trade by
// themselves; the owner opens one in 전략 만들기 to test it on a stock and switch its signals on.
const recommendView = (() => {
  const root = document.getElementById("recommended");
  const fresh = () => ({ market: "KR", data: null, error: "", busy: false, notice: "" });
  let st = fresh(), visit = 0;
  const pct = (v) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%");
  const tone = (v) => (v == null || Number(v) === 0 ? "" : Number(v) > 0 ? "up" : "down");
  const cell = (label, v, sub) => '<div><span class="meta">' + label + '</span><b class="' + tone(v) + '">' + pct(v) + "</b>" + (sub ? '<span class="meta">' + sub + "</span>" : "") + "</div>";
  const when = (t) => (t ? new Date(t).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" }) : "—");
  function curve(eq) {
    if (!eq || eq.length < 2) return "";
    const w = 800, h = 120, values = eq.flatMap((p) => [p.s, p.h]), min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
    const line = (key, cls) => '<polyline class="' + cls + '" points="' + eq.map((p, i) => ((i / (eq.length - 1)) * w).toFixed(1) + "," + (h - ((p[key] - min) / span) * h).toFixed(1)).join(" ") + '"/>';
    return '<svg class="lab-chart rec-chart" viewBox="0 -4 800 128" preserveAspectRatio="none" role="img" aria-label="전략과 단순 보유 자산 곡선">' + line("h", "hold-line") + line("s", "equity-line") + "</svg>";
  }
  function card(r) {
    const x = r.result, since = r.since;
    const checks = (x?.checks ?? []).map((c) => '<li class="' + (c.pass ? "gain" : "loss") + '">' + (c.pass ? "✓ " : "✕ ") + esc(c.label) + ' <span class="meta">' + esc(c.detail) + "</span></li>").join("");
    const lagging = since && since.trades >= 1 ? since.returnPct - since.holdPct : null;
    const next = r.status === "demoted" ? "강등된 전략입니다. 시그널이 켜져 있었다면 일시정지했습니다."
      : r.strategyStatus === "signal" ? "시그널이 켜져 있습니다. 시그널 화면의 내 전략 탭에서 판단하세요."
      : "다음에 할 일: 전략 만들기에서 열어 관심 종목으로 백테스트해 보고, 괜찮으면 시그널로 켜세요.";
    return '<article class="sig-card rec-card"><div class="sig-head"><div><strong>' + esc(r.name.replace(/^\[추천\] /, "")) + "</strong></div>" +
      '<span class="meta">' + esc(r.basketLabel) + " · " + (r.status === "demoted" ? "강등 " + when(r.demotedAt) : "추천 " + when(r.promotedAt)) + "</span></div>" +
      '<p class="meta">진입 ' + esc(r.entry) + (r.filter ? " + " + esc(r.filter) : "") + " · 청산 " + esc(r.exit) + "</p>" +
      (r.status === "demoted" ? '<p class="status-note">' + esc(r.demoteReason ?? "") + "</p>" : "") +
      (x ? '<div class="sig-numbers">' + cell("학습 구간", x.train.returnPct, "보유 " + pct(x.hold.train.returnPct)) + cell("검증 구간", x.validate.returnPct, "보유 " + pct(x.hold.validate.returnPct)) +
        cell("검증 최대 낙폭", x.validate.maxDrawdownPct, "보유 " + pct(x.hold.validate.maxDrawdownPct)) +
        (since ? cell("추천 뒤 실제", since.returnPct, "보유 " + pct(since.holdPct) + " · " + since.trades + "회") : '<div><span class="meta">추천 뒤 실제</span><b>집계 전</b><span class="meta">다음 주 검증부터</span></div>') + "</div>" +
        curve(x.equity) + '<div class="split meta"><span>' + esc(x.from) + "</span><span>검증 시작 " + esc(x.split) + "</span><span>" + esc(x.to) + "</span></div>" +
        '<ul class="rec-checks">' + checks + "</ul>" +
        '<p class="meta">' + x.symbols + "종목에 같은 금액씩 나눠 운용 · 거래 " + x.trades + "회 · 검증 승률 " + (x.validate.winRatePct == null ? "—" : x.validate.winRatePct + "%") + "</p>" : "") +
      (lagging != null && lagging < 0 && r.status === "active" ? '<p class="status-note">추천 뒤 단순 보유보다 ' + Math.abs(lagging).toFixed(2) + "%p 뒤처져 있습니다. 5%p를 넘으면 자동으로 내립니다.</p>" : "") +
      '<p>' + esc(next) + '</p><div class="controls"><button type="button" data-open-strategy="' + esc(r.strategyId) + '">전략 만들기에서 열기</button></div></article>';
  }
  function draw() {
    if (root.hidden) return;
    const d = st.data, run = d?.lastRun?.summary;
    const head = '<div class="panel-head"><div class="controls sig-toggle" role="group" aria-label="시장">' + [["KR", "국내"], ["US", "미국"]].map(([m, l]) =>
      '<button type="button" data-rec-market="' + m + '" aria-pressed="' + (st.market === m) + '">' + l + "</button>").join("") + '</div><div class="controls">' +
      '<button type="button" data-rec-run' + (st.busy ? " disabled" : "") + ">" + (st.busy ? "검증 중…" : "지금 검증") + '</button><button type="button" data-rec-refresh>새로고침</button></div></div>';
    const status = !d ? "" : '<p class="meta">' + esc(d.note) + "</p>" +
      (run ? '<p class="meta">마지막 검증 ' + esc(d.lastRun.day) + " 마감 기준 · " + run.baskets.map((b) => esc(b.label) + " " + b.symbols + "종목, " + b.tested + "개 조합 중 " + b.passed + "개 통과").join(" · ") + "</p>" :
        '<p class="meta">아직 검증하지 않았습니다. 주 1회 자동으로 돌고, "지금 검증"으로 바로 돌릴 수 있습니다.</p>') +
      (d.waiting?.length ? '<p class="status-note">' + d.waiting.map((w) => esc(w.label) + ": 3년치 일봉이 있는 종목 " + w.ready + "/" + w.need).join(" · ") + ". 과거 일봉을 채우는 중이라 이 묶음은 아직 검증하지 않습니다.</p>" : "");
    const active = d?.active ?? [], demoted = d?.demoted ?? [];
    root.innerHTML = '<section class="panel">' + head + status +
      (st.notice ? '<p class="gain" role="status">' + esc(st.notice) + "</p>" : "") +
      (st.error ? '<p class="status-note" role="alert">' + esc(st.error) + "</p>" : "") +
      (!d ? note("추천 전략을 불러오는 중입니다.") : active.length ? '<div class="sig-cards">' + active.map(card).join("") + "</div>" :
        note("지금 추천할 만한 전략이 없습니다. 검증 기준을 통과한 조합이 생기면 이곳에 나타납니다.")) +
      (demoted.length ? '<h3 class="rec-sub">최근 강등</h3><div class="sig-cards">' + demoted.map(card).join("") + "</div>" : "") + "</section>";
  }
  async function load() {
    const mine = ++visit;
    try { const d = await request("/api/recommended?market=" + st.market); if (mine === visit) { st.data = d; st.error = ""; } }
    catch (e) { if (mine === visit) st.error = e.message; }
    if (mine === visit) draw();
  }
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    if (b.dataset.recMarket) { st.market = b.dataset.recMarket; st.data = null; st.notice = ""; draw(); void load(); return; }
    if ("recRefresh" in b.dataset) { void load(); return; }
    if ("recRun" in b.dataset) {
      st.busy = true; st.error = ""; st.notice = ""; draw();
      request("/api/recommended/run", { market: st.market }).then((d) => { st.data = d; st.notice = "검증을 마쳤습니다."; })
        .catch((err) => { st.error = err.message; }).finally(() => { st.busy = false; draw(); });
      return;
    }
    if (b.dataset.openStrategy) labView.openStrategy(b.dataset.openStrategy);
  });
  function open() { st.notice = ""; draw(); void load(); }
  function reset() { visit++; st = fresh(); root.innerHTML = ""; }
  return { open, reset };
})();
