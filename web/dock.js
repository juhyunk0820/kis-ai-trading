"use strict";
// 오른쪽 아래 AX 패널: 어느 화면에서든 총괄 AI와 대화하고(AX 페이지와 같은 대화), 앱의 알림(이벤트 기록)을 본다.
const axDock = (() => {
  let started = false, owner = false, open = false, tab = "chat", events = [], error = "", loading = false, pollTimer;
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
    byId("axDockChatTab").setAttribute("aria-pressed", String(tab === "chat"));
    byId("axDockAlertsTab").setAttribute("aria-pressed", String(tab === "alerts"));
    const where = screenContext();
    byId("axDockContext").textContent = "지금 화면 · " + (where.title || "") + (where.symbol ? " · " + (where.name || where.symbol) : "");
    if (open && tab === "chat") chatView.dock(byId("axDockChat"), snapshot);
    if (open && tab === "alerts") { markSeen(); drawAlerts(); }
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
    byId("axDockChat").replaceChildren();
    byId("axDock").hidden = true;
    byId("axFab").hidden = true;
    byId("axFabBadge").hidden = true;
  }
  return { start, page, reset, toggle };
})();
