"use strict";
// 관심종목·알림: the owner's own list with last closes, recent market signals and close-based alerts.
// Alerts are checked after each close and arrive in the AX panel's 알림 tab; nothing here places an order.
const watchlistView = (() => {
  const root = document.getElementById("watchlist");
  const fresh = () => ({ market: "KR", data: null, error: "", notice: "", term: "", matches: null, busy: false, form: null });
  let st = fresh(), visit = 0, loadEpoch = 0, fetching = false, known = new Set(), loaded = false;
  const key = (m, s) => m + ":" + s;
  const pct = (v) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%");
  const tone = (v) => (v == null || Number(v) === 0 ? "" : Number(v) > 0 ? "up" : "down");
  const price = (m, v) => (v == null ? "—" : m === "KR" ? Math.round(v).toLocaleString("ko-KR") + "원" : "$" + Number(v).toFixed(2));
  const kinds = [["price_above", "종가 이상"], ["price_below", "종가 이하"], ["change_up", "하루 상승률 %"], ["change_down", "하루 하락률 %"], ["signal", "시장 신호"]];
  function remember(items) { known = new Set(items.map((i) => key(i.market, i.symbol))); loaded = true; }
  function alertForm(i) {
    const f = st.form?.symbol === i.symbol ? st.form : null;
    if (!f) return '<button type="button" data-watch-form="' + esc(i.symbol) + '">알림 추가</button>';
    return '<form class="watch-alert-form" data-watch-alert="' + esc(i.symbol) + '"><select name="kind" aria-label="알림 종류">' +
      kinds.map(([k, l]) => '<option value="' + k + '"' + (f.kind === k ? " selected" : "") + ">" + l + "</option>").join("") + "</select>" +
      (f.kind === "signal" ? "" : '<input name="value" inputmode="decimal" required aria-label="기준값" placeholder="' + (f.kind.startsWith("change") ? "예: 5" : "예: " + (i.close ? Math.round(i.close * 1.05) : 100)) + '">') +
      '<button type="submit">걸기</button><button type="button" data-watch-form="">취소</button></form>';
  }
  function row(i) {
    const sig = i.signals.map((s) => '<span class="chip ' + (s.side === "buy" ? "gain" : "loss") + '">' + esc(s.label) + " · " + esc(s.day.slice(5)) + "</span>").join(" ");
    const alerts = i.alerts.map((a) => '<li class="' + (a.active ? "" : "off") + '">' + esc(a.text) +
      ' <span class="meta">' + (a.lastFiredDay ? "울림 " + esc(a.lastFiredDay) : "대기") + (a.active ? "" : " · 꺼짐") + "</span>" +
      '<button type="button" class="link" data-watch-unalert="' + esc(a.id) + '" aria-label="알림 지우기">지우기</button></li>').join("");
    return '<article class="sig-card watch-card"><div class="sig-head"><div><strong>' + esc(i.name) + '</strong> <span class="meta">' + esc(i.symbol) +
      (i.exchange ? " · " + esc(i.exchange) : "") + "</span>" + (i.held ? ' <span class="chip">보유 중</span>' : "") + "</div>" +
      '<div class="controls"><button type="button" data-watch-open="' + esc(i.symbol) + '">차트</button><button type="button" data-watch-remove="' + esc(i.symbol) + '">빼기</button></div></div>' +
      (i.note ? '<p class="meta">' + esc(i.note) + "</p>" : "") +
      '<div class="sig-numbers"><div><span class="meta">종가' + (i.day ? " " + esc(i.day.slice(5)) : "") + "</span><b>" + price(i.market, i.close) + "</b></div>" +
      '<div><span class="meta">1일</span><b class="' + tone(i.change1) + '">' + pct(i.change1) + "</b></div>" +
      '<div><span class="meta">20일</span><b class="' + tone(i.change20) + '">' + pct(i.change20) + "</b></div></div>" +
      (i.stale ? '<p class="status-note">최근 마감 일봉을 아직 받지 못했습니다. 관심종목은 먼저 수집합니다.</p>' : "") +
      (sig ? '<p class="watch-signals">' + sig + "</p>" : '<p class="meta">최근 일주일 시장 신호 없음</p>') +
      '<ul class="watch-alerts">' + alerts + "</ul>" + alertForm(i) + "</article>";
  }
  function draw() {
    if (root.hidden) return;
    const d = st.data, items = (d?.items ?? []).filter((i) => i.market === st.market);
    const head = '<div class="panel-head"><div class="controls sig-toggle" role="group" aria-label="시장">' + [["KR", "국내"], ["US", "미국"]].map(([m, l]) =>
      '<button type="button" data-watch-market="' + m + '" aria-pressed="' + (st.market === m) + '">' + l + "</button>").join("") +
      '</div><button type="button" data-watch-refresh>새로고침</button></div>';
    const search = '<form class="market-search" data-watch-search><label for="watchTerm">종목 담기</label><div class="controls">' +
      '<input id="watchTerm" maxlength="80" placeholder="종목명 또는 코드" value="' + esc(st.term) + '"><button type="submit">검색</button></div></form>' +
      (st.matches ? '<div class="watch-matches">' + (st.matches.length ? st.matches.slice(0, 8).map((m) =>
        '<button type="button" data-watch-add="' + esc(m.symbol) + '"' + (known.has(key(st.market, m.symbol)) ? " disabled" : "") + ">" +
        (known.has(key(st.market, m.symbol)) ? "✓ " : "+ ") + esc(m.name) + ' <span class="meta">' + esc(m.symbol) + "</span></button>").join("") : note("검색 결과가 없습니다.")) + "</div>" : "");
    root.innerHTML = '<section class="panel">' + head + search +
      (d ? '<p class="meta">' + esc(d.note) + " " + (d.items?.length ?? 0) + "/" + d.limit + "종목.</p>" : "") +
      (st.notice ? '<p class="gain" role="status">' + esc(st.notice) + "</p>" : "") +
      (st.error ? '<p class="status-note" role="alert">' + esc(st.error) + "</p>" : "") +
      (!d ? note("관심종목을 불러오는 중입니다.") : items.length ? '<div class="sig-cards">' + items.map(row).join("") + "</div>" :
        note("담긴 종목이 없습니다. 위에서 검색하거나 시장 화면의 종목 상세에서 ☆ 관심종목을 누르세요.")) + "</section>";
  }
  // Only a newer read supersedes a read. Each completed write in this session still needs its own refresh.
  async function load(changeError="") {
    const mine = visit, id = ++loadEpoch;
    fetching = true;
    try {
      const d = await request("/api/watchlist");
      if (mine!==visit || id!==loadEpoch) return;
      st.data = d; st.error = changeError; remember(d.items);
      marketView.refresh?.();
    } catch (e) {
      if (mine===visit && id===loadEpoch) st.error = e.message;
    } finally {
      if (mine===visit && id===loadEpoch) { fetching=false; draw(); }
    }
  }
  async function change(body, done) {
    const mine=visit;
    st.error = ""; st.notice = "";
    try { await request("/api/watchlist", body); if(mine!==visit)return; st.notice = done; }
    catch (e) { if(mine!==visit)return; await load(e.message); return; }
    await load();
  }
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    const m = st.market;
    if (b.dataset.watchMarket) { st.market = b.dataset.watchMarket; st.matches = null; st.form = null; st.notice = ""; draw(); return; }
    if ("watchRefresh" in b.dataset) { void load(); return; }
    if (b.dataset.watchAdd) { void change({ action: "add", market: m, symbol: b.dataset.watchAdd }, "관심종목에 담았습니다."); return; }
    if (b.dataset.watchRemove) { void change({ action: "remove", market: m, symbol: b.dataset.watchRemove }, "관심종목에서 뺐습니다."); return; }
    if (b.dataset.watchUnalert) { void change({ action: "unalert", id: b.dataset.watchUnalert }, "알림을 지웠습니다."); return; }
    if ("watchForm" in b.dataset) { st.form = b.dataset.watchForm ? { symbol: b.dataset.watchForm, kind: "price_above" } : null; draw(); return; }
    if (b.dataset.watchOpen) { navigate("markets"); marketView.show(m, b.dataset.watchOpen); }
  });
  root.addEventListener("change", (e) => {
    if (e.target.name === "kind" && st.form) { st.form.kind = e.target.value; draw(); }
  });
  root.addEventListener("input", (e) => { if (e.target.id === "watchTerm") st.term = e.target.value; });
  root.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    if ("watchSearch" in f.dataset) {
      const q = st.term.trim(); if (!q) { st.matches = null; draw(); return; }
      const mine = visit, market=st.market;
      try {
        const result = await request("/api/market/" + market + "?q=" + encodeURIComponent(q));
        if (mine!==visit || market!==st.market || q!==st.term.trim())return;
        st.matches = result.items; st.error = "";
      } catch (err) { if(mine!==visit || market!==st.market || q!==st.term.trim())return; st.error = err.message; }
      draw(); return;
    }
    if (f.dataset.watchAlert) {
      const kind = f.elements.kind.value, value = f.elements.value ? Number(f.elements.value.value.replaceAll(",", "")) : null;
      st.form = null;
      await change({ action: "alert", market: st.market, symbol: f.dataset.watchAlert, kind, value }, "알림을 걸었습니다.");
    }
  });
  function open() { st.notice = ""; draw(); void load(); }
  function reset() { visit++; fetching=false; st = fresh(); known = new Set(); loaded = false; root.innerHTML = ""; }
  /** For the ☆ button in the 시장 종목 상세: whether a symbol is on the list (null until the list was read once). */
  function has(m, s) {
    if (loaded) return known.has(key(m,s));
    if (!fetching) void load();
    return null;
  }
  async function toggle(m, s) {
    const mine=visit, on = known.has(key(m, s));
    await request("/api/watchlist", { action: on ? "remove" : "add", market: m, symbol: s });
    if(mine!==visit)return;
    on ? known.delete(key(m, s)) : known.add(key(m, s));
    st.data = null;
    void load();
    return !on;
  }
  return { open, reset, has, toggle };
})();
