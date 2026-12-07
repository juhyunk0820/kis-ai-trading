"use strict";
// Hosts web/price-chart.js inside the Windows app's WebView2. The app posts JSON messages:
//   {type:"init", token, path, market, interval}  {type:"interval", id}  {type:"active", value}  {type:"open", value}  {type:"refresh"}
// and receives {type:"ready"}, {type:"status", ...state} and {type:"expired"}.
(() => {
  const host = document.getElementById("chart"), notice = document.getElementById("frameNotice");
  const bridge = window.chrome?.webview;
  let view = null, config = null, open = true;
  function send(message) {
    const text = JSON.stringify(message);
    if (bridge) bridge.postMessage(text);
    else if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(text);
    else if (window.parent !== window) window.parent.postMessage(text, location.origin);
  }
  async function load(interval, before) {
    const url = config.path + "/chart?interval=" + interval + (before ? "&before=" + encodeURIComponent(before) : "");
    const res = await fetch(url, { headers: { Authorization: "Bearer " + config.token }, cache: "no-store" });
    if (res.status === 401) { send({ type: "expired" }); throw new Error("오너 세션이 만료되었습니다."); }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "차트 데이터를 조회할 수 없습니다. 상태 코드 " + res.status);
    return body;
  }
  function start(next) {
    open = next.open !== false;
    if (config && config.token === next.token && config.path === next.path) { view?.active(next.active !== false); return; }
    config = next;
    view?.dispose();
    notice.textContent = "";
    try {
      view = priceChart.create(host, {
        market: next.market, interval: next.interval, load, isOpen: () => open,
        onStatus: (st) => {
          notice.textContent = [st.loading ? "차트 조회 중" : "", st.error].filter(Boolean).join(" · ");
          send({ type: "status", ...st });
        },
      });
      if (next.active === false) view.active(false);
    } catch (e) {
      notice.textContent = e instanceof Error ? e.message : "차트를 열 수 없습니다.";
      send({ type: "status", error: notice.textContent });
    }
  }
  function handle(raw) {
    let m;
    try { m = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return; }
    if (!m || typeof m.type !== "string") return;
    if (m.type === "init" && typeof m.token === "string" && /^\/api\/market\/(KR|US)\/[^/?#]+$/.test(m.path)) start(m);
    else if (m.type === "interval") void view?.select(m.id);
    else if (m.type === "active") view?.active(!!m.value);
    else if (m.type === "open") open = m.value !== false;
    else if (m.type === "refresh") void view?.refresh();
  }
  if (bridge) bridge.addEventListener("message", (e) => handle(e.data));
  else window.addEventListener("message", (e) => { if (e.origin === location.origin) handle(e.data); });
  send({ type: "ready" });
})();
