"use strict";
// 시장 시세 띠: a scrolling strip of indices, key stocks and holdings, plus the 시장 시세 cards and verified closes.
const tapeView = (() => {
  const tone = (v) => (v == null || v === 0 ? "flat" : v > 0 ? "up" : "down");
  const change = (v) => (v == null ? "—" : (v > 0 ? "▲ " : v < 0 ? "▼ " : "") + percent(v));
  const price = (item) => fmt(item.price) + (item.currency === "KRW" ? "원" : item.currency === "USD" ? " USD" : "");
  const key = (item) => item.market + ":" + item.symbol;
  function itemMarkup(item) {
    const inner = '<span class="tape-name">' + esc(item.name) + (item.held ? ' <i>보유</i>' : "") + "</span>" +
      '<span class="tape-price">' + esc(price(item)) + "</span>" +
      '<span class="tape-change ' + tone(item.changePct) + '">' + esc(change(item.changePct)) + "</span>" +
      (item.live ? '<span class="tape-live" title="실시간">●</span>' : "");
    return item.kind === "stock"
      ? '<button type="button" class="tape-item" data-tape-market="' + esc(item.market) + '" data-tape-symbol="' + esc(item.symbol) + '">' + inner + "</button>"
      : '<span class="tape-item">' + inner + "</span>";
  }
  // Rebuild only when the set of symbols changes, so the running animation is not restarted by each tick.
  function draw(el, tape) {
    const items = (tape?.items || []).filter((i) => i.price != null);
    if (!items.length) {
      el.innerHTML = '<p class="tape-empty">시장 시세 수신 대기</p>';
      el._tapeKeys = "";
      return;
    }
    const keys = items.map(key).join(",");
    const run = items.map(itemMarkup).join("");
    // The copy makes the loop seamless; it stays clickable but out of the tab order and the accessibility tree.
    const copy = run.replaceAll("<button ", '<button tabindex="-1" ');
    if (el._tapeKeys !== keys) {
      el.innerHTML = '<div class="tape-track"><div class="tape-run">' + run + '</div><div class="tape-run" aria-hidden="true">' + copy + "</div></div>";
      el._tapeKeys = keys;
      el.querySelector(".tape-run")._run = run;
      const track = el.firstChild;
      // About 40px per second regardless of how many symbols are on the strip.
      requestAnimationFrame(() => track.style.setProperty("--tape-duration", Math.max(20, track.firstChild.scrollWidth / 40) + "s"));
    } else {
      const [first, second] = el.querySelectorAll(".tape-run");
      if (first._run !== run) { first.innerHTML = first._run = run; second.innerHTML = copy; }
    }
  }
  function cards(tape) {
    const items = tape?.items || [];
    if (!items.length) return note("시장 시세 수신 대기");
    return '<div class="quote-cards">' + items.map((i) =>
      '<div class="quote-card ' + tone(i.changePct) + '"><small>' + esc(i.name) + (i.kind === "index" ? "" : " · " + esc(i.symbol)) +
      "</small><strong>" + esc(i.price == null ? "—" : price(i)) + '</strong><span class="tape-change ' + tone(i.changePct) + '">' +
      esc(change(i.changePct)) + "</span><small>" + esc(i.asOf ? clock(i.asOf) : "수신 전") + (i.live ? " · 실시간" : "") + "</small></div>").join("") + "</div>";
  }
  function closes(tape) {
    const block = (label, m) => {
      const g = tape?.closes?.[m];
      if (!g?.rows?.length) return '<section class="quote-market"><h4>' + label + "</h4>" + note("확정 종가 수집 대기") + "</section>";
      return '<section class="quote-market"><h4>' + label + ' · <time datetime="' + esc(g.day) + '">' + esc(g.day) + "</time></h4>" +
        '<dl class="quote-closes">' + g.rows.map((r) => "<div><dt>" + esc(r.name) + "</dt><dd>" +
          esc(fmt(r.close) + (r.kind === "stock" ? (m === "KR" ? "원" : " USD") : "")) +
          '<small class="' + tone(r.changePct) + '">' + esc(percent(r.changePct)) + "</small></dd></div>").join("") + "</dl></section>";
    };
    return '<details class="quote-details"><summary>확인한 종가</summary><p class="caption">거래소 현지 날짜의 정규장 종가입니다. ' +
      "종목은 KIS 일봉, 지수는 장 마감 뒤 조회한 KIS 지수 값입니다.</p>" + block("국내", "KR") + block("미국", "US") + "</details>";
  }
  function section(tape) {
    return '<section class="panel market-quotes"><div class="panel-head"><h2>시장 시세</h2></div><p class="caption">' + esc(tape?.source || "KIS") +
      " · 국내 지수와 종목은 실시간 구독, 미국은 조회 주기에 따라 늦을 수 있습니다.</p>" + cards(tape) + closes(tape) + "</section>";
  }
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-tape-symbol]");
    if (!el) return;
    navigate("markets");
    marketView.show(el.dataset.tapeMarket, el.dataset.tapeSymbol);
  });
  return { draw, section };
})();
