"use strict";
// 시장 개관 for the 시장 screen: breadth, heatmap, index contribution, sector ranking and new highs.
const overviewView = (() => {
  const sign = (v, d = 2) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(d));
  const tone = (v) => (v == null || v === 0 ? "flat" : v > 0 ? "up" : "down");
  function tileColor(change) {
    const a = 0.18 + Math.min(Math.abs(change) / 4, 1) * 0.62;
    return change > 0 ? "rgba(242,97,109," + a.toFixed(2) + ")" : change < 0 ? "rgba(92,155,255," + a.toFixed(2) + ")" : "rgba(159,179,200,.18)";
  }
  const stockButton = (s, extra = "") =>
    '<button type="button" class="ov-stock" data-market-symbol="' + esc(s.symbol) + '"><span>' + esc(s.name) + "</span>" + extra + "</button>";
  function breadth(o) {
    const { up, down, flat } = o.breadth, total = up + down + flat || 1;
    const bar = (n, cls) => (n ? '<i class="' + cls + '" data-flex="' + n + '"></i>' : "");
    return '<div class="ov-block"><h4>시장 폭</h4><div class="ov-breadth">' + bar(up, "up-bg") + bar(flat, "flat-bg") + bar(down, "down-bg") + "</div>" +
      '<p class="ov-legend"><span class="up">상승 ' + up + "</span> · <span class=\"flat\">보합 " + flat + '</span> · <span class="down">하락 ' + down +
      "</span> · 상승 비율 " + Math.round((up / total) * 100) + "%</p></div>";
  }
  function heatmap(o) {
    if (!o.heatmap.length) return "";
    const max = Math.sqrt(o.heatmap[0].weight) || 1;
    return '<div class="ov-block"><h4>시장 한눈에 보기 <small>' + (o.market === "KR" ? "시가총액" : "거래대금") + " 상위 " + o.heatmap.length + "종목</small></h4>" +
      '<div class="ov-heatmap">' + o.heatmap.map((s) => {
        const grow = Math.max(1, Math.round((Math.sqrt(s.weight) / max) * 12));
        return '<button type="button" class="ov-tile" data-market-symbol="' + esc(s.symbol) + '" data-grow="' + grow + '" data-tile="' + esc(tileColor(s.changePct)) + '" title="' + esc(s.name + " " + sign(s.changePct) + "%") + '"><b>' + esc(s.name) + "</b><small>" + esc(sign(s.changePct)) + "%</small></button>";
      }).join("") + "</div></div>";
  }
  function contribution(o) {
    if (!o.contribution) return "";
    const side = (title, list) => '<div><h5>' + title + "</h5>" + (list.length ? list.map((s) =>
      '<div class="ov-row">' + stockButton(s) + '<span class="' + tone(s.points) + '">' + esc(sign(s.points, 3)) + "%p</span></div>").join("") : note("없음")) + "</div>";
    return '<div class="ov-block"><h4>지수를 움직인 종목 <small>시가총액 가중 추정치</small></h4><div class="ov-columns">' +
      ["KOSPI", "KOSDAQ"].map((ex) => {
        const c = o.contribution[ex];
        if (!c?.members) return '<div><h5>' + ex + "</h5>" + note("시가총액 자료 대기") + "</div>";
        return '<div><h5>' + ex + ' <span class="' + tone(c.total) + '">' + esc(sign(c.total)) + "%</span> <small>" + c.members + "종목</small></h5>" +
          '<div class="ov-columns">' + side("올린 종목", c.up.slice(0, 5)) + side("내린 종목", c.down.slice(0, 5)) + "</div></div>";
      }).join("") + "</div></div>";
  }
  function sectors(o) {
    if (o.market !== "KR") return '<div class="ov-block"><h4>업종 랭킹</h4>' + note("미국 업종 이름 자료는 아직 연결 전입니다.") + "</div>";
    if (!o.sectors.length) return '<div class="ov-block"><h4>업종 랭킹</h4>' + note("업종 코드 수집 대기") + "</div>";
    return '<div class="ov-block"><h4>업종 랭킹 <small>시가총액 가중</small></h4><table class="ov-table"><thead><tr><th>업종</th><th>1일</th><th>20일</th><th>대장주</th></tr></thead><tbody>' +
      o.sectors.slice(0, 12).map((g) => "<tr><td>" + esc(g.name) + " <small>" + esc(g.exchange) + " · " + g.count + "</small></td>" +
        '<td class="' + tone(g.change1dPct) + '">' + esc(sign(g.change1dPct)) + '%</td><td class="' + tone(g.change20dPct) + '">' + esc(sign(g.change20dPct)) +
        "%</td><td>" + esc(g.leader) + "</td></tr>").join("") + "</tbody></table></div>";
  }
  function highs(o) {
    const list = (title, items, extra) => '<div><h5>' + title + " <small>" + items.length + "</small></h5>" + (items.length ? items.slice(0, 6).map((s) =>
      '<div class="ov-row">' + stockButton(s) + extra(s) + "</div>").join("") : note("해당 종목 없음")) + "</div>";
    const change = (s) => '<span class="' + tone(s.changePct) + '">' + esc(sign(s.changePct)) + "%</span>";
    return '<div class="ov-block"><h4>신고가·신저가·거래량 급증 <small>최근 ' + o.highs.window + "거래일 기준</small></h4><div class=\"ov-columns three\">" +
      list("신고가", o.highs.high, change) + list("신저가", o.highs.low, change) +
      list("거래량 급증", o.highs.surge, (s) => "<span>평소의 " + esc(s.surge) + "배</span>") + "</div></div>";
  }
  function markup(state) {
    if (!state || (!state.data && !state.error)) return '<section class="panel"><div class="panel-head"><h2>시장 개관</h2></div>' + note("시장 개관 계산 중") + "</section>";
    if (!state.data) return '<section class="panel"><div class="panel-head"><h2>시장 개관</h2></div>' + note(state.error) + "</section>";
    const o = state.data;
    if (!o.day || !o.coverage.measured) return '<section class="panel"><div class="panel-head"><h2>시장 개관</h2></div>' + note("저장된 일봉이 아직 없습니다.") + "</section>";
    return '<section class="panel market-overview"><div class="panel-head"><h2>시장 개관 · ' + esc(o.day) + "</h2></div>" +
      '<p class="caption">' + esc(o.source) + " · 측정 " + o.coverage.measured + "/" + o.coverage.total + "종목. 일봉을 순환 수집하므로 수집이 끝난 종목만 반영합니다.</p>" +
      breadth(o) + heatmap(o) + contribution(o) + sectors(o) + highs(o) + "</section>";
  }
  // The page's CSP allows no style attributes, so sizes and colours are set through the DOM after each render.
  function paint(root) {
    if (!root) return;
    for (const el of root.querySelectorAll("[data-flex]")) el.style.flex = el.dataset.flex;
    for (const el of root.querySelectorAll("[data-grow]")) {
      el.style.flexGrow = el.dataset.grow;el.style.flexBasis = Math.max(84, Number(el.dataset.grow) * 22) + "px";el.style.background = el.dataset.tile;
    }
  }
  return { markup, paint };
})();
