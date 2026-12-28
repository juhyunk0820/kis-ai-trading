import { theme } from "./theme";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import {useDeskViewport} from "./DeskViewport";
import {webViewIsland} from "./viewport";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { LegacyStockChart } from "./StockChartLegacy";
import type { Session } from "./connection";
import { chartFrameUrl, frameIntervals, parseFrameMessage, type FrameStatus } from "./chart-frame-text";

/**
 * Price chart in WebView2: the same Lightweight Charts module as the web dashboard (web/price-chart.js via
 * /chart-frame.html), so dragging, wheel zoom and older-history loading are continuous. If WebView2 cannot open,
 * the previous image chart is shown instead.
 */
export function StockChart({ session, path, market, isOpen, onExpired }: { session: Session; path: string; market: string; isOpen?: boolean; onExpired: () => void }) {
  const ref = useRef<WebView>(null);
  const frame = chartFrameUrl(session.base);
  const ready = useRef("");
  const {scale} = useDeskViewport();
  const [width, setWidth] = useState(0);
  const [interval, setIntervalId] = useState("1d");
  const [status, setStatus] = useState<FrameStatus | null>(null);
  const [failed, setFailed] = useState("");
  const config = useRef({ session, path, market, interval, isOpen });
  config.current = { session, path, market, interval, isOpen };
  const answered = useRef(false);
  const expiry = useRef(onExpired);
  expiry.current = onExpired;
  const send = useCallback((message: object) => ref.current?.postMessage(JSON.stringify(message)), []);
  const init = useCallback(() => {
    const c = config.current;
    if (ready.current !== chartFrameUrl(c.session.base)) return;
    // The frame may miss messages sent before it listens, so init carries the current open/active state too.
    send({ type: "init", token: c.session.token, path: c.path, market: c.market, interval: c.interval,
      open: c.isOpen !== false, active: AppState.currentState === "active" });
  }, [send]);
  // A new symbol or session re-initialises the frame without reloading it.
  useEffect(() => { setStatus(null); init(); }, [path, session.token, market, init]);
  useEffect(() => { send({ type: "open", value: isOpen !== false }); }, [isOpen, send]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => send({ type: "active", value: state === "active" }));
    return () => sub.remove();
  }, [send]);
  // react-native-webview on Windows reports a failed page load as a finished one, so the frame must answer in time.
  useEffect(() => {
    // Windows can receive the initial Source before the XAML island exists.
    const retry = setTimeout(() => {
      const view = ref.current;
      if (ready.current !== frame && view && "loadUrl" in view && typeof view.loadUrl === "function") view.loadUrl(frame);
    }, 1500);
    const deadline = setTimeout(() => { if (!answered.current) setFailed("차트 화면이 15초 안에 응답하지 않았습니다."); }, 15000);
    return () => { clearTimeout(retry); clearTimeout(deadline); };
  }, [frame]);
  function onMessage(e: WebViewMessageEvent) {
    if (e.nativeEvent.url !== frame) return;
    const m = parseFrameMessage(e.nativeEvent.data);
    if (!m) return;
    if (m.type === "status") answered.current = true;
    if (m.type === "ready") { ready.current = frame; init(); }
    else if (m.type === "expired") expiry.current();
    else if (m.type === "status") setStatus(m.status);
  }
  function choose(id: string) {
    setIntervalId(id);
    send({ type: "interval", id });
  }
  if (failed) {
    return <View style={s.section}>
      <LegacyStockChart session={session} path={path} market={market} isOpen={isOpen} onExpired={onExpired} />
      <Text style={s.small}>새 차트(WebView2)를 열지 못해 이전 차트를 표시합니다 · {failed}</Text>
    </View>;
  }
  const note = [status?.loading ? "차트 조회 중" : "", status?.older ? "이전 봉 불러오는 중" : "", status?.error, status?.source, status?.notice,
    status?.hasCloses ? "시가·고가·저가가 없는 구간은 종가선으로 표시합니다." : ""].filter(Boolean).join(" · ");
  return <View style={s.section}>
    <View style={s.toolbar}>
      <Text accessibilityRole="header" style={s.heading}>가격 차트</Text>
      <View style={s.wrap} accessibilityLabel="봉 간격">{frameIntervals.map(([id, label]) =>
        <Pressable key={id} accessibilityRole="button" accessibilityLabel={label + "봉"} accessibilityState={{ selected: interval === id }}
          onPress={() => choose(id)} style={[s.interval, id === interval && s.active]}>
          <Text style={[s.intervalText, id === interval && s.activeText]}>{label}</Text>
        </Pressable>)}</View>
      <Text style={s.hint}>끌어서 이동 · 휠로 확대/축소 · 방향키로 봉 보기</Text>
    </View>
    <View style={s.frame} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {!status && <Text style={s.small}>차트를 여는 중입니다…</Text>}
      <WebView key={frame} ref={ref} source={{ uri: width ? frame : "" }} onMessage={onMessage}
        onLoadStart={() => { ready.current = ""; }}
        onError={(e) => setFailed(e.nativeEvent.description || "WebView2 오류")}
        onHttpError={(e) => { if (e.nativeEvent.statusCode >= 400) setFailed("차트 화면 상태 코드 " + e.nativeEvent.statusCode); }}
        containerStyle={[s.island, webViewIsland(width - 2,418,scale),{opacity:status ? 1 : 0}]} style={s.web} />
    </View>
    <Text accessibilityLiveRegion="polite" style={s.small}>{note ? note + " · " : ""}
      <Text accessibilityRole="link" style={s.link} onPress={() => void Linking.openURL("https://www.tradingview.com/")}>Charting by TradingView Lightweight Charts™</Text>
    </Text>
  </View>;
}
const s = StyleSheet.create({
  section: { gap: 8, minWidth: 0 },
  toolbar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12, marginTop: 10, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: theme.border },
  heading: { fontSize: 16, color: theme.text, fontWeight: "700" },
  wrap: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 3 },
  interval: { minHeight: 30, minWidth: 40, alignItems: "center", justifyContent: "center", paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: "transparent" },
  active: { backgroundColor: "#25403f", borderColor: "#385b54" },
  intervalText: { fontSize: 13, color: theme.muted },
  activeText: { color: theme.mint, fontWeight: "700" },
  hint: { marginLeft: "auto", fontSize: 12, color: theme.muted },
  frame: { height: 420, borderRadius: 10, borderWidth: 1, borderColor: theme.border, overflow: "hidden", backgroundColor: theme.panel },
  // The panel border is excluded from the WebView's logical content size.
  island: { position: "absolute", left: 0, top: 0 },
  web: { flex: 1, backgroundColor: theme.panel },
  small: { fontSize: 12, color: theme.muted },
  link: { fontSize: 12, color: theme.muted, textDecorationLine: "underline" },
});
