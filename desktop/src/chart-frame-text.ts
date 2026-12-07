// Import-free helpers for the WebView chart frame, so node --test can load them.
export type FrameStatus = { interval?: string; loading?: boolean; older?: boolean; error?: string; source?: string; notice?: string; count?: number; hasCloses?: boolean };
export type FrameMessage = { type: "ready" } | { type: "expired" } | { type: "status"; status: FrameStatus };

export const frameIntervals: [string, string][] = [["1m", "1분"], ["5m", "5분"], ["15m", "15분"], ["1h", "1시간"], ["1d", "일"], ["1w", "주"], ["1mo", "월"], ["1y", "년"]];

/** The frame page is served by the trading server next to the API it reads. */
export function chartFrameUrl(base: string) {
  return base.replace(/\/+$/, "") + "/chart-frame.html";
}

/** Messages from the frame are text; anything unexpected is ignored. */
export function parseFrameMessage(data: unknown): FrameMessage | null {
  if (typeof data !== "string" || data.length > 20000) return null;
  let m: unknown;
  try { m = JSON.parse(data); } catch { return null; }
  if (!m || typeof m !== "object") return null;
  const type = (m as { type?: unknown }).type;
  if (type === "ready" || type === "expired") return { type };
  if (type !== "status") return null;
  const v = m as Record<string, unknown>;
  const text = (k: string) => (typeof v[k] === "string" ? (v[k] as string).slice(0, 400) : undefined);
  return { type: "status", status: { interval: text("interval"), loading: v.loading === true, older: v.older === true, error: text("error"),
    source: text("source"), notice: text("notice"), count: typeof v.count === "number" ? v.count : undefined, hasCloses: v.hasCloses === true } };
}
