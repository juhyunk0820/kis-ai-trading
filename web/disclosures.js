"use strict";
// 공시 보드: stored DART filings by day, kind and scope, with risk and 내 종목 marks.
const disclosuresView = (() => {
  const root = document.getElementById("disclosures");
  const fresh = () => ({ data: null, day: "", scope: "all", kind: "", q: "", error: "" });
  let st = fresh(), visit = 0, typing = null;
  const scopes = [["all", "전체"], ["mine", "내 종목"], ["risk", "위험 공시"]];
  const kinds = { risk: "위험 공시", earnings: "실적", major: "주요사항", ownership: "지분·소유", periodic: "정기보고서", fair: "공정·자율공시", other: "기타" };

  async function load() {
    const mine = ++visit;
    const params = new URLSearchParams({ scope: st.scope });
    if (st.day) params.set("day", st.day);
    if (st.kind) params.set("kind", st.kind);
    if (st.q.trim()) params.set("q", st.q.trim());
    try {
      const data = await request("/api/disclosures?" + params);
      if (mine !== visit) return;
      st.data = data; st.day = data.day ?? ""; st.error = "";
    } catch (e) { if (mine === visit) st.error = e.message || "조회 실패"; }
    draw();
  }
  function row(x) {
    const title = x.url ? '<a href="' + esc(x.url) + '" target="_blank" rel="noopener noreferrer">' + esc(x.reportName) + "</a>" : esc(x.reportName);
    return '<li class="dis-row' + (x.risk ? " dis-risky" : "") + '"><span class="dis-kind ' + esc(x.kind) + '">' + esc(kinds[x.kind] ?? x.kind) + "</span>" +
      '<span class="dis-corp"><b>' + esc(x.corpName) + '</b> <span class="meta">' + esc(x.symbol) + "</span>" +
      (x.held ? ' <span class="chip mine">보유</span>' : x.watched ? ' <span class="chip mine">시그널 대상</span>' : "") + "</span>" +
      '<span class="dis-title">' + title + (x.risk ? ' <span class="dis-flag ' + esc(x.risk.severity) + '">' + esc(x.risk.label) + "</span>" : "") + "</span>" +
      '<span class="meta">' + esc(x.day) + " · " + esc(x.filer) + "</span></li>";
  }
  function draw() {
    if (root.hidden) return;
    const d = st.data;
    const focused = document.activeElement?.id === "disQuery";
    let html = '<section class="panel"><div class="panel-head"><div class="controls" role="group" aria-label="범위">' +
      scopes.map(([k, l]) => '<button type="button" class="chip" data-scope="' + k + '" aria-pressed="' + (st.scope === k) + '">' + l + "</button>").join("") + "</div>" +
      '<div class="controls"><label>날짜 <select id="disDay">' + (d?.days ?? []).map((x) => '<option value="' + esc(x.day) + '"' + (x.day === st.day ? " selected" : "") + ">" + esc(x.day) + " · " + x.n + "건</option>").join("") +
      '</select></label><input id="disQuery" type="search" placeholder="회사명·종목코드·보고서명" value="' + esc(st.q) + '" aria-label="공시 검색"></div></div>';
    if (st.error) html += '<p class="status-note" role="alert">' + esc(st.error) + "</p>";
    if (!d) html += note("불러오는 중입니다.");
    else {
      html += '<p class="meta">' + esc(d.note) + (d.fetchedAt ? " · 수집 " + esc(new Date(d.fetchedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })) : "") + "</p>";
      if (d.day) html += '<div class="controls" role="group" aria-label="공시 종류"><button type="button" class="chip" data-kind="" aria-pressed="' + (!st.kind) + '">전체 ' + (d.total ?? 0) + "</button>" +
        Object.entries(kinds).map(([k, l]) => '<button type="button" class="chip" data-kind="' + k + '" aria-pressed="' + (st.kind === k) + '"' + (d.counts[k] ? "" : " disabled") + ">" + l + " " + (d.counts[k] ?? 0) + "</button>").join("") + "</div>";
      html += d.items.length ? '<ul class="dis-list">' + d.items.map(row).join("") + "</ul>" + (d.items.length >= 300 ? '<p class="meta">앞의 300건만 보여줍니다. 종류나 검색으로 좁혀 보세요.</p>' : "")
        : note(st.scope === "mine" ? "보유 종목이나 시그널 대상 종목의 공시가 이 날짜에 없습니다." : "해당하는 공시가 없습니다.");
    }
    root.innerHTML = html + "</section>";
    if (focused) { const q = document.getElementById("disQuery"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    if (b.dataset.scope) { st.scope = b.dataset.scope; st.kind = ""; void load(); return; }
    if (b.dataset.kind !== undefined) { st.kind = b.dataset.kind; void load(); }
  });
  root.addEventListener("change", (e) => { if (e.target.id === "disDay") { st.day = e.target.value; void load(); } });
  root.addEventListener("input", (e) => {
    if (e.target.id !== "disQuery") return;
    st.q = e.target.value; clearTimeout(typing); typing = setTimeout(() => void load(), 300);
  });
  function open() { draw(); void load(); }
  function reset() { visit++; clearTimeout(typing); st = fresh(); root.innerHTML = ""; }
  return { open, reset };
})();
