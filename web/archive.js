"use strict";
const archiveView = (() => {
  let section = "reports", category = "", query = "", rows = [], categories = [], cursor = null;
  let version = 0, detailVersion = 0, owner = false, ready = false, stamp = "", paging = false;
  const box = () => byId("archive");
  const status = (s) => ({pending: "답변 작성 중", failed: "답변 실패", interrupted: "답변 미완료", answered: "답변 완료"})[s] || "";
  const label = (r) => categories.find(c => c.id === r.kind)?.label || "";
  function runs(parts) {
    return (parts || []).map(r => {
      let value = esc(r.text);
      if (r.code) value = "<code>" + value + "</code>";
      if (r.bold) value = "<strong>" + value + "</strong>";
      if (r.italic) value = "<em>" + value + "</em>";
      if (r.strike) value = "<del>" + value + "</del>";
      if (/^https?:\/\//i.test(r.url || "")) value = '<a target="_blank" rel="noopener noreferrer" href="' + esc(r.url) + '">' + value + '</a>';
      return value;
    }).join("");
  }
  function renderBlocks(blocks) {
    return blocks.map(b => {
      switch (b.type) {
        case "heading": {
          const n = Math.max(2, Math.min(6, Number(b.depth) || 2));
          return "<h" + n + ">" + runs(b.runs) + "</h" + n + ">";
        }
        case "code": return "<pre><code>" + runs(b.runs) + "</code></pre>";
        case "rule": return "<hr>";
        case "quote": return "<blockquote>" + renderBlocks(b.blocks) + "</blockquote>";
        case "list": {
          const tag = b.start === null ? 'ul' : 'ol', start = Number.isInteger(b.start) ? ' start="' + b.start + '"' : '';
          return "<" + tag + start + ">" + b.items.map(i => "<li>" + renderBlocks(i) + "</li>").join("") + "</" + tag + ">";
        }
        case "table": return '<div class="archive-table"><table>' + b.rows.map((row, i) => {
          const tag = i === 0 ? "th" : "td";
          return "<tr>" + row.map(cell => "<" + tag + ">" + runs(cell) + "</" + tag + ">").join("") + "</tr>";
        }).join("") + "</table></div>";
        default: return "<p>" + runs(b.runs) + "</p>";
      }
    }).join("");
  }
  function markdown(blocks, fallback = "") {
    return '<div class="archive-md">' + (Array.isArray(blocks) ? renderBlocks(blocks) : "<p>" + esc(fallback) + "</p>") + "</div>";
  }
  async function detail(type, id) {
    const seq = ++detailVersion, identity = epoch, ctx = { kind: "archive", id, type };
    dialog(type === "reports" ? "평가서" : "질문과 답변", note("기록을 불러오는 중…"), ctx);
    const current = () => epoch === identity && seq === detailVersion && dialogContext === ctx && byId("detail").open;
    try {
      const d = await request("/api/archive/" + type + "/" + encodeURIComponent(id));
      if (!current()) return;
      const state = type === "reports" ? (d.status === "pending" ? "AI 해설 대기" : label(d)) : status(d.status);
      dialog(d.title, note([clock(d.scheduledFor || d.asOf), state].filter(Boolean).join(" · ")) +
        (d.body ? markdown(d.blocks, d.body) : note(status(d.status))) + refList(d.sources), ctx);
    } catch (e) { if (current()) byId("dialogError").textContent = e.message; }
  }
  function drawRows() {
    const questions = section === "questions";
    byId("archiveRows").innerHTML = rows.length ? rows.map(r => {
      const metadata = [clock(r.scheduledFor || r.asOf), questions ? status(r.status) : label(r),
        !questions && r.status === "pending" ? "AI 해설 대기" : ""].filter(Boolean).join(" · ");
      return '<div class="row"><div><strong>' + esc(r.title) + '</strong><small>' + esc(metadata) +
        '</small></div><button type="button" class="ref" data-archive-id="' + esc(r.id) + '">' +
        (questions ? "답변 열기" : "평가서 열기") + '</button></div>';
    }).join("") : note(query || category ? "조건에 맞는 기록이 없습니다." :
      (questions ? "저장된 질문이 없습니다. 아래에서 계좌에 질문해 보세요." : "저장된 평가서가 없습니다."));
    byId("archiveMore").hidden = !cursor;
    byId("archiveMore").disabled = false;
  }
  async function load(more = false) {
    if (!ready || (more && !cursor)) return;
    const seq = ++version, params = new URLSearchParams();
    if (more) params.set("cursor", cursor);
    if (query) params.set("q", query);
    if (category && section === "reports") params.set("kind", category);
    byId("archiveState").textContent = "기록을 불러오는 중…";
    byId("archiveMore").disabled = true;
    if (!more) { rows = []; cursor = null; paging = false; byId("archiveRows").replaceChildren(); byId("archiveMore").hidden = true; }
    try {
      const r = await request("/api/archive/" + section + "?" + params);
      if (seq !== version) return;
      if (section === "reports" && JSON.stringify(categories) !== JSON.stringify(r.categories)) {
        categories = r.categories;
        byId("archiveKind").innerHTML = '<option value="">모든 종류</option>' + categories.map(c =>
          '<option value="' + esc(c.id) + '">' + esc(c.label) + '</option>').join("");
        byId("archiveKind").value = category;
      }
      if (more) paging = true;
      rows = more ? rows.concat(r.items) : r.items;
      cursor = r.next;
      byId("archiveState").textContent = "";
      drawRows();
    } catch (e) {
      if (seq === version) { byId("archiveState").textContent = e.message; byId("archiveMore").disabled = false; }
    }
  }
  function controls() {
    const questions = section === "questions";
    byId("archiveReports").setAttribute("aria-pressed", String(!questions));
    byId("archiveQuestions").setAttribute("aria-pressed", String(questions));
    byId("archiveQuestions").hidden = !owner;
    byId("archiveKindLabel").hidden = questions;
    byId("archiveQuery").placeholder = questions ? "질문 또는 답변 검색" : "제목 또는 본문 검색";
    byId("archiveTitle").textContent = questions ? "질문 보관함" : "평가서 보관함";
  }
  function install() {
    const root = box();
    root.innerHTML = '<section class="panel"><div class="panel-head"><h2 id="archiveTitle">평가서 보관함</h2>' +
      '<button type="button" id="archiveReload">새로고침</button></div><div class="archive-tabs">' +
      '<button type="button" id="archiveReports">평가서</button><button type="button" id="archiveQuestions">질문과 답변</button></div>' +
      '<form class="archive-filters" id="archiveSearch"><label id="archiveKindLabel">평가서 종류<select id="archiveKind"><option value="">모든 종류</option></select></label>' +
      '<label>검색어<input type="search" id="archiveQuery" maxlength="160"></label><button type="submit">검색</button></form>' +
      '<p role="status" id="archiveState" class="meta"></p><div id="archiveRows"></div><button type="button" id="archiveMore" hidden>이전 기록 더 보기</button></section>';
    function choose(value) {
      if (section === value) return;
      section = value; query = ""; category = ""; byId("archiveQuery").value = ""; byId("archiveKind").value = "";
      controls(); void load();
    }
    byId("archiveReports").onclick = () => choose("reports");
    byId("archiveQuestions").onclick = () => choose("questions");
    byId("archiveSearch").onsubmit = event => { event.preventDefault(); query = byId("archiveQuery").value.trim(); void load(); };
    byId("archiveKind").onchange = () => { category = byId("archiveKind").value; query = byId("archiveQuery").value.trim(); void load(); };
    byId("archiveMore").onclick = () => void load(true);
    byId("archiveReload").onclick = () => void load();
    byId("archiveRows").onclick = event => {
      const target = event.target.closest("[data-archive-id]");
      if (target) void detail(section, target.dataset.archiveId);
    };
    ready = true;
  }
  const signature = s => (s?.reports || []).map(r => r.id + "/" + r.analysisStatus).join("|");
  function open(s = snapshot) {
    const root = box();
    if (!root || !s) return;
    root.hidden = false;
    owner = s.canManageStrategy === true;
    if (!owner && section === "questions") section = "reports";
    if (!ready) install();
    stamp = signature(s);
    controls(); void load();
  }
  function sync(s) {
    if (page !== "ax") return;
    if (!ready || owner !== (s.canManageStrategy === true)) return open(s);
    const next = signature(s);
    if (stamp !== next && section === "reports" && !paging) void load();
    stamp = next;
  }
  function reset() {
    version++; detailVersion++;
    section = "reports"; category = ""; query = ""; rows = []; categories = []; cursor = null;
    ready = false; owner = false; stamp = ""; paging = false;
    if (box()) { box().hidden = true; box().replaceChildren(); }
  }
  function refresh(type) { if (ready && page === "ax" && section === type) void load(); }
  return { open, sync, reset, detail, refresh, markdown };
})();
