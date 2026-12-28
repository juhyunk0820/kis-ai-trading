"use strict";
// 시장 시세 띠: a scrolling strip of indices, key stocks and holdings, plus the 시장 시세 cards and verified closes.
const tapeView = (() => {
  const tone = (v) => (v == null || v === 0 ? "flat" : v > 0 ? "up" : "down");
  const change = (v) => (v == null ? "—" : (v > 0 ? "▲ " : v < 0 ? "▼ " : "") + percent(v));
  const price = (item) => fmt(item.price) + (item.currency === "KRW" ? "원" : item.currency === "USD" ? " USD" : "");
  const key = (item) => item.market + ":" + item.symbol;
  const status = (i) => i.statusLabel || (i.live ? "구독" : "최근 수신");
  const badge = (i) => '<span class="tape-status' + (i.live ? " tape-live" : "") + '">' +
    (i.live ? "● " : "") + esc(status(i)) + "</span>";
  const details = (i) => {
    if (!i.receivedAt) return i.asOf ? ["기준 " + clock(i.asOf)] : [];
    return [
      (i.quality?.split(" · ")[0] || "KIS") + " · " + (i.sourceDay || "기준일 미제공"),
      i.sourceTime ? "원본 " + clock(i.sourceTime) : "원본 시각 미제공",
      "수신 " + clock(i.receivedAt),
    ];
  };
  function itemMarkup(item) {
    const inner = '<span class="tape-name">' + esc(item.name) + (item.held ? ' <i>보유</i>' : "") + "</span>" +
      '<span class="tape-price">' + esc(price(item)) + "</span>" +
      '<span class="tape-change ' + tone(item.changePct) + '">' + esc(change(item.changePct)) + "</span>" +
      badge(item);
    const title = ' title="' + esc(details(item).join(" / ")) + '"';
    return item.kind === "stock"
      ? '<button type="button" class="tape-item"' + title + ' data-tape-market="' + esc(item.market) + '" data-tape-symbol="' + esc(item.symbol) + '">' + inner + "</button>"
      : '<span class="tape-item"' + title + '>' + inner + "</span>";
  }
  // The strip is a ring: the run of items is repeated until it covers the strip plus one run, and the track moves
  // by pixels from script, wrapping by exactly one run width. The first item therefore always follows the last one,
  // and a refresh or a change of symbols keeps the current position instead of restarting from the first item.
  const speed = 40; // px per second, whatever the number of symbols.
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  function ring(el) {
    if (el._ring) return el._ring;
    const r = (el._ring = { offset: 0, width: 0, last: 0, held: false, frame: 0 });
    const hold = (v) => () => { r.held = v; };
    el.addEventListener("mouseenter", hold(true));
    el.addEventListener("mouseleave", hold(false));
    el.addEventListener("focusin", hold(true));
    el.addEventListener("focusout", (e) => { if (!el.contains(e.relatedTarget)) r.held = false; });
    // Watches the strip and the first run, so a resize or a late web font re-measures the ring.
    if (typeof ResizeObserver === "function") (r.watch = new ResizeObserver(() => fill(el))).observe(el);
    const step = (t) => {
      r.frame = requestAnimationFrame(step);
      const dt = r.last ? Math.min(t - r.last, 100) / 1000 : 0;
      r.last = t;
      const track = el.firstElementChild;
      if (!track?.classList.contains("tape-track") || !r.width || still.matches) return;
      if (!r.held) r.offset = (r.offset + speed * dt) % r.width;
      track.style.transform = "translate3d(" + (-r.offset).toFixed(2) + "px,0,0)";
    };
    r.frame = requestAnimationFrame(step);
    return r;
  }
  // Measure one run and add copies until the strip never shows an empty end.
  function fill(el) {
    const r = el._ring, track = el.firstElementChild;
    if (!r || !track?.classList.contains("tape-track")) return;
    const runs = track.children, w = runs[0].getBoundingClientRect().width;
    if (!w) return;
    const need = Math.max(2, Math.ceil(el.clientWidth / w) + 1);
    while (runs.length < need) track.appendChild(runs[1].cloneNode(true));
    while (runs.length > need) track.lastElementChild.remove();
    r.width = w;
    r.offset %= w;
    if (!still.matches) track.style.transform = "translate3d(" + (-r.offset).toFixed(2) + "px,0,0)";
  }
  function draw(el, tape) {
    const items = (tape?.items || []).filter((i) => i.price != null);
    if (!items.length) {
      el.innerHTML = '<p class="tape-empty">시장 시세 수신 대기</p>';
      el._tapeKeys = "";
      if (el._ring) el._ring.width = 0;
      return;
    }
    ring(el);
    const keys = items.map(key).join(",");
    const run = items.map(itemMarkup).join("");
    // Copies stay clickable but out of the tab order and the accessibility tree.
    const copy = run.replaceAll("<button ", '<button tabindex="-1" ');
    if (el._tapeKeys !== keys) {
      el.innerHTML = '<div class="tape-track"><div class="tape-run">' + run + '</div><div class="tape-run" aria-hidden="true">' + copy + "</div></div>";
      el._tapeKeys = keys;
      el._run = run;
      const r = el._ring;
      if (r.watch) {
        if (r.first) r.watch.unobserve(r.first);
        r.watch.observe((r.first = el.firstElementChild.firstElementChild));
      }
    } else if (el._run !== run) {
      el._run = run;
      const runs = el.firstElementChild.children;
      runs[0].innerHTML = run;
      for (let i = 1; i < runs.length; i++) runs[i].innerHTML = copy;
    } else return;
    fill(el);
  }
  function cards(tape) {
    const items = tape?.items || [];
    if (!items.length) return note("시장 시세 수신 대기");
    return '<div class="quote-cards">' + items.map((i) =>
      '<div class="quote-card ' + tone(i.changePct) + '"><small>' + esc(i.name) + (i.kind === "index" ? "" : " · " + esc(i.symbol)) +
      "</small><strong>" + esc(i.price == null ? "—" : price(i)) + '</strong><span class="tape-change ' + tone(i.changePct) + '">' +
      esc(change(i.changePct)) + "</span>" + badge(i) +
      details(i).map((line) => "<small>" + esc(line) + "</small>").join("") + "</div>").join("") + "</div>";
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
    const status = tape?.feedStatus ? '<p class="tape-feed">' + esc(tape.feedStatus) + '</p>' : "";
    return '<section class="panel market-quotes"><div class="panel-head"><h2>시장 시세</h2></div>' + status + '<p class="caption">' + esc(tape?.source || "KIS") +
      " · 기준일은 거래소 현지 날짜입니다. ●는 원본과 수신 시각이 모두 최근 5분 이내인 장중 구독입니다. 조회 시세는 지연될 수 있습니다.</p>" + cards(tape) + closes(tape) + "</section>";
  }
  function renderSection(el, tape) {
    const html = section(tape);
    if (el._markup === html) return;
    // A tick must not collapse the close table or steal keyboard focus from its toggle.
    const previous = el.querySelector(".quote-details");
    const open = previous?.open;
    const focused = previous && previous.querySelector("summary") === document.activeElement;
    el.innerHTML = el._markup = html;
    if (open || focused) {
      const details = el.querySelector(".quote-details");
      details.open = open;
      if (focused) details.querySelector("summary").focus({preventScroll:true});
    }
  }
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-tape-symbol]");
    if (!el) return;
    navigate("markets");
    marketView.show(el.dataset.tapeMarket, el.dataset.tapeSymbol);
  });
  // Only points actually observed on this trading day. A single snapshot
  // cannot describe an intraday trend, and does not produce a chart.
  const observations=new Map();
  function indices(tape) {
    const list=(tape?.items||[]).filter(item=>item.kind==="index");
    if(!list.length)return note("주요 지수 수신 대기");
    return list.map(item=>{
      const day=item.sourceDay;
      const series=observations.get(key(item));
      const points=day && series?.day===day ? series.points : [];
      const time=Date.parse(item.sourceTime || item.asOf);
      if(day && Number.isFinite(item.price) && time>(points.at(-1)?.time??0)) {
        points.push({time,value:item.price});
        if(points.length>80)points.shift();
        observations.set(key(item),{day,points});
      }
      let spark="";
      if(points.length>=2) {
        const values=points.map(p=>p.value), low=Math.min(...values), high=Math.max(...values);
        const line=values.map((v,i)=>[64*i/(values.length-1),high===low?12:22-20*(v-low)/(high-low)].join(",")).join(" ");
        spark='<svg viewBox="0 0 64 24" role="img" aria-label="오늘 수신한 최근 '+points.length+'건의 순서별 추이"><polyline fill="none" stroke="currentColor" stroke-width="1.5" points="'+line+'"/></svg>';
      }
      return '<div class="ds-index '+tone(item.changePct)+'" title="'+esc(details(item).join(" · "))+'">'+
        '<span>'+esc(item.name)+'</span>'+spark+'<strong>'+esc(item.price==null?"—":price(item))+'</strong>'+
        '<b>'+esc(change(item.changePct))+'</b><small>'+esc(status(item))+'</small></div>';
    }).join("");
  }
  function reset() {
    observations.clear();
    // Logout removes both DOM trees. Do not reuse their cached markup on a
    // new session with the same index and symbol keys.
    const el=byId("tape"), r=el._ring;
    el._tapeKeys=el._run="";
    if(r){
      if(r.first) r.watch?.unobserve(r.first);
      r.first=null;
      r.width=r.offset=0;
      r.held=false;
    }
    byId("marketIndices")._markup="";
    byId("marketStrip").open=false;
  }
  return { draw, section, renderSection, indices, reset };
})();
