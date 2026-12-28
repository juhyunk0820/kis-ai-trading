// RN Windows reports the outer HWND width in pixels even at scale=1.
// The dashboard root is measured in DIPs and excludes the window borders.
export function islandScale(outer: number, client: number, fallback: number) {
  if (!Number.isFinite(outer) || !Number.isFinite(client) || outer <= 0 || client <= 0) return fallback;
  const ratio = outer / client;
  // Snap to Windows scaling steps so a small border or resize doesn't stretch the plot.
  const scale = Math.round(ratio * 8) / 8;
  return scale >= 1 && scale <= 5 ? scale : fallback;
}

// Breakpoints use available DIPs and font scale. Windows monitor DPI has
// already been handled by the RN root view, so never divide by it again.
export function deskLayout(width:number, height:number, fontScale=1, contentWidth?:number) {
  const textScale=Number.isFinite(fontScale) ? Math.max(1,fontScale) : 1;
  const compact=width/textScale<1180;
  const pane=contentWidth || (width-(compact?94:198));
  const available=Math.max(0,pane-2*(compact?14:22))/textScale;
  return {
    compact,
    short:height/textScale<660,
    stackCards:available<900,
    wrapHeader:available<790,
    showClock:available>=675,
  };
}
