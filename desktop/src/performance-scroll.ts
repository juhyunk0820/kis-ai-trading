// The WebView2 island is as tall as its document. Its wheel events do not
// bubble into the surrounding Windows ScrollView. Keep one page scrollbar
// and pass only bounded, vertical gestures (no account/session data).
export type ScrollStep = number | "PageUp" | "PageDown" | "Home" | "End";

export function performanceScrollTarget(y:number, bounds:{viewport:number;content:number}, step:ScrollStep) {
  if (bounds.viewport <= 0 || bounds.content <= 0) return y;
  const bottom = Math.max(0,bounds.content-bounds.viewport);
  const page = bounds.viewport * 0.9;
  if (step==="Home") return 0;
  if (step==="End") return bottom;
  const delta = typeof step==="number" ? step : step==="PageUp" ? -page : page;
  return Math.max(0,Math.min(bottom,Math.min(y,bottom)+delta));
}

// Inject on each presentation, including servers predating frame reuse.
// The only interpolation is a locally generated integer, never server input.
export function performanceScrollScript(viewId:number) {
  if (!Number.isSafeInteger(viewId) || viewId < 1) throw Error("Invalid performance view");
  return `(() => {
    const bridge = window.chrome?.webview;
    if (!bridge || location.pathname !== "/performance-frame.html") return;
    const key = Symbol.for("desk.performance.scroll");
    window[key]?.abort();
    const controller = window[key] = new AbortController();
    const send = (event, step) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
          event.target.closest?.("input,select,textarea,[contenteditable]")) return;
      const doc = document.scrollingElement;
      // A capped or zoomed document may still have internal travel.
      if (doc && doc.scrollHeight > doc.clientHeight + 2) {
        const up = step === "Home" || step === "PageUp" || step < 0;
        if (up ? doc.scrollTop > 1 : doc.scrollTop + doc.clientHeight < doc.scrollHeight - 1) return;
      }
      event.preventDefault();
      bridge.postMessage(JSON.stringify({type:"scroll",viewId:${viewId},step}));
    };
    window.addEventListener("wheel", e => {
      if (!e.deltaY || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const y = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      send(e, e.deltaMode === 2 ? (y < 0 ? "PageUp" : "PageDown") : Math.max(-1200, Math.min(1200, y)));
    }, {passive:false, signal:controller.signal});
    window.addEventListener("keydown", e => {
      if (["PageUp","PageDown","Home","End"].includes(e.key)) send(e, e.key);
    }, {signal:controller.signal});
  })();`;
}
