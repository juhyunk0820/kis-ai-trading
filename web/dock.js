"use strict";
// 오른쪽 아래 AX 패널: 어느 화면에서든 총괄 AI와 대화하고(AX 페이지와 같은 대화), 앱의 알림(이벤트 기록)을 본다.
const axDock = (() => {
  let started = false, owner = false, open = false, tab = "chat", events = [], error = "", loading = false, pollTimer;
  let roles = null, rolesError = "", rolesBusy = "";
  let seen = Number(localStorage.getItem("axAlertsSeen") || 0), current = "home";
  const severityName = { info: "알림", notice: "확인", warning: "주의", critical: "긴급" };
  const counted = (e) => e.severity !== "info" && Number(e.id) > seen;
  const subjectButton = (e) => {
    const [kind, id] = String(e.subject || "").split(/:(.*)/s);
    if (!id) return "";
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
      '<ol class="dock-roles">' + roles.roles.map((r) => {
        const last = r.last;
        const lastText = last ? clock(last.at) + " · " + (last.ok ? "성공" : "실패") + " · " + (last.ms / 1000).toFixed(1) + "초" + (last.ok ? "" : " · " + (last.error || "")) : "아직 호출 없음";
        const editable = r.id !== "other";
        return '<li class="dock-role" data-ok="' + (last ? String(last.ok) : "none") + '"><div class="dock-role-head"><b>' + esc(r.label) + "</b>" +
          (r.state ? "<span>" + esc(r.state) + "</span>" : "") + "</div><p>" + esc(r.does) + "</p>" +
          "<small>언제 · " + esc(r.when) + "</small><small>모델 · " + esc(r.model || (roles.simulated ? "합성 계좌 · AI 호출 없음" : "키 등록 대기")) + (r.modelOverride ? "" : " (기본)") + "</small>" +
          "<small>마지막 · " + esc(lastText) + "</small>" +
          "<small>오늘 · 호출 " + num(r.today.calls) + "회" + (r.today.errors ? " · 실패 " + num(r.today.errors) + "회" : "") +
          " · 토큰 " + num(r.today.inputTokens + r.today.outputTokens) + "</small>" +
          (editable ? '<form class="dock-role-model" data-role="' + esc(r.id) + '"><label><input name="model" aria-label="' + esc(r.label) + ' 모델" maxlength="64" autocomplete="off" spellcheck="false" placeholder="' +
            esc(roles.defaultModel || "기본 모델") + '" value="' + esc(r.modelOverride || "") + '"></label><button type="submit"' + (rolesBusy ? " disabled" : "") + '>모델 저장</button>' +
            (r.modelOverride ? '<button type="button" data-role-default="' + esc(r.id) + '"' + (rolesBusy ? " disabled" : "") + ">기본으로</button>" : "") + "</form>" : "") +
          "</li>";
      }).join("") + "</ol>";
  }
  async function loadRoles() {
    if (!owner || !session) return;
    try { roles = await request("/api/ai-roles"); rolesError = ""; } catch (e) { rolesError = e.message; }
    if (open && tab === "roles") drawRoles();
  }
  async function saveRole(role, model) {
    rolesBusy = role; drawRoles();
    try { roles = await request("/api/ai-roles", { role, model }); rolesError = ""; } catch (e) { rolesError = e.message; }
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
      const f = e.target.closest("form[data-role]");
      const model = f?.elements.model.value.trim();
      if (f) void saveRole(f.dataset.role, model || null);
    };
    byId("axDockRoles").onclick = (e) => {
      const b = e.target.closest("button[data-role-default]");
      if (b) void saveRole(b.dataset.roleDefault, null);
    };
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
    if (to === "ax" && open) { open = false; show(); }
    byId("axFab").hidden = to === "ax";
    if (open) show();
  }
  function reset() {
    clearInterval(pollTimer);
    started = false; owner = false; open = false; tab = "chat"; events = []; error = ""; current = "home";
    roles = null; rolesError = ""; rolesBusy = "";
    byId("axDockChat").replaceChildren();
    byId("axDock").hidden = true;
    byId("axFab").hidden = true;
    byId("axFabBadge").hidden = true;
  }
  return { start, page, reset, toggle };
})();
