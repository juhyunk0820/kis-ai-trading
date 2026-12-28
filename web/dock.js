"use strict";
// 오른쪽 아래 AX 패널: 어느 화면에서든 총괄 AI와 대화하고(AX 페이지와 같은 대화), 앱의 알림(이벤트 기록)을 본다.
const axDock = (() => {
  let started = false, owner = false, open = false, tab = "chat", events = [], error = "", loading = false, pollTimer;
  let roles = null, rolesError = "", rolesBusy = "", traces = [], storage = null, mcpClients = [], mcpCreated = null;
  const traceDetail = new Map(), traceOpen = new Set();
  let seen = Number(localStorage.getItem("axAlertsSeen") || 0), current = "home";
  const severityName = { info: "알림", notice: "확인", warning: "주의", critical: "긴급" };
  const counted = (e) => e.severity !== "info" && Number(e.id) > seen;
  // "왜?": 알림의 대상(주문·후보·의도·시그널·전략·종목)을 경위 서랍으로 연다(web/lineage.js).
  const whyKinds = ["order", "candidate", "intent", "signal", "strategy", "stock"];
  const subjectButton = (e) => {
    const [kind, id] = String(e.subject || "").split(/:(.*)/s);
    if (!id) return "";
    return (whyKinds.includes(kind) ? lineageView.refButton(e.subject, "왜?") : "") + subjectLink(kind, id);
  };
  const subjectLink = (kind, id) => {
    if (kind === "order") return detailButton("order", id, "주문 열기");
    if (kind === "candidate") return detailButton("candidate", id, "후보 열기");
    if (kind === "report") return '<button type="button" data-dock-report="' + esc(id) + '">보고서 열기</button>';
    if (kind === "signal") return go("signals", "시그널 보기");
    if (kind === "strategy") return go("library", "전략 보관함");
    if (kind === "settings" || kind === "mandate") return go("account", "운영·계좌");
    return "";
  };
  function badge() {
    const n = events.filter(counted).length, b = byId("axFabBadge");
    b.hidden = !n;
    b.textContent = n > 9 ? "9+" : String(n);
    byId("axFab").setAttribute("aria-label", "AX 열기" + (n ? " · 확인할 알림 " + n + "건" : ""));
    byId("axFab").classList.toggle("has-alerts", !!n);
  }
  function markSeen() {
    const top = Number(events[0]?.id || 0);
    if (top > seen) { seen = top; localStorage.setItem("axAlertsSeen", String(seen)); }
    badge();
  }
  function drawAlerts() {
    const box = byId("axDockAlerts");
    if (!owner) { box.innerHTML = note("알림은 오너 로그인에서 볼 수 있습니다."); return; }
    box.innerHTML = (error ? '<p class="dock-error" role="status">' + esc(error) + "</p>" : "") +
      (events.length ? '<ol class="dock-events">' + events.map((e) =>
        '<li class="dock-event" data-severity="' + esc(e.severity) + '"><div class="dock-event-head"><span class="dock-sev">' +
        esc(severityName[e.severity] || e.severity) + "</span><small>" + esc(clock(e.at)) + (e.market ? " · " + esc(e.market) : "") +
        "</small></div><p>" + esc(e.title) + "</p>" + (e.body ? "<small>" + esc(e.body) + "</small>" : "") +
        '<div class="dock-event-links">' + subjectButton(e) + "</div></li>").join("") + "</ol>"
        : loading ? note("알림을 불러오는 중입니다…") : note("아직 기록된 알림이 없습니다. 주문 접수·체결, 한도 초과 제안, 정지, 시그널, 보고서 발행이 여기에 쌓입니다."));
  }
  // 담당 AI 탭: 역할별 모델, 지금 상태, 마지막 호출, 오늘 호출 수. 오너는 역할마다 모델을 바꿀 수 있다.
  const num = (n) => Number(n || 0).toLocaleString("ko-KR");
  function drawRoles() {
    const box = byId("axDockRoles");
    if (!owner) { box.innerHTML = note("담당 AI는 오너 로그인에서 볼 수 있습니다."); return; }
    if (!roles) { box.innerHTML = rolesError ? '<p class="dock-error" role="status">' + esc(rolesError) + "</p>" : note("담당 AI를 불러오는 중입니다…"); return; }
    box.innerHTML = (rolesError ? '<p class="dock-error" role="status">' + esc(rolesError) + "</p>" : "") +
      (roles.ready ? "" : note("OpenAI 키를 등록하면 담당 AI가 일을 시작합니다.")) +
      '<p class="dock-ops-link"><button type="button" data-page="aiops">AI 운영 화면 열기</button> 호출 기록·버전·지식 저장소·외부 연결·백업을 자세히 봅니다.</p>' +
      '<ol class="dock-roles">' + roles.roles.map((r) => {
        const last = r.last;
        const lastText = last ? clock(last.at) + " · " + (last.ok ? "성공" : "실패") + " · " + (last.ms / 1000).toFixed(1) + "초" + (last.ok ? "" : " · " + (last.error || "")) : "아직 호출 없음";
        const editable = r.id !== "other" && !r.fixed;
        return '<li class="dock-role" data-ok="' + (last ? String(last.ok) : "none") + '"><div class="dock-role-head"><b>' + esc(r.label) + "</b>" +
          (r.state ? "<span>" + esc(r.state) + "</span>" : "") + "</div><p>" + esc(r.does) + "</p>" +
          "<small>언제 · " + esc(r.when) + "</small><small>모델 · " + esc(r.model || (roles.simulated ? "합성 계좌 · AI 호출 없음" : "키 등록 대기")) + (r.modelOverride || r.fixed ? "" : " (기본)") + "</small>" +
          "<small>마지막 · " + esc(lastText) + "</small>" +
          "<small>오늘 · 호출 " + num(r.today.calls) + "회" + (r.today.errors ? " · 실패 " + num(r.today.errors) + "회" : "") +
          " · 토큰 " + num(r.today.inputTokens + r.today.outputTokens) + "</small>" +
          (r.assignedTask ? '<p class="status-note">' + (r.assignedTask === "ax_read" ? "AX 조회" : "포트폴리오 평가서") +
            "에 별도 모델을 사용 중입니다. 이 역할의 모델을 저장하거나 기본으로 되돌리면 해당 업무의 모델 지정이 해제됩니다.</p>" : "") +
          (editable ? '<form class="dock-role-model" data-role="' + esc(r.id) + '"><label><input name="model" aria-label="' + esc(r.label) + ' 모델" maxlength="64" autocomplete="off" spellcheck="false" placeholder="' +
            esc(roles.defaultModel || "기본 모델") + '" value="' + esc(r.modelOverride || "") + '"></label><button type="submit"' + (rolesBusy ? " disabled" : "") + '>모델 저장</button>' +
            (r.modelOverride ? '<button type="button" data-role-default="' + esc(r.id) + '"' + (rolesBusy ? " disabled" : "") + ">기본으로</button>" : "") + "</form>" : "") +
          "</li>";
      }).join("") + "</ol>" + drawStorage() + drawTraces() + drawMcp();
  }
  // 외부 AI 연결(앱 전용 MCP 서버): 조회 도구만. 토큰은 만들 때 한 번만 보인다.
  function drawMcp() {
    const endpoint = location.origin + "/mcp";
    return '<h3 class="dock-sub">외부 AI 연결 (MCP)</h3>' +
      note("외부 AI는 계좌 자료를 조회할 수 있습니다. 오너 대화 전용 도구와 주문·설정 변경은 허용하지 않습니다. 지식 검색 시 질문 임베딩에 API 비용이 발생할 수 있습니다. 주소 · " + endpoint) +
      (mcpCreated ? '<div class="dock-mcp-token" role="status"><b>' + esc(mcpCreated.name) + " 연결 토큰 (지금만 보입니다)</b><code>" + esc(mcpCreated.token) + "</code>" +
        "<small>예: claude mcp add --transport http kis " + esc(endpoint) + ' --header "Authorization: Bearer ' + esc(mcpCreated.token) + '"</small>' +
        '<button type="button" data-mcp-hide>확인했습니다</button></div>' : "") +
      (mcpClients.length ? '<ol class="dock-mcp">' + mcpClients.map((c) => "<li><span><b>" + esc(c.name) + "</b><small>" +
        (c.lastUsedAt ? "마지막 " + esc(clock(c.lastUsedAt)) + " · 호출 " + num(c.calls) + "회" : "아직 사용 안 함") + '</small></span><button type="button" data-mcp-revoke="' +
        esc(c.id) + '"' + (rolesBusy ? " disabled" : "") + ">끊기</button></li>").join("") + "</ol>" : "") +
      '<form class="dock-role-model" data-mcp-new><label><input name="name" aria-label="새 연결 이름" maxlength="40" autocomplete="off" placeholder="예: 노트북 Claude Code"></label>' +
      '<button type="submit"' + (rolesBusy ? " disabled" : "") + ">연결 만들기</button></form>";
  }
  async function changeMcp(input) {
    rolesBusy = "mcp"; drawRoles();
    try {
      const r = await request("/api/mcp/clients", input);
      if (r.clients) mcpClients = r.clients; if (r.created) mcpCreated = r.created; rolesError = "";
    } catch (e) { rolesError = e.message; }
    rolesBusy = ""; drawRoles();
  }
  // AI 기록(트레이스): 한 건 = AX 대화 한 차례, 장전 판단 한 번, 보고서 한 편. 펼치면 모델 호출과 도구 단계를 본다.
  const traceName = { "ax.chat": "AX 대화", "preopen.plan": "장전 판단", report: "보고서", weekly_review: "주간 리뷰", strategy_rules: "전략 변환", backtest_commentary: "백테스트 해설", mcp: "외부 AI 연결" };
  const usd = (n) => n == null ? "단가 미등록" : "$" + (n < 0.01 ? n.toFixed(4) : n.toFixed(2));
  function drawTraces() {
    if (!traces.length) return '<h3 class="dock-sub">최근 AI 기록</h3>' + note("아직 기록된 AI 호출이 없습니다.");
    return '<h3 class="dock-sub">최근 AI 기록</h3><ol class="dock-traces">' + traces.map((t) => {
      const d = traceDetail.get(t.id);
      return '<li class="dock-trace" data-ok="' + String(t.ok !== false && !t.errors) + '"><details data-trace="' + esc(t.id) + '"' + (traceOpen.has(t.id) ? " open" : "") + "><summary><b>" +
        esc(traceName[t.name] || t.name) + "</b><small>" + esc(clock(t.startedAt)) + " · " + (t.ok === false || t.errors ? "실패" : "성공") + " · " + (t.ms / 1000).toFixed(1) + "초 · 호출 " +
        num(t.calls) + (t.steps ? " · 도구 " + num(t.steps) : "") + " · 토큰 " + num(t.inputTokens + t.outputTokens) + " · " + esc(usd(t.costUsd)) + "</small></summary>" +
        (d === "loading" ? note("불러오는 중…") : d ? '<ul class="dock-trace-steps">' + d.calls.map((c) =>
          "<li>" + esc(c.task) + (c.promptVersion ? " v" + esc(c.promptVersion.split("@")[1].slice(0, 6)) : "") + " · " + esc(c.model) + " · " + (c.ms / 1000).toFixed(1) + "초 · 입력 " + num(c.inputTokens) + (c.cachedTokens ? "(캐시 " + num(c.cachedTokens) + ")" : "") +
          " · 출력 " + num(c.outputTokens) + (c.ok ? "" : " · " + esc(c.error || "실패")) + "</li>").join("") +
          d.spans.map((x) => "<li>도구 · " + esc(x.name) + " · " + (x.ms / 1000).toFixed(1) + "초" + (x.ok ? "" : " · " + esc(x.error || "실패")) + "</li>").join("") + "</ul>" : "") +
        "</details></li>";
    }).join("") + "</ol>";
  }
  function drawStorage() {
    if (!storage) return "";
    const gb = (n) => (Number(n || 0) / 1073741824).toFixed(1) + "GB";
    const b = storage.lastBackup, disk = storage.disk;
    return '<p class="dock-storage" data-level="' + esc(disk?.level || "ok") + '">' +
      (disk ? "디스크 여유 " + esc(disk.freePct) + "% (" + gb(disk.freeBytes) + ") · DB " + gb(disk.dbBytes) : "디스크 확인 대기") + " · " +
      (storage.registered ? (b ? "R2 백업 " + esc(b.label) : "R2 백업 대기") : "R2 미등록 · 백업 없음") + "</p>";
  }
  async function openTrace(id) {
    traceOpen.add(id);
    if (traceDetail.has(id)) return;
    traceDetail.set(id, "loading"); drawRoles();
    try { traceDetail.set(id, await request("/api/ai/traces/" + encodeURIComponent(id))); } catch (e) { traceDetail.delete(id); rolesError = e.message; }
    drawRoles();
  }
  async function loadRoles() {
    if (!owner || !session) return;
    try {
      let mcp;
      [roles, traces, storage, mcp] = await Promise.all([request("/api/ai-roles"), request("/api/ai/traces?limit=10"), request("/api/storage"), request("/api/mcp/clients")]);
      mcpClients = mcp.clients;
      rolesError = ""; traceDetail.clear(); traceOpen.clear();
    } catch (e) { rolesError = e.message; }
    if (open && tab === "roles") drawRoles();
  }
  async function saveRole(role, model) {
    rolesBusy = role; drawRoles();
    try { roles = await request("/api/ai-roles", { role, model, revision: roles?.roles?.find(r=>r.id===role)?.revision }); rolesError = ""; } catch (e) { rolesError = e.message; }
    rolesBusy = ""; drawRoles();
  }
  async function poll() {
    if (!owner || !session || document.hidden) return;
    loading = !events.length;
    try {
      events = (await request("/api/events?limit=50")).events;
      error = "";
    } catch (e) { error = e.message; }
    loading = false;
    if (open && tab === "alerts") { markSeen(); drawAlerts(); } else badge();
  }
  function show() {
    const dock = byId("axDock");
    dock.hidden = !open;
    byId("axFab").setAttribute("aria-expanded", String(open));
    byId("axDockChat").hidden = tab !== "chat";
    byId("axDockAlerts").hidden = tab !== "alerts";
    byId("axDockRoles").hidden = tab !== "roles";
    byId("axDockRolesTab").setAttribute("aria-pressed", String(tab === "roles"));
    byId("axDockChatTab").setAttribute("aria-pressed", String(tab === "chat"));
    byId("axDockAlertsTab").setAttribute("aria-pressed", String(tab === "alerts"));
    const where = screenContext();
    byId("axDockContext").textContent = "지금 화면 · " + (where.title || "") + (where.symbol ? " · " + (where.name || where.symbol) : "");
    if (open && tab === "chat") chatView.dock(byId("axDockChat"), snapshot);
    if (open && tab === "alerts") { markSeen(); drawAlerts(); }
    if (open && tab === "roles") drawRoles();
  }
  function toggle(to = !open) {
    if (to && current === "ax") return;
    open = to;
    if (!open) chatView.undock();
    show();
    if (open) (tab === "chat" ? byId("threadQuestion") : byId("axDockAlerts"))?.focus({ preventScroll: true });
    else byId("axFab").focus({ preventScroll: true });
  }
  function start(s) {
    if (started) return;
    started = true;
    owner = s.canManageStrategy === true;
    byId("axFab").hidden = current === "ax";
    byId("axFab").onclick = () => toggle();
    byId("axDockClose").onclick = () => toggle(false);
    byId("axDockFull").onclick = () => { toggle(false); navigate("ax"); };
    byId("axDockChatTab").onclick = () => { tab = "chat"; show(); };
    byId("axDockAlertsTab").onclick = () => { chatView.undock(); tab = "alerts"; show(); void poll(); };
    byId("axDockRolesTab").onclick = () => { chatView.undock(); tab = "roles"; show(); void loadRoles(); };
    byId("axDockRoles").onsubmit = (e) => {
      e.preventDefault();
      const n = e.target.closest("form[data-mcp-new]");
      if (n) { const name = n.elements.name.value.trim(); if (name) void changeMcp({ name }); return; }
      const f = e.target.closest("form[data-role]");
      const model = f?.elements.model.value.trim();
      if (f) void saveRole(f.dataset.role, model || null);
    };
    byId("axDockRoles").onclick = (e) => {
      const b = e.target.closest("button[data-role-default]");
      if (b) void saveRole(b.dataset.roleDefault, null);
      const r = e.target.closest("button[data-mcp-revoke]");
      if (r) void changeMcp({ revoke: r.dataset.mcpRevoke });
      if (e.target.closest("button[data-mcp-hide]")) { mcpCreated = null; drawRoles(); }
    };
    byId("axDockRoles").addEventListener("toggle", (e) => {
      const d = e.target.closest?.("details[data-trace]");
      if (d?.open) void openTrace(d.dataset.trace);
      else if (d) traceOpen.delete(d.dataset.trace);
    }, true);
    byId("axDockAlerts").onclick = (e) => {
      const b = e.target.closest("button");
      if (b?.dataset.dockReport) void archiveView.detail("reports", b.dataset.dockReport);
    };
    byId("axDock").onkeydown = (e) => { if (e.key === "Escape") toggle(false); };
    void poll();
    pollTimer = setInterval(() => void poll(), 20000);
  }
  /** Called on every page change: the AX page is the full view, so the button and panel step aside there. */
  function page(to) {
    current = to;
    if (!started) return;
    if ((to === "ax" || to === "aiops") && open) { open = false; show(); }
    byId("axFab").hidden = to === "ax";
    if (open) show();
  }
  function reset() {
    clearInterval(pollTimer);
    started = false; owner = false; open = false; tab = "chat"; events = []; error = ""; current = "home";
    roles = null; rolesError = ""; rolesBusy = ""; traces = []; storage = null; traceDetail.clear(); traceOpen.clear(); mcpClients = []; mcpCreated = null;
    byId("axDockChat").replaceChildren();
    byId("axDock").hidden = true;
    byId("axFab").hidden = true;
    byId("axFabBadge").hidden = true;
  }
  return { start, page, reset, toggle };
})();
