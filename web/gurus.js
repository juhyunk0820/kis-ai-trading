"use strict";
// 구루 포트폴리오: SEC 13F holdings of well-known investors, companies and public funds, with quarter-on-quarter changes and common picks.
const gurusView = (() => {
  const root = document.getElementById("gurus");
  const fresh = () => ({ list: null, detail: null, id: null, filter: "all", shown: 20, error: "" });
  let st = fresh(), visit = 0;
  const groups = [["investor", "유명 투자자"], ["company", "유명인 관련 회사·재단"], ["fund", "연기금·국부펀드"]];
  const changeNames = { new: "신규 편입", added: "수량 증가", reduced: "수량 감소", sold: "전량 매도", same: "유지", unknown: "" };
  const filters = [["all", "보유 종목"], ["new", "신규 편입"], ["sold", "전량 매도"], ["added", changeNames.added], ["reduced", changeNames.reduced]];
  const compact = new Intl.NumberFormat("ko-KR", { notation: "compact", maximumFractionDigits: 1 });
  const usd = (v) => (v == null ? "—" : compact.format(v) + " 달러");
  const count = (v) => (v == null ? "—" : Number(v).toLocaleString("ko-KR"));
  const day = (t) => (t ? new Date(t).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" }) : "—");

  async function load() {
    const mine = ++visit;
    try {
      const data = st.id ? await request("/api/gurus/" + st.id) : await request("/api/gurus");
      if (mine !== visit) return;
      if (st.id) st.detail = data; else st.list = data;
      st.error = "";
    } catch (e) { if (mine === visit) st.error = e.message || "조회 실패"; }
    draw();
  }
  function cards() {
    const items = st.list.items;
    return groups.map(([key, label]) => {
      const rows = items.filter((i) => i.group === key);
      if (!rows.length) return "";
      return '<h3 class="guru-group">' + esc(label) + '</h3><div class="guru-cards">' + rows.map((i) =>
        '<button type="button" class="guru-card" data-guru="' + esc(i.id) + '"><span class="guru-name">' + esc(i.name) + '</span><span class="meta">' + esc(i.manager) + "</span>" +
        (i.period ? '<span class="guru-figure"><b>' + usd(i.totalValue) + '</b><span class="meta">' + count(i.positions) + "종목</span></span>" +
          '<span class="meta">' + esc(i.period) + " 보고 · " + esc(String(i.filed).slice(5)) + " 접수</span>" : '<span class="meta">아직 수집한 공시 없음</span>') +
        (i.error ? '<span class="status-note">' + esc(i.error) + "</span>" : i.period && i.stale ? '<span class="guru-stale">최근 분기 공시 없음</span>' : "") +
        "</button>").join("") + "</div>";
    }).join("");
  }
  function picks() {
    const p = st.list.picks;
    if (!p.length) return note("2명 이상이 함께 보유한 종목이 아직 없습니다.");
    return '<table class="guru-table"><thead><tr><th>종목</th><th>보유 구루</th><th>합산 평가액</th><th>누가</th></tr></thead><tbody>' + p.map((x) =>
      "<tr><td><b>" + esc(x.ticker ?? x.cusip) + '</b> <span class="meta">' + esc(x.issuer) + "</span>" + (x.mine ? ' <span class="chip mine">보유 중</span>' : "") + "</td>" +
      "<td>" + x.holders + "명</td><td>" + usd(x.value) + '</td><td class="meta">' + esc(x.names.join(", ")) + "</td></tr>").join("") + "</tbody></table>";
  }
  function holdingsRows(rows) {
    return rows.map((h) => {
      const badge = (h.change === "added" || h.change === "reduced") && h.changePct != null ? changeNames[h.change] + " " + (h.changePct > 0 ? "+" : "") + h.changePct + "%" : changeNames[h.change];
      return "<tr><td><b>" + esc(h.ticker ?? "—") + '</b> <span class="meta">' + esc(h.issuer) + " · " + esc(h.cusip) + "</span>" + (h.mine ? ' <span class="chip mine">보유 중</span>' : "") + "</td>" +
        '<td><span class="guru-bar"><i data-w="' + Math.min(100, Math.max(0, h.weightPct)) + '"></i></span> ' + Number(h.weightPct).toFixed(2) + "%</td>" +
        "<td>" + usd(h.value) + "</td><td>" + count(h.shares) + "주</td><td>" + (badge ? '<span class="guru-change ' + esc(h.change) + '">' + esc(badge) + "</span>" : "") + "</td></tr>";
    }).join("");
  }
  function detail() {
    const d = st.detail, f = d.filing, s = d.summary;
    let html = '<button type="button" data-back>← 투자자 목록</button><div class="guru-head"><h2>' + esc(d.name) + ' <span class="meta">' + esc(d.manager) + "</span></h2>" +
      "<p>" + esc(d.intro) + '</p><p class="meta">SEC 등록명 ' + esc(d.secName ?? "확인 전") + ' · <a href="' + esc(d.secUrl) + '" target="_blank" rel="noopener noreferrer">SEC 공시 목록</a>' +
      (f ? ' · <a href="' + esc(f.url) + '" target="_blank" rel="noopener noreferrer">이번 공시 원문</a>' : "") + "</p>" +
      (f ? '<p class="meta">보고기간 ' + esc(f.period) + " · 접수 " + esc(f.filed) + " · 비교 " + esc(d.previousPeriod ?? "직전 공시 없음") + " · 수집 " + day(f.fetchedAt) + "</p>" : "") + "</div>";
    if (d.error) html += '<p class="status-note">' + esc(d.error) + "</p>";
    if (!f) return html + note("아직 수집한 13F 공시가 없습니다.");
    if (f.stale) html += '<p class="guru-warn">보고기간 말부터 140일이 지나도록 새 13F가 없습니다. 운용을 접었거나 신고 대상에서 빠졌을 수 있습니다.</p>';
    html += '<div class="guru-summary">' + [["총 평가액", usd(s.totalValue)], ["보유 종목", count(s.positions) + "개"], ["상위 10종목 비중", Number(s.top10Pct).toFixed(1) + "%"],
      ["신규 / 전량 매도", s.new + " / " + s.sold]].map(([l, v]) => '<div><span class="meta">' + l + "</span><b>" + v + "</b></div>").join("") + "</div>";
    const counts = { all: d.holdings.filter((h) => h.change !== "sold").length, new: s.new, sold: s.sold, added: s.added, reduced: s.reduced };
    html += '<div class="controls" role="group" aria-label="변화 필터">' + filters.map(([k, l]) =>
      '<button type="button" class="chip" data-filter="' + k + '" aria-pressed="' + (st.filter === k) + '">' + l + " " + counts[k] + "</button>").join("") + "</div>";
    const rows = d.holdings.filter((h) => (st.filter === "all" ? h.change !== "sold" : h.change === st.filter));
    html += rows.length ? '<table class="guru-table"><thead><tr><th>종목</th><th>비중</th><th>평가액</th><th>보유 수량</th><th>직전 대비</th></tr></thead><tbody>' +
      holdingsRows(rows.slice(0, st.shown)) + "</tbody></table>" + (rows.length > st.shown ? '<button type="button" data-more>20개 더 보기 (' + (rows.length - st.shown) + "개 남음)</button>" : "") : note("해당하는 종목이 없습니다.");
    if (d.options.length) html += '<details class="guru-options"><summary>옵션 포지션 ' + d.options.length + '개 · 평가액은 기초자산 기준</summary><table class="guru-table"><tbody>' +
      holdingsRows(d.options.map((o) => ({ ...o, issuer: o.issuer + " " + (o.putCall === "put" ? "풋" : "콜") }))) + "</tbody></table></details>";
    return html;
  }
  function draw() {
    if (root.hidden) return;
    const note13f = "SEC 13F 기준 · 분기 말 뒤 최대 45일 늦게 공개 · 미국 상장 주식과 옵션만 · 공매도·채권·해외 주식은 빠짐 · 참고용";
    root.innerHTML = '<section class="panel">' + (st.error ? '<p class="status-note" role="alert">' + esc(st.error) + "</p>" : "") +
      (st.id ? (st.detail ? detail() : note("불러오는 중입니다.")) :
        '<p class="meta">' + note13f + "</p>" + (!st.list ? note("불러오는 중입니다.") : !st.list.items.length ? note("아직 수집한 투자자가 없습니다. SEC 조회용 연락처를 등록하면(키 등록 -Provider SEC) 하루 두 번 SEC에서 13F를 받아 옵니다.") :
          "<h3>구루들의 공통 픽</h3><p class=\"meta\">2명 이상이 보유한 종목 · 연기금·국부펀드와 140일 넘게 새 공시가 없는 투자자는 제외</p>" + picks() + cards())) + "</section>";
    for (const bar of root.querySelectorAll(".guru-bar i[data-w]")) bar.style.width = bar.dataset.w + "%";
  }
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.guru) { st.id = b.dataset.guru; st.detail = null; st.filter = "all"; st.shown = 20; draw(); void load(); return; }
    if (b.hasAttribute("data-back")) { st.id = null; st.detail = null; draw(); if (!st.list) void load(); return; }
    if (b.dataset.filter) { st.filter = b.dataset.filter; st.shown = 20; draw(); return; }
    if (b.hasAttribute("data-more")) { st.shown += 20; draw(); }
  });
  function open() { draw(); void load(); }
  function reset() { visit++; st = fresh(); root.innerHTML = ""; }
  return { open, reset };
})();
