// RN Windows reports the outer HWND width in pixels even at scale=1.
// The dashboard root is measured in DIPs and excludes the window borders.
export function islandScale(outer: number, client: number, fallback: number) {
  if (!Number.isFinite(outer) || !Number.isFinite(client) || outer <= 0 || client <= 0) return fallback;
  const ratio = outer / client;
  // Snap to Windows scaling steps so a small border or resize doesn't stretch the plot.
  const scale = Math.round(ratio * 8) / 8;
  return scale >= 1 && scale <= 5 ? scale : fallback;
}
