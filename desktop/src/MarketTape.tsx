import { theme } from "./theme";
import React, { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { tapeCopies, tapeOffset } from "./ui-motion";
import { Box } from "./controls";
import type { MarketTape, TapeItem } from "./connection";

// 시장 시세 띠 and 시장 시세 cards, matching web/tape.js. Up is red and down is blue, as in Korean markets.
const fmt = (n: number | null | undefined) => (n != null && Number.isFinite(n) ? n.toLocaleString("ko-KR", { maximumFractionDigits: 3 }) : "—");
const pct = (n: number | null | undefined) => (n == null ? "—" : (n > 0 ? "▲ +" : n < 0 ? "▼ " : "") + n.toFixed(2) + "%");
const tone = (n: number | null | undefined) => (n == null || n === 0 ? theme.muted : n > 0 ? theme.up : theme.down);
const price = (i: TapeItem) => fmt(i.price) + (i.currency === "KRW" ? "원" : i.currency === "USD" ? " USD" : "");
const clock = (t?: string | null) => (t && Number.isFinite(Date.parse(t)) ? new Date(t).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false }) + " KST" : "수신 전");
const status = (i: TapeItem) => i.statusLabel || (i.live ? "구독" : "최근 수신");
function details(i: TapeItem) {
  if (!i.receivedAt) return i.asOf ? ["기준 " + clock(i.asOf)] : [];
  return [
    (i.quality?.split(" · ")[0] || "KIS") + " · " + (i.sourceDay || "기준일 미제공"),
    i.sourceTime ? "원본 " + clock(i.sourceTime) : "원본 시각 미제공",
    "수신 " + clock(i.receivedAt),
  ];
}
const badge = (i: TapeItem) => <Text style={[s.status, i.live ? s.live : null]}>{i.live ? "● " : ""}{status(i)}</Text>;

function Run({ items }: { items: TapeItem[] }) {
  return <View style={s.run}>{items.map((i) => (
    <View key={i.market + i.symbol} style={s.item}>
      <Text style={s.name}>{i.name}{i.held ? <Text style={s.held}> 보유</Text> : null}</Text>
      <Text style={s.price}>{price(i)}</Text>
      <Text style={[s.change, { color: tone(i.changePct) }]}>{pct(i.changePct)}</Text>
      {badge(i)}
    </View>
  ))}</View>;
}

// The strip is a ring: the run repeats until it covers the strip plus one run, and the offset wraps by exactly one
// run width, so the first item always follows the last one. A price refresh or a change of symbols keeps the
// current offset instead of restarting, and the pointer over the strip holds it still.
const speed = 40; // px per second, whatever the number of symbols.
export function TapeStrip({ tape }: { tape?: MarketTape }) {
  const items = (tape?.items ?? []).filter((i) => i.price != null);
  const [run, setRun] = useState(0);
  const [strip, setStrip] = useState(0);
  const [still, setStill] = useState(false);
  const shift = useRef(new Animated.Value(0)).current;
  const motion = useRef({ offset: 0, run: 0, held: false });
  motion.current.run = run;
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (active) setStill(v); }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (still) return;
    let frame = 0, last = 0;
    const step = (t: number) => {
      frame = requestAnimationFrame(step);
      const m = motion.current, dt = last ? Math.min(t - last, 100) / 1000 : 0;
      last = t;
      if (m.run <= 0) return;
      m.offset = tapeOffset(m.offset + (m.held ? 0 : speed * dt), m.run);
      shift.setValue(-m.offset);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [still, shift]);
  if (!items.length) return <View style={s.tape}><Text style={s.empty}>시장 시세 수신 대기</Text></View>;
  if (still) return <ScrollView horizontal style={s.tape} accessibilityLabel="시장 시세 띠"><Run items={items} /></ScrollView>;
  const copies = tapeCopies(strip, run);
  const hold = (held: boolean) => () => { motion.current.held = held; };
  return (
    <Pressable style={s.tape} accessibilityLabel="시장 시세 띠" focusable={false} onHoverIn={hold(true)} onHoverOut={hold(false)}
      onLayout={(e) => setStrip(e.nativeEvent.layout.width)}>
      <Animated.View style={[s.track, { transform: [{ translateX: shift }] }]}>
        <View onLayout={(e) => setRun(e.nativeEvent.layout.width)}><Run items={items} /></View>
        {Array.from({ length: copies - 1 }, (_, n) => (
          <View key={n} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden><Run items={items} /></View>
        ))}
      </Animated.View>
      <EdgeFade side="left" />
      <EdgeFade side="right" />
    </Pressable>
  );
}

export function IndexStrip({tape}:{tape?:MarketTape}) {
  const indices=(tape?.items??[]).filter(i=>i.kind==="index");
  if (!indices.length) return <Text style={s.empty}>주요 지수 수신 대기</Text>;
  return <View style={s.indices}>
    {indices.map(i=><View key={i.market+i.symbol} style={s.index}>
      <View style={s.pair}><Text style={s.name}>{i.name}</Text>{badge(i)}</View>
      <View style={s.pair}><Text style={s.big}>{price(i)}</Text>
        <Text style={[s.change,{color:tone(i.changePct)}]}>{pct(i.changePct)}</Text></View>
    </View>)}
  </View>;
}

