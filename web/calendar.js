"use strict";
// 이벤트 캘린더: market closures, changed hours and option expiries for everyone; the owner also sees report schedules,
// the weekly recommendation test and review, and filings of held or watched stocks. Dates are each market's local date.
const calendarView = (() => {
  const root = document.getElementById("calendar");
  const fresh = () => ({ market: "all", data: null, error: "", start: null });
  let st = fresh(), visit = 0;
  const wd = ["일", "월", "화", "수", "목", "금", "토"];
  const addDays = (date, n) => new Date(Date.parse(date + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const label = (date) => { const d = new Date(date + "T00:00:00Z"); return (d.getUTCMonth() + 1) + "월 " + d.getUTCDate() + "일 (" + wd[d.getUTCDay()] + ")"; };
  function item(i) {
    return '<li class="cal-item" data-cal-kind="' + esc(i.kind) + '"><span class="cal-kind">' + esc(st.data.kinds[i.kind] || i.kind) + "</span>" +
      '<div><strong>' + esc(i.title) + (i.time ? ' <span class="meta">' + esc(i.time) + "</span>" : "") + "</strong>" +
      '<p class="meta">' + esc(i.detail) + "</p></div></li>";
  }
  function draw() {
    if (root.hidden) return;
    const d = st.data;
    const items = (d?.items ?? []).filter((i) => st.market === "all" || i.market === st.market || (i.market == null && st.market !== "all"));
    const byDate = new Map();
    for (const i of items) byDate.set(i.date, [...(byDate.get(i.date) || []), i]);
    const head = '<div class="panel-head"><div class="controls sig-toggle" role="group" aria-label="시장">' +
      [["all", "전체"], ["KR", "국내"], ["US", "미국"]].map(([m, l]) => '<button type="button" data-cal-market="' + m + '" aria-pressed="' + (st.market === m) + '">' + l + "</button>").join("") +
      '</div><div class="controls"><button type="button" data-cal-step="-28">이전 4주</button><button type="button" data-cal-step="0">오늘</button><button type="button" data-cal-step="28">다음 4주</button></div></div>';
    const days = [...byDate.keys()];
    root.innerHTML = '<section class="panel">' + head +
      (d ? '<p class="meta">' + esc(d.from) + " ~ " + esc(d.to) + " · " + esc(d.note) + "</p>" : "") +
      (st.error ? '<p class="status-note" role="alert">' + esc(st.error) + "</p>" : "") +
      (!d ? note("일정을 불러오는 중입니다.") : !days.length ? note("이 기간에는 표시할 일정이 없습니다.") :
        '<ol class="cal-days">' + days.map((date) => '<li class="cal-day' + (date === d.today ? " today" : date < d.today ? " past" : "") + '"><h3>' + label(date) +
          (date === d.today ? ' <span class="chip">오늘</span>' : "") + '</h3><ul class="cal-items">' + byDate.get(date).map(item).join("") + "</ul></li>").join("") + "</ol>") + "</section>";
  }
  async function load() {
    const mine = ++visit;
    const q = st.start ? "?from=" + st.start + "&to=" + addDays(st.start, 42) : "";
    try { const d = await request("/api/calendar" + q); if (mine === visit) { st.data = d; st.error = ""; } }
    catch (e) { if (mine === visit) st.error = e.message; }
    if (mine === visit) draw();
  }
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.calMarket) { st.market = b.dataset.calMarket; draw(); return; }
    if (b.dataset.calStep != null) {
      const n = Number(b.dataset.calStep);
      st.start = n === 0 || !st.data ? null : addDays(st.data.from, n);
      void load();
    }
  });
  function open() { draw(); void load(); }
  function reset() { visit++; st = fresh(); root.innerHTML = ""; }
  return { open, reset };
})();
