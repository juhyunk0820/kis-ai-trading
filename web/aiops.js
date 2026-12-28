"use strict";
// 운영 관리 › AI 운영: 담당 AI의 호출·비용·오류(개요), 호출 기록(트레이스), 프롬프트 버전, 지식 저장소(RAG),
// 외부 AI 연결(MCP), 데이터 지도(앱 데이터 이해 계층), 저장소·백업을 한 화면에서 본다. Windows 앱 desktop/src/AiOps.tsx와 같은 내용.
const aiOpsView = (() => {
  const root = document.getElementById("aiops");
  const tabs = [["overview", "개요"], ...qualityView.tabs, ["traces", "트레이스"], ["versions", "버전"], ["knowledge", "지식 저장소"], ["mcp", "외부 AI 연결"], ["datamap", "데이터 지도"], ["storage", "저장소·백업"]];
  const traceName = { "ax.chat": "AX 대화", "preopen.plan": "장전 판단", report: "보고서", weekly_review: "주간 리뷰", strategy_rules: "전략 변환", backtest_commentary: "백테스트 해설", mcp: "외부 AI 연결" };
  const taskName = { session_candidates: "장전 판단", ax_answer: "총괄 AI (AX 대화)", portfolio_report: "보고서", weekly_review: "주간 리뷰", strategy_rules: "전략 변환", backtest_commentary: "백테스트 해설", kb_embed: "지식 색인", kb_query: "지식 검색" };
  const kbKinds = [["report", "보고서"], ["news", "뉴스"], ["disclosure", "공시"], ["journal", "매매 일지"], ["chat", "지난 AX 대화"]];
  const fresh = () => ({ tab: "overview", roles: null, usage: null, traces: null, events: null, prompts: null, kb: null, hits: null, mcp: null, created: null, storage: null, catalog: null, focus: "",
    trace: null, traceId: "", failedOnly: false, task: "", version: null, versionId: "", prev: null, busy: "", error: "", query: { text: "", asOf: "", kinds: [] } });
  let st = fresh(), visit = 0, session = 0;
  const num = (n) => Number(n || 0).toLocaleString("ko-KR");
  const usd = (n) => (n == null ? "단가 미등록" : "$" + (n < 0.01 ? Number(n).toFixed(4) : Number(n).toFixed(2)));
  const sec = (ms) => (ms == null ? "—" : (ms / 1000).toFixed(1) + "초");
  const gb = (n) => (Number(n || 0) / 1073741824).toFixed(1) + "GB";
  const size = (n) => (Number(n || 0) >= 1073741824 ? gb(n) : (Number(n || 0) / 1048576).toFixed(1) + "MB");
  const seoulDay = (d = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(d);
  const errBox = () => (st.error ? '<p class="status-note" role="alert">' + esc(st.error) + "</p>" : "");
  const hm = (v) => (v ? new Intl.DateTimeFormat("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul" }).format(new Date(v)) : "—");
  const short = (id) => (id ? id.split("@")[1]?.slice(0, 7) ?? id : "—");

  async function load(what) {
    const mine = ++visit;
    if (qualityView.has(what)) return;
    try {
      if (what === "overview") {
        const [roles, usage, traces, events] = await Promise.all([request("/api/ai-roles"), request("/api/ai/usage?days=7"),
          request("/api/ai/traces?limit=50"), request("/api/events?limit=40&kind=storage&kind=mcp&kind=ai")]);
        if (mine !== visit) return;
        Object.assign(st, { roles, usage, traces, events: events.events });
      } else if (what === "traces") {
        const traces = await request("/api/ai/traces?limit=60" + (st.failedOnly ? "&failed=1" : ""));
        if (mine !== visit) return;
        st.traces = traces;
        if (!st.traceId && traces.length) void openTrace(traces[0].id);
      } else if (what === "versions") {
        const prompts = await request("/api/ai/prompts");
        if (mine !== visit) return;
        st.prompts = prompts;
        if (!st.task && prompts.length) st.task = prompts[0].task;
      } else if (what === "knowledge") {
        const kb = await request("/api/knowledge");
        if (mine !== visit) return;
        st.kb = kb;
      } else if (what === "mcp") {
        const r = await request("/api/mcp/clients");
        if (mine !== visit) return;
        st.mcp = r.clients;
      } else if (what === "datamap") {
        const c = await request("/api/semantic/catalog");
        if (mine !== visit) return;
        st.catalog = c;
      } else if (what === "storage") {
        const s = await request("/api/storage");
        if (mine !== visit) return;
        st.storage = s;
      }
      st.error = "";
    } catch (e) { if (mine === visit) st.error = e.message || "불러오지 못했습니다."; }
    draw();
  }
  async function openTrace(id) {
    st.traceId = id; st.trace = "loading"; draw();
    try { const t = await request("/api/ai/traces/" + encodeURIComponent(id)); if (st.traceId === id) st.trace = t; }
    catch (e) { if (st.traceId === id) { st.trace = null; st.error = e.message; } }
    draw();
  }
  async function openVersion(id) {
    st.versionId = id; st.version = "loading"; st.prev = null; draw();
    const list = (st.prompts ?? []).filter((v) => v.task === st.task);
    const at = list.findIndex((v) => v.id === id);
    const prevId = at >= 0 ? list[at + 1]?.id : null;
    st.prevMissing = at < 0;
    try {
      const [v, p] = await Promise.all([request("/api/ai/prompts/" + encodeURIComponent(id)), prevId ? request("/api/ai/prompts/" + encodeURIComponent(prevId)) : null]);
      if (st.versionId === id) { st.version = v; st.prev = p; }
    } catch (e) { if (st.versionId === id) { st.version = null; st.error = e.message; } }
    draw();
  }

  // ── 개요 ─────────────────────────────────────────────
  function overview() {
    if (!st.roles || !st.usage || !st.traces) return note("불러오는 중입니다…");
    const today = seoulDay();
    const rows = st.usage.days;
    const todayRows = rows.filter((r) => r.day === today);
    const sum = (list, k) => list.reduce((a, r) => a + (r[k] || 0), 0);
    const calls = sum(todayRows, "calls"), errors = sum(todayRows, "errors");
    const unpriced = sum(todayRows, "unpriced");
    const cost = todayRows.some((r) => r.costUsd != null) ? sum(todayRows, "costUsd") : null;
    const yesterday = seoulDay(new Date(Date.now() - 86400000));
    const yCalls = sum(rows.filter((r) => r.day === yesterday), "calls");
    const hourAgo = Date.now() - 3600000;
    const recent = st.traces.filter((t) => Date.parse(t.startedAt) >= hourAgo);
    const recentFail = recent.filter((t) => t.ok === false || t.errors).length;
    const kpi = (label, value, sub) => '<div class="ops-kpi"><span>' + esc(label) + "</span><b>" + esc(value) + "</b><small>" + esc(sub) + "</small></div>";
    let html = '<div class="ops-kpis">' +
      kpi("오늘 호출", num(calls) + "회", "어제 " + num(yCalls) + "회") +
      kpi("오늘 실패", num(errors) + "회", calls ? "실패율 " + ((errors / calls) * 100).toFixed(1) + "%" : "호출 없음") +
      kpi("최근 1시간 작업", num(recent.length) + (recent.length >= st.traces.length ? "건 이상" : "건"), (recentFail ? "그중 실패 " + recentFail + "건" : "실패 없음") + (recent.length >= st.traces.length ? " · 최근 " + st.traces.length + "건만 셈" : "")) +
      kpi("오늘 비용", cost == null ? (calls ? "단가 미등록" : "$0") : usd(cost), unpriced ? "단가 없는 호출 " + num(unpriced) + "회" : "모델 단가 기준 추정") + "</div>";
    // 담당 AI 표
    html += '<section class="panel"><div class="panel-head"><h2>담당 AI</h2>' + (st.roles.simulated ? '<span class="meta">합성 계좌 · 실제 AI 호출 없음</span>' : "") + "</div>" +
      '<div class="ops-scroll"><table class="ops-table"><thead><tr><th>역할</th><th>모델</th><th>오늘 호출</th><th>실패</th><th>토큰</th><th>마지막 호출</th><th>상태</th></tr></thead><tbody>' +
      st.roles.roles.map((r) => {
        const last = r.last;
        return "<tr><td><b>" + esc(r.label) + '</b><small class="ops-sub">' + esc(r.when) + "</small></td><td>" + esc(r.model || (st.roles.simulated ? "AI 호출 없음" : "키 등록 대기")) +
          (r.modelOverride ? ' <span class="chip">지정</span>' : "") + "</td><td>" + num(r.today.calls) + "</td><td" + (r.today.errors ? ' class="ops-bad"' : "") + ">" + num(r.today.errors) + "</td><td>" +
          num(r.today.inputTokens + r.today.outputTokens) + "</td><td>" + (last ? esc(clock(last.at)) + '<small class="ops-sub">' + (last.ok ? "성공" : "실패 · " + esc(last.error || "")) + " · " + sec(last.ms) + "</small>" : '<span class="meta">아직 없음</span>') +
          "</td><td>" + esc(r.state || "—") + "</td></tr>";
      }).join("") + "</tbody></table></div>" +
      note("모델 변경은 오른쪽 아래 AX 패널의 담당 AI 탭에서 합니다.") + "</section>";
    // 7일 비용·호출 막대
    const days = [];
    for (let i = 6; i >= 0; i--) days.push(seoulDay(new Date(Date.now() - i * 86400000)));
    const byDay = days.map((d) => { const list = rows.filter((r) => r.day === d); return { d, calls: sum(list, "calls"), cost: list.some((r) => r.costUsd != null) ? sum(list, "costUsd") : null }; });
    const anyCost = byDay.some((x) => x.cost != null);
    const metric = anyCost ? "cost" : "calls";
    const max = Math.max(...byDay.map((x) => x[metric] || 0), metric === "cost" ? 0.0001 : 1);
    html += '<div class="ops-grid"><section class="panel"><div class="panel-head"><h2>최근 7일 ' + (anyCost ? "비용" : "호출") + "</h2>" +
      '<span class="meta">' + (anyCost ? "모델 단가로 계산한 추정치" : "단가가 등록되면 비용으로 바뀝니다") + "</span></div>" +
      '<ol class="ops-bars">' + byDay.map((x) => '<li><span class="ops-bar-val">' + esc(metric === "cost" ? (x.cost == null ? "—" : usd(x.cost)) : num(x.calls)) +
        '</span><i class="ops-bar" data-h="' + Math.round(((x[metric] || 0) / max) * 100) + '"></i><span class="ops-bar-day">' + esc(x.d === today ? "오늘" : x.d.slice(5).replace("-", "/")) + "</span></li>").join("") + "</ol></section>";
    // AI·저장소 알림
    const ev = st.events ?? [];
    html += '<section class="panel"><div class="panel-head"><h2>AI·저장소 알림</h2></div>' +
      (ev.length ? '<ol class="ops-events">' + ev.slice(0, 8).map((e) => '<li data-sev="' + esc(e.severity) + '"><small>' + esc(e.kind) + " · " + esc(clock(e.at)) + "</small><b>" + esc(e.title) + "</b>" +
        (e.body ? "<span>" + esc(e.body) + "</span>" : "") + "</li>").join("") + "</ol>" : note("아직 알림이 없습니다. 백업 완료·실패, 디스크 부족, 외부 AI 연결이 여기에 쌓입니다.")) +
      "</section></div>";
    // 실패한 최근 작업
    const failed = st.traces.filter((t) => t.ok === false || t.errors).slice(0, 5);
    if (failed.length) html += '<section class="panel"><div class="panel-head"><h2>최근 실패</h2></div><ul class="ops-list">' + failed.map((t) =>
      '<li><button type="button" class="ref" data-open-trace="' + esc(t.id) + '">' + esc(traceName[t.name] || t.name) + "</button> " + esc(clock(t.startedAt)) + (t.error ? " · " + esc(t.error) : "") + "</li>").join("") + "</ul></section>";
    return html;
  }

  // ── 트레이스 ─────────────────────────────────────────
  function traceList() {
    const list = st.traces;
    let html = '<div class="ops-split"><section class="panel ops-side"><div class="panel-head"><h2>AI 작업 기록</h2>' +
      '<label class="ops-check"><input type="checkbox" id="opsFailed"' + (st.failedOnly ? " checked" : "") + "> 실패만</label></div>";
    if (!list) html += note("불러오는 중입니다…");
    else if (!list.length) html += note(st.failedOnly ? "실패한 작업이 없습니다." : "아직 기록된 AI 작업이 없습니다. AX 대화, 장전 판단, 보고서가 AI를 부르면 여기에 쌓입니다.");
    else html += '<ol class="ops-traces">' + list.map((t) => {
      const bad = t.ok === false || t.errors;
      return '<li><button type="button" data-open-trace="' + esc(t.id) + '" aria-pressed="' + (t.id === st.traceId) + '"><span class="ops-pill" data-ok="' + String(!bad) + '">' + (bad ? "실패" : "통과") + "</span>" +
        "<b>" + esc(traceName[t.name] || t.name) + (t.subject ? " · " + esc(t.subject) : "") + "</b><small>" + esc(clock(t.startedAt)) + " · " + sec(t.ms) + " · 호출 " + num(t.calls) +
        (t.steps ? " · 도구 " + num(t.steps) : "") + " · " + esc(usd(t.costUsd)) + "</small></button></li>";
    }).join("") + "</ol>";
    return html + "</section>" + '<section class="panel ops-main">' + traceDetail() + "</section></div>";
  }
  function pretty(v) {
    if (v == null) return "";
    try { return JSON.stringify(typeof v === "string" ? JSON.parse(v) : v, null, 2); } catch { return String(v); }
  }
  function traceDetail() {
    const t = st.trace;
    if (t === "loading") return note("불러오는 중입니다…");
    if (!t) return note("왼쪽에서 기록을 고르면 모델 호출과 도구 단계를 순서대로 보여 줍니다.");
    const calls = t.calls ?? [], spans = t.spans ?? [];
    const input = calls.reduce((a, c) => a + (c.inputTokens || 0), 0), cached = calls.reduce((a, c) => a + (c.cachedTokens || 0), 0), output = calls.reduce((a, c) => a + (c.outputTokens || 0), 0);
    const cost = calls.length && calls.every((c) => c.costUsd != null) ? calls.reduce((a, c) => a + c.costUsd, 0) : null;
    const ms = t.endedAt ? Date.parse(t.endedAt) - Date.parse(t.startedAt) : null;
    const steps = [...calls.map((c) => ({ at: c.at, kind: "call", x: c })), ...spans.map((s) => ({ at: s.at, kind: "span", x: s }))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    return '<div class="panel-head"><h2>' + esc(traceName[t.name] || t.name) + (t.subject ? " · " + esc(t.subject) : "") + "</h2><span class=\"ops-pill\" data-ok=\"" + String(t.ok !== false) + '">' +
      (t.ok === false ? "실패" : t.ok ? "통과" : "진행 중") + "</span></div>" +
      '<p class="ops-facts">' + esc(clock(t.startedAt)) + " · 총 " + sec(ms) + " · 토큰 입력 " + num(input) + (cached ? " (캐시 " + num(cached) + ")" : "") + " / 출력 " + num(output) + " · 비용 " + esc(usd(cost)) + "</p>" +
      (t.error ? '<p class="status-note" role="alert">' + esc(t.error) + "</p>" : "") +
      '<ol class="ops-steps">' + steps.map(({ kind, x }) => kind === "call"
        ? '<li data-ok="' + String(x.ok) + '"><div class="ops-step-head"><b>모델 호출 · ' + esc(taskName[x.task] || x.task) + "</b><span>" + sec(x.ms) + "</span></div><small>" + esc(x.model) +
          (x.promptVersion ? ' · 버전 <button type="button" class="ref" data-open-version="' + esc(x.promptVersion) + '">' + esc(short(x.promptVersion)) + "</button>" : "") +
          " · 입력 " + num(x.inputTokens) + (x.cachedTokens ? " (캐시 " + num(x.cachedTokens) + ")" : "") + " · 출력 " + num(x.outputTokens) + (x.reasoningTokens ? " (추론 " + num(x.reasoningTokens) + ")" : "") +
          " · " + esc(usd(x.costUsd)) + "</small>" + (x.ok ? "" : '<small class="ops-bad">' + esc(x.error || "실패") + "</small>") +
          (x.request || x.response ? "<details><summary>입력·출력 보기</summary>" + (x.request ? "<h4>입력</h4><pre>" + esc(pretty(x.request)) + "</pre>" : "") + (x.response ? "<h4>출력</h4><pre>" + esc(pretty(x.response)) + "</pre>" : "") + "</details>"
            : x.purgedAt ? note("본문은 보관 기간이 지나 지웠습니다.") : x.archivedKey ? note("본문은 R2에 보관되어 있습니다.") : "") + "</li>"
        : '<li data-ok="' + String(x.ok) + '"><div class="ops-step-head"><b>' + (x.kind === "retrieval" ? "지식 검색" : "도구") + " · " + esc(x.name) + "</b><span>" + sec(x.ms) + "</span></div>" +
          (x.input ? "<small>" + esc(JSON.stringify(x.input)).slice(0, 300) + "</small>" : "") + (x.ok ? "" : '<small class="ops-bad">' + esc(x.error || "실패") + "</small>") + "</li>").join("") + "</ol>";
  }

  // ── 버전 ─────────────────────────────────────────────
  // Ordered line diff (longest common subsequence), so moved or repeated lines show up too.
  function lineDiff(a, b) {
    const x = (a ?? "").split("\n"), y = (b ?? "").split("\n");
    const n = x.length, m = y.length, L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = [];
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) { i++; j++; }
      else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) out.push('<li class="add">+ ' + esc(y[j++]) + "</li>");
      else out.push('<li class="del">- ' + esc(x[i++]) + "</li>");
    }
    return out.join("");
  }
  function versions() {
    const all = st.prompts;
    if (!all) return note("불러오는 중입니다…");
    if (!all.length) return '<section class="panel">' + note("아직 기록된 프롬프트 버전이 없습니다. AI가 처음 호출될 때 지시문·출력 형식·도구 구성으로 버전이 자동으로 생깁니다.") + "</section>";
    const tasks = [...new Set(all.map((v) => v.task))];
    const list = all.filter((v) => v.task === st.task);
    // The version used most recently (prompts can go back to an older version), not the newest one created.
    const latest = list.reduce((a, v) => (!a || Date.parse(v.lastSeen) > Date.parse(a.lastSeen) ? v : a), null)?.id;
    let html = '<div class="controls" role="group" aria-label="작업">' + tasks.map((t) => '<button type="button" class="chip" data-task="' + esc(t) + '" aria-pressed="' + (t === st.task) + '">' + esc(taskName[t] || t) + "</button>").join("") + "</div>";
    html += '<div class="ops-split"><section class="panel ops-side"><div class="panel-head"><h2>' + esc(taskName[st.task] || st.task) + " 버전</h2></div><ol class=\"ops-versions\">" + list.map((v, i) =>
      '<li><button type="button" data-open-version="' + esc(v.id) + '" aria-pressed="' + (v.id === st.versionId) + '"><b>' + esc(short(v.id)) + "</b>" +
      (v.id === latest ? '<span class="ops-pill" data-ok="true">최근 사용</span>' : "") +
      "<small>" + esc(clock(v.firstSeen)) + " 부터 · 호출 " + num(v.calls) + (v.errors ? " · 실패 " + num(v.errors) : "") + "</small>" +
      "<small>평균 " + sec(v.avgMs) + " · 입력 " + num(v.avgInputTokens) + " / 출력 " + num(v.avgOutputTokens) + " · " + esc(usd(v.costUsd)) + "</small></button></li>").join("") + "</ol></section>";
    const v = st.version;
    html += '<section class="panel ops-main">';
    if (v === "loading") html += note("불러오는 중입니다…");
    else if (!v) html += note("왼쪽에서 버전을 고르면 지시문 전문과 직전 버전과의 차이를 보여 줍니다.");
    else {
      const tools = Array.isArray(v.tools) ? v.tools : [];
      html += '<div class="panel-head"><h2>' + esc(taskName[v.task] || v.task) + " · " + esc(short(v.id)) + '</h2><span class="meta">' + esc(clock(v.firstSeen)) + " ~ " + esc(clock(v.lastSeen)) + "</span></div>";
      if (st.prev) {
        const same = st.prev.instructions === v.instructions;
        const d = same ? "" : lineDiff(st.prev.instructions, v.instructions);
        const schemaChanged = JSON.stringify(st.prev.schema) !== JSON.stringify(v.schema);
        const toolsChanged = JSON.stringify(st.prev.tools) !== JSON.stringify(v.tools);
        html += "<h3>" + esc(short(st.prev.id)) + " → " + esc(short(v.id)) + " 변경</h3>" + '<p class="meta">지시문 ' + (same ? "같음" : "변경") + " · 출력 형식 " + (schemaChanged ? "변경" : "같음") + " · 도구 " + (toolsChanged ? "변경" : "같음") + "</p>" +
          (d ? '<ul class="ops-diff">' + d + "</ul>" : "");
      } else html += note(st.prevMissing ? "직전 버전이 목록(최근 50개) 밖이라 비교하지 못했습니다." : "이 작업의 첫 버전입니다.");
      html += (tools.length ? "<h3>쓸 수 있는 도구 " + tools.length + "개</h3><p class=\"ops-tools\">" + tools.map((x) => "<code>" + esc(x) + "</code>").join(" ") + "</p>" : "") +
        "<details><summary>지시문 전문 (" + num((v.instructions ?? "").length) + "자)</summary><pre>" + esc(v.instructions ?? "") + "</pre></details>" +
        (v.schema ? "<details><summary>출력 형식</summary><pre>" + esc(pretty(v.schema)) + "</pre></details>" : "");
    }
    html += "</section></div>";
    return html;
  }

  // ── 지식 저장소 ─────────────────────────────────────
  function knowledge() {
    const kb = st.kb;
    if (!kb) return note("불러오는 중입니다…");
    const byKind = new Map(kb.kinds.map((k) => [k.kind, k]));
    const total = kb.kinds.reduce((a, k) => a + k.chunks, 0), embedded = kb.kinds.reduce((a, k) => a + k.embedded, 0);
    const kpi = (label, value, sub) => '<div class="ops-kpi"><span>' + esc(label) + "</span><b>" + esc(value) + "</b><small>" + esc(sub) + "</small></div>";
    let html = '<div class="ops-kpis">' + kpi("문서", num(kb.kinds.reduce((a, k) => a + k.docs, 0)) + "건", "보고서·뉴스·공시·일지·대화") +
      kpi("조각", num(total) + "개", "임베딩 " + num(embedded) + "개") +
      kpi("의미 검색", kb.vector ? "켜짐" : "꺼짐", kb.vector ? "pgvector · text-embedding-3-small" : "pgvector 없음 · 키워드 검색만") +
      kpi("마지막 색인", kb.lastRun ? hm(kb.lastRun.updatedAt) : "아직 없음", kb.lastRun ? "새 글 " + num(kb.lastRun.changed) + " · 임베딩 " + num(kb.lastRun.embedded) + (kb.lastRun.behind ? " · 남은 글 있음" : "") : "30분마다 실행") + "</div>";
    html += '<section class="panel"><div class="panel-head"><h2>색인 상태</h2></div><div class="ops-scroll"><table class="ops-table"><thead><tr><th>자료</th><th>문서</th><th>조각</th><th>임베딩</th><th>가장 최근 글</th></tr></thead><tbody>' +
      kbKinds.map(([k, label]) => { const x = byKind.get(k); return "<tr><td><b>" + esc(label) + "</b></td><td>" + num(x?.docs) + "</td><td>" + num(x?.chunks) + "</td><td>" + num(x?.embedded) + "</td><td>" + (x?.latest ? esc(clock(x.latest)) : '<span class="meta">없음</span>') + "</td></tr>"; }).join("") +
      "</tbody></table></div>" + note("AI는 판단 시각 이전에 앱이 알던 글만 찾습니다. 지난 판단을 재현할 때 미래 정보가 섞이지 않게 하는 규칙입니다.") + "</section>";
    const q = st.query;
    html += '<section class="panel"><div class="panel-head"><h2>검색 시험</h2></div>' +
      note("AX의 지식 검색을 시험합니다. 의미 검색이 활성화된 경우 질문을 임베딩할 때 API 비용이 발생할 수 있습니다.") +
      '<form id="opsKbForm" class="ops-form"><label class="wide">질문<input name="query" maxlength="300" required value="' + esc(q.text) + '" placeholder="예: 반도체 업종 최근 공시"></label>' +
      '<label>기준 시각 (선택)<input name="asOf" type="datetime-local" value="' + esc(q.asOf) + '"></label>' +
      '<fieldset class="ops-kinds"><legend>자료 종류 (비우면 전체)</legend>' + kbKinds.map(([k, l]) => '<label class="ops-check"><input type="checkbox" name="kind" value="' + k + '"' + (q.kinds.includes(k) ? " checked" : "") + "> " + l + "</label>").join("") + "</fieldset>" +
      '<button type="submit" class="primary"' + (st.busy === "kb" ? " disabled" : "") + ">찾기</button></form>";
    if (st.hits) html += st.hits.length ? '<ol class="ops-hits">' + st.hits.map((h, i) => "<li><div class=\"ops-step-head\"><b>K-" + (i + 1) + " · " + esc(h.kindLabel) + " · " + esc(h.title) + "</b><span>" + esc(h.score) + "</span></div><small>" +
      esc(clock(h.knownAt)) + (h.symbol ? " · " + esc(h.symbol) : "") + " · " + esc(h.matchedBy.join("+")) + " 검색</small><p>" + esc(h.text.slice(0, 400)) + (h.text.length > 400 ? "…" : "") + "</p></li>").join("") + "</ol>"
      : note("찾은 조각이 없습니다.");
    return html + "</section>";
  }

  // ── 외부 AI 연결 ─────────────────────────────────────
  function mcp() {
    const endpoint = location.origin + "/mcp";
    let html = '<section class="panel"><div class="panel-head"><h2>연결</h2><span class="meta">tailnet 안에서만 접속됩니다 · 주소 ' + esc(endpoint) + "</span></div>";
    if (st.created) html += '<div class="ops-token" role="status"><b>' + esc(st.created.name) + " 연결 토큰 · 지금 한 번만 보입니다</b><code>" + esc(st.created.token) + "</code>" +
      "<pre>claude mcp add --transport http kis-trading " + esc(endpoint) + ' \\\n  --header "Authorization: Bearer ' + esc(st.created.token) + '"</pre>' +
      '<button type="button" data-mcp-hide>확인했습니다</button></div>';
    const list = st.mcp;
    if (!list) html += note("불러오는 중입니다…");
    else if (!list.length) html += note("아직 만든 연결이 없습니다.");
    else html += '<div class="ops-scroll"><table class="ops-table"><thead><tr><th>이름</th><th>권한</th><th>만든 날</th><th>마지막 사용</th><th>호출</th><th></th></tr></thead><tbody>' + list.map((c) =>
      "<tr><td><b>" + esc(c.name) + "</b></td><td>조회만</td><td>" + esc(clock(c.createdAt)) + "</td><td>" + (c.lastUsedAt ? esc(clock(c.lastUsedAt)) : '<span class="meta">아직 없음</span>') + "</td><td>" + num(c.calls) +
      '</td><td><button type="button" data-mcp-revoke="' + esc(c.id) + '"' + (st.busy ? " disabled" : "") + ">차단</button></td></tr>").join("") + "</tbody></table></div>";
    html += '<form id="opsMcpForm" class="ops-form"><label class="wide">새 연결 이름<input name="name" maxlength="40" required autocomplete="off" placeholder="예: 노트북 Claude Code"></label>' +
      '<button type="submit" class="primary"' + (st.busy ? " disabled" : "") + ">연결 만들기</button></form></section>";
    html += '<section class="panel"><div class="panel-head"><h2>경계</h2></div><ul class="ops-rules">' +
      "<li><b>조회만.</b> 포트폴리오·주문·보고서 등을 조회할 수 있습니다. 오너 대화 전용 도구와 주문·설정 변경은 허용하지 않습니다.</li>" +
      "<li><b>검색 비용.</b> 외부 AI가 지식 검색을 요청하면 질문 임베딩에 API 비용이 발생할 수 있습니다.</li>" +
      "<li><b>연결마다 토큰.</b> 토큰은 만들 때 한 번만 보이고, 서버에는 해시만 남습니다. 잃어버리면 차단하고 새로 만드세요.</li>" +
      "<li><b>속도 제한.</b> 연결마다 분당 120회, 요청 64KB까지 받습니다.</li>" +
      "<li><b>데이터 지도·플레이북.</b> 외부 AI는 자료 kis://schema/entities(개체와 연결)와 kis://entity/{ref}, 프롬프트 6개(주문 경위 추적 등)도 받습니다. 데이터 지도 탭과 같은 내용입니다.</li>" +
      "<li><b>모든 호출 기록.</b> 외부 AI의 도구 호출은 트레이스 탭에 \"외부 AI 연결\"로 남습니다.</li></ul></section>";
    return html;
  }

  // ── 데이터 지도 ─────────────────────────────────────
  // 앱 데이터 이해 계층(src/semantic)의 개체 목록. AX·외부 AI가 읽는 것과 같은 지도다.
  function datamap() {
    const c = st.catalog;
    if (!c) return note("불러오는 중입니다…");
    const label = Object.fromEntries(c.entities.map((e) => [e.kind, e.label]));
    let html = '<section class="panel"><div class="panel-head"><h2>기록 열기</h2><span class="meta">ref 형식: 종류:id · 예 order:O-017, candidate:D-024, stock:KR:005930, strategy:3</span></div>' +
      '<form id="opsRefForm" class="ops-form"><label class="wide">ref<input name="ref" maxlength="100" required autocomplete="off" spellcheck="false" placeholder="order:O-017"></label>' +
      '<button type="submit" class="primary">열기</button></form></section>';
    html += '<section class="panel"><div class="panel-head"><h2>개체와 연결</h2><span class="meta">' + c.entities.length + "종 · 연결을 누르면 그 개체로 이동합니다</span></div>" +
      '<div class="datamap-grid">' + c.entities.map((e) => '<article class="datamap-card" id="dm-' + esc(e.kind) + '" aria-current="' + (st.focus === e.kind) + '">' +
        "<h3>" + esc(e.label) + " <code>" + esc(e.kind) + " · " + esc(e.table) + "</code></h3><p>" + esc(e.about) + "</p>" +
        "<p><b>시각</b> " + esc(e.time.column) + " — " + esc(e.time.meaning) + "</p>" +
        (e.links.length ? '<div class="datamap-links">' + e.links.map((l) => '<button type="button" data-dm-focus="' + esc(l.to) + '" title="' + esc(l.about + " · " + l.via) + '">→ ' + esc(label[l.to] || l.to) + "</button>").join("") + "</div>" : "") +
        "<p><b>읽는 도구</b> " + esc(e.tools.join(", ")) + "</p></article>").join("") + "</div></section>";
    html += '<section class="panel"><div class="panel-head"><h2>합성 조회</h2><span class="meta">여러 표를 한 번에 잇는 도구 · AX, 외부 AI(MCP), 이 화면이 같이 씁니다</span></div><ul class="ops-rules">' +
      c.tools.map((t) => "<li><b>" + esc(t.name) + "</b> " + esc(t.description) + "</li>").join("") + "</ul>" +
      note("기존 조회 도구 " + c.shapedTools.length + "개(" + c.shapedTools.join(", ") + ")의 결과 줄에는 ref와 연결이 붙어, AI가 다음 조회로 바로 이어갑니다.") + "</section>";
    html += '<section class="panel"><div class="panel-head"><h2>플레이북</h2><span class="meta">AX 추천 질문 · MCP 프롬프트로 나갑니다</span></div><div class="ops-scroll"><table class="ops-table"><thead><tr><th>이름</th><th>MCP 프롬프트</th><th>하는 일</th><th>AX 추천 질문</th></tr></thead><tbody>' +
      c.playbooks.map((p) => "<tr><td><b>" + esc(p.title) + "</b></td><td><code>" + esc(p.name) + "</code></td><td>" + esc(p.description) + "</td><td>" + esc(p.chip) + "</td></tr>").join("") + "</tbody></table></div></section>";
    return html;
  }

  // ── 저장소·백업 ─────────────────────────────────────
  function storage() {
    const s = st.storage;
    if (!s) return note("불러오는 중입니다…");
    const disk = s.disk, b = s.lastBackup;
    const kpi = (label, value, sub, level) => '<div class="ops-kpi"' + (level ? ' data-level="' + esc(level) + '"' : "") + "><span>" + esc(label) + "</span><b>" + esc(value) + "</b><small>" + esc(sub) + "</small></div>";
    let html = '<div class="ops-kpis">' +
      kpi("디스크 여유", disk ? disk.freePct + "%" : "확인 대기", disk ? gb(disk.freeBytes) + " / " + gb(disk.totalBytes) + " · 15% 아래면 알림" : "서버 작업이 10분마다 확인합니다", disk?.level) +
      kpi("DB 크기", disk ? gb(disk.dbBytes) : "—", disk ? "확인 " + clock(disk.at) : "") +
      kpi("R2 백업", s.registered ? (b ? b.label : "첫 백업 대기") : "미등록", s.registered ? "매일 06:30 KST · " + s.keepDays + "일 보관" : "ops/Register-Credentials.ps1 -Provider R2") +
      kpi("마지막 백업", b ? hm(b.finishedAt || b.startedAt) : "없음", b ? num(b.rows) + "행 · " + size(b.bytes) + " · 파일 " + num(b.objects) + "개" : "") + "</div>";
    html += '<section class="panel"><div class="panel-head"><h2>최근 작업</h2></div>' + (s.runs.length ? '<div class="ops-scroll"><table class="ops-table"><thead><tr><th>작업</th><th>대상</th><th>시작</th><th>결과</th><th>내용</th></tr></thead><tbody>' +
      s.runs.map((r) => "<tr><td>" + esc({ backup: "DB 백업", prune: "오래된 백업 정리", archive: "본문 보관" }[r.kind] || r.kind) + "</td><td>" + esc(r.label) + "</td><td>" + esc(clock(r.startedAt)) + "</td><td" + (r.ok === false ? ' class="ops-bad"' : "") + ">" +
        (r.ok === true ? "성공" : r.ok === false ? "실패" : "진행 중") + "</td><td>" + esc(r.message || (r.rows ? num(r.rows) + "행" : "")) + "</td></tr>").join("") + "</tbody></table></div>"
      : note("아직 실행된 저장소 작업이 없습니다.")) +
      note("복원은 집 PC에서 ops/README.md의 \"외부 저장소(R2) 백업과 디스크 경보\" 순서를 따릅니다(restore-backup.mjs로 날짜 목록 확인 → --date 날짜 --confirm).") + "</section>";
    return html;
  }

  function draw() {
    if (root.hidden) return;
    let html = '<div class="controls ops-tabs" role="tablist" aria-label="AI 운영">' + tabs.map(([k, l]) => '<button type="button" role="tab" data-ops-tab="' + k + '" aria-selected="' + (k === st.tab) + '">' + l + "</button>").join("") + "</div>" + errBox();
    if (qualityView.has(st.tab)) {
      if (root.querySelector("#qualityPanel")?.dataset.view === st.tab) return;
      root.innerHTML = html + '<div id="qualityPanel" data-view="' + st.tab + '"></div>';
      qualityView.mount(root.querySelector("#qualityPanel"), st.tab);
      return;
    }
    if (st.tab === "versions") html += '<div class="controls"><button type="button" data-ops-tab="compare">업무별 모델 비교</button>' +
      '<p class="meta ops-next">과거 장전 판단을 재생해도 주문은 전송되지 않습니다. 모의계좌에서는 검증을 통과한 AX 조회·포트폴리오 평가서 모델을 직접 적용하고 이전 모델로 복구할 수 있습니다.</p></div>';
    if (typeof ontologyView !== "undefined" && (st.tab === "overview" || st.tab === "datamap")) html += ontologyView.health();
    html += st.tab === "overview" ? overview() : st.tab === "traces" ? traceList() : st.tab === "versions" ? versions() : st.tab === "knowledge" ? knowledge() : st.tab === "mcp" ? mcp() : st.tab === "datamap" ? datamap() : storage();
    root.innerHTML = html;
    root.querySelectorAll(".ops-bar[data-h]").forEach((el) => (el.style.height = Math.max(Number(el.dataset.h), 2) + "%"));
  }
  function show(tab) { st.tab = tab; st.error = ""; draw(); void load(tab); }

  root.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.opsTab) show(t.dataset.opsTab);
    else if (t.dataset.openTrace) { if (st.tab !== "traces") { st.tab = "traces"; void load("traces"); } void openTrace(t.dataset.openTrace); }
    else if (t.dataset.openVersion) {
      const id = t.dataset.openVersion;
      if (st.tab !== "versions") { st.tab = "versions"; st.task = id.split("@")[0]; void load("versions").then(() => openVersion(id)); } else void openVersion(id);
    } else if (t.dataset.task) { st.task = t.dataset.task; st.version = null; st.versionId = ""; draw(); }
    else if (t.dataset.mcpRevoke) void changeMcp({ revoke: t.dataset.mcpRevoke });
    else if (t.hasAttribute("data-mcp-hide")) { st.created = null; draw(); }
    else if (t.dataset.dmFocus) { st.focus = t.dataset.dmFocus; draw(); byId("dm-" + st.focus)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
  });
  root.addEventListener("change", (e) => { if (e.target.id === "opsFailed") { st.failedOnly = e.target.checked; st.traces = null; draw(); void load("traces"); } });
  root.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.id === "opsMcpForm") void changeMcp({ name: f.elements.name.value.trim() });
    if (f.id === "opsRefForm") void lineageView.open(f.elements.ref.value.trim());
    if (f.id === "opsKbForm") {
      const kinds = [...f.querySelectorAll('input[name="kind"]:checked')].map((x) => x.value);
      st.query = { text: f.elements.query.value, asOf: f.elements.asOf.value, kinds };
      // datetime-local is Seoul wall time: send it with the +09:00 offset.
      const asOf = st.query.asOf ? st.query.asOf + ":00+09:00" : null;
      const mine = session;
      st.busy = "kb"; draw();
      try { const r = await request("/api/knowledge", { query: st.query.text, asOf, kinds }); if (mine !== session) return; st.hits = r.hits; st.error = ""; }
      catch (err) { if (mine !== session) return; st.error = err.message; }
      st.busy = ""; draw();
    }
  });
  async function changeMcp(input) {
    const mine = session;
    st.busy = "mcp"; draw();
    try { const r = await request("/api/mcp/clients", input); if (mine !== session) return; if (r.clients) st.mcp = r.clients; if (r.created) st.created = r.created; st.error = ""; }
    catch (e) { if (mine !== session) return; st.error = e.message; }
    st.busy = ""; draw();
  }
  return {
    open() { draw(); void load(st.tab); },
    reset() { visit++; session++; st = fresh(); root.innerHTML = ""; },
  };
})();