export function MarketQuotes({ tape }: { tape?: MarketTape }) {
  const items = tape?.items ?? [];
  const closes = (label: string, market: "KR" | "US") => {
    const g = tape?.closes?.[market];
    return (
      <View style={s.closeGroup} key={market}>
        <Text style={s.closeHead}>{label}{g?.day ? " · " + g.day : ""}</Text>
        {g?.rows.length ? <View style={s.cards}>{g.rows.map((r) => (
          <View key={r.symbol} style={s.close}>
            <Text style={s.name}>{r.name}</Text>
            <Text style={s.price}>{fmt(r.close)}{r.kind === "stock" ? (market === "KR" ? "원" : " USD") : ""} <Text style={[s.change, { color: tone(r.changePct) }]}>{pct(r.changePct)}</Text></Text>
          </View>
        ))}</View> : <Text style={s.empty}>확정 종가 수집 대기</Text>}
      </View>
    );
  };
  return (
    <Box title="시장 시세">
      {tape?.feedStatus ? <Text style={s.feed}>{tape.feedStatus}</Text> : null}
      <Text style={s.empty}>{tape?.source ?? "KIS"} · 기준일은 거래소 현지 날짜입니다. ●는 원본과 수신 시각이 모두 최근 5분 이내인 장중 구독입니다. 조회 시세는 지연될 수 있습니다.</Text>
      <View style={s.cards}>{items.map((i) => (
        <View key={i.market + i.symbol} style={[s.card, i.changePct ? { borderTopColor: tone(i.changePct) } : null]}>
          <Text style={s.name}>{i.name}{i.kind === "stock" ? " · " + i.symbol : ""}</Text>
          <Text style={s.big}>{i.price == null ? "—" : price(i)}</Text>
          <Text style={[s.change, { color: tone(i.changePct) }]}>{pct(i.changePct)}</Text>
          <View style={s.timing}>
            {badge(i)}
            {details(i).map(line => <Text key={line} style={s.time}>{line}</Text>)}
          </View>
        </View>
      ))}</View>
      <Text style={s.closeTitle}>확인한 종가 · 거래소 현지 날짜의 정규장 종가</Text>
      {closes("국내", "KR")}
      {closes("미국", "US")}
    </Box>
  );
}

// React Native Windows has no CSS mask, so each edge gets stepped strips in the top bar's colour:
// items sliding past the edge fade out instead of showing cut-off digits (as the web's mask-image does).
const fadeSteps = [0.92, 0.75, 0.55, 0.36, 0.18, 0.06];
function EdgeFade({ side }: { side: "left" | "right" }) {
  return <View pointerEvents="none" style={[s.fade, side === "left" ? { left: 0 } : { right: 0, flexDirection: "row-reverse" }]}>
    {fadeSteps.map((o) => <View key={o} style={[s.fadeStep, { opacity: o }]} />)}
  </View>;
}
const s = StyleSheet.create({
  indices:{flexDirection:"row",flexWrap:"wrap",borderRadius:12,backgroundColor:theme.panel,borderWidth:1,borderColor:theme.border,paddingVertical:12},
  index:{flex:1,minWidth:154,paddingHorizontal:13,borderRightWidth:1,borderColor:theme.border,gap:5},
  pair:{flexDirection:"row",alignItems:"baseline",flexWrap:"wrap",gap:6},
  // Lives in the top bar between the account mode and the clock, so every page shows it.
  tape: { overflow: "hidden", flex: 1, minWidth: 0, marginHorizontal: 18, alignSelf: "stretch", justifyContent: "center" },
  track: { flexDirection: "row" },
  fade: { position: "absolute", top: 0, bottom: 0, flexDirection: "row" },
  fadeStep: { width: 9, backgroundColor: theme.nav },
  run: { flexDirection: "row" },
  item: { flexDirection: "row", alignItems: "baseline", gap: 8, paddingVertical: 2, paddingHorizontal: 16, borderRightWidth: 1, borderColor: theme.border },
  name: { color: theme.muted, fontSize: 12 },
  held: { color: theme.mint, fontSize: 11 },
  price: { color: theme.text, fontWeight: "700", fontSize: 14 },
  change: { fontSize: 12 },
  status: { color: theme.muted, fontSize: 11, fontWeight: "600" },
  live: { color: theme.mint },
  feed: { color: theme.text, backgroundColor: theme.nav, fontSize: 12, padding: 8, borderRadius: 6 },
  timing: { marginTop: 4, paddingTop: 6, borderTopWidth: 1, borderColor: theme.border, gap: 3 },
  time: { fontSize: 11, color: theme.muted },
  empty: { color: theme.muted, fontSize: 12, padding: 4 },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  card: { flexBasis: 204, flexGrow: 1, maxWidth: 270, padding: 10, gap: 3, borderWidth: 1, borderTopWidth: 2, borderColor: theme.border, borderRadius: 7, backgroundColor: theme.nav },
  big: { color: theme.text, fontSize: 17, fontWeight: "700" },
  closeTitle: { color: theme.muted, fontSize: 12, marginTop: 12 },
  closeGroup: { gap: 6, marginTop: 8 },
  closeHead: { color: theme.text, fontSize: 13, fontWeight: "700" },
  close: { minWidth: 150, padding: 8, borderWidth: 1, borderColor: theme.border, borderRadius: 6, gap: 2 },
});
