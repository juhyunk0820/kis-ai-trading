// Use the monitor's DPI even when the outer window size is stale after resize.
// Keep the estimate only for a host without the native module.
export function islandScale(outer:number, client:number, fallback:number, dpi?:number) {
  if (typeof dpi==="number" && Number.isFinite(dpi) && dpi>=96 && dpi<=480) return dpi/96;
  if (!Number.isFinite(outer) || !Number.isFinite(client) || outer <= 0 || client <= 0) return fallback;
  const ratio = outer / client;
  // Snap to Windows scaling steps so a small border or resize doesn't stretch the plot.
  const scale = Math.round(ratio * 8) / 8;
  return scale >= 1 && scale <= 5 ? scale : fallback;
}

// RNW's XAML island draws its logical surface in physical pixels. Keep the
// document's CSS viewport in DIPs so charts, text and ResizeObserver heights
// use one coordinate system. Scale the entire surface once at the top left.
export function webViewIsland(width:number,height:number,scale:number) {
  return {
    width:Math.max(1,width),
    height:Math.max(1,height),
    transformOrigin:"left top",
    transform:[{scale}],
  };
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
