import { theme } from "./theme";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Session } from "./connection";
import { nextStep, numbers, pct, runLine, shortName, waitingLine, type Recommended, type RecommendedList } from "./recommend-text";

// 추천 전략, matching web/recommend.js. Recommendations never trade by themselves; "전략 만들기에서 열기" hands one to StrategyLab.
const tone = (v: number | null | undefined) => (v == null || v === 0 ? theme.text : v > 0 ? theme.up : theme.down);
const day = (t: string | null) => (t ? new Date(t).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" }) : "—");
export function RecommendedView({ session, onExpired, onOpenStrategy }: { session: Session; onExpired: () => void; onOpenStrategy: (id: string) => void }) {
  const [market, setMarket] = useState<"KR" | "US">("KR");
  const [data, setData] = useState<RecommendedList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const expired = useRef(onExpired); expired.current = onExpired;
  const call = useCallback(async <T,>(path: string, body?: unknown) => {
    try { return await request<T>(session.base, path, session.token, body); }
    catch (e) { if (e instanceof HttpError && e.status === 401) expired.current(); throw e; }
  }, [session.base, session.token]);
  const load = useCallback(async () => {
    setError("");
    try { setData(await call<RecommendedList>("/api/recommended?market=" + market)); } catch (e) { setError(e instanceof Error ? e.message : "조회 실패"); }
  }, [call, market]);
  useEffect(() => { setData(null); setNotice(""); void load(); }, [load]);
  async function runNow() {
    setBusy(true); setError(""); setNotice("");
    try { setData(await call<RecommendedList>("/api/recommended/run", { market })); setNotice("검증을 마쳤습니다."); }
    catch (e) { setError(e instanceof Error ? e.message : "검증 실패"); } finally { setBusy(false); }
  }
  function card(r: Recommended) {
    const x = r.result, lag = r.since && r.since.trades >= 1 ? r.since.returnPct - r.since.holdPct : null;
    return (
      <View key={r.key} style={s.card}>
        <View style={s.split}>
          <Text style={s.title}>{shortName(r.name)}</Text>
          <Text style={s.muted}>{r.basketLabel} · {r.status === "demoted" ? "강등 " + day(r.demotedAt) : "추천 " + day(r.promotedAt)}</Text>
        </View>
        <Text style={s.muted}>진입 {r.entry}{r.filter ? " + " + r.filter : ""} · 청산 {r.exit}</Text>
        {r.status === "demoted" ? <Text style={s.warn}>{r.demoteReason}</Text> : null}
        <View style={s.numbers}>{numbers(r).map(([label, value, sub]) => (
          <View key={label} style={s.number}><Text style={s.muted}>{label}</Text>
            <Text style={[s.value, { color: tone(value) }]}>{value == null ? "집계 전" : pct(value)}</Text><Text style={s.muted}>{sub}</Text></View>))}</View>
        {x ? <>
          <Text style={s.muted}>{x.from} ~ {x.to} · 검증 시작 {x.split} · {x.symbols}종목에 같은 금액씩 · 거래 {x.trades}회 · 검증 승률 {x.validate.winRatePct == null ? "—" : x.validate.winRatePct + "%"}</Text>
          {x.checks.map((c) => <Text key={c.label} style={[s.check, { color: c.pass ? theme.mint : theme.up }]}>{(c.pass ? "✓ " : "✕ ") + c.label} <Text style={s.muted}>{c.detail}</Text></Text>)}
        </> : null}
        {lag != null && lag < 0 && r.status === "active" ? <Text style={s.warn}>추천 뒤 단순 보유보다 {Math.abs(lag).toFixed(2)}%p 뒤처져 있습니다. 5%p를 넘으면 자동으로 내립니다.</Text> : null}
        <Text style={s.text}>{nextStep(r)}</Text>
        <View style={s.row}><Button secondary onPress={() => onOpenStrategy(r.strategyId)}>전략 만들기에서 열기</Button></View>
      </View>
    );
  }
  return (
    <Box title="추천 전략">
      <View style={s.split}>
        <View style={s.row}>{([["KR", "국내"], ["US", "미국"]] as const).map(([key, label]) => (
          <Button key={key} secondary={market !== key} selected={market === key} onPress={() => setMarket(key)}>{label}</Button>))}</View>
        <View style={s.row}><Button disabled={busy} onPress={() => void runNow()}>{busy ? "검증 중…" : "지금 검증"}</Button><Button secondary onPress={() => void load()}>새로고침</Button></View>
      </View>
      {data ? <><Text style={s.muted}>{data.note}</Text><Text style={s.muted}>{runLine(data)}</Text>
        {waitingLine(data) ? <Text style={s.warn}>{waitingLine(data)}</Text> : null}</> : null}
      {notice ? <Text accessibilityRole="alert" style={s.notice}>{notice}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      {!data ? <Text style={s.muted}>추천 전략을 불러오는 중입니다.</Text> : data.active.length ? <View style={s.cards}>{data.active.map(card)}</View> :
        <Text style={s.muted}>지금 추천할 만한 전략이 없습니다. 검증 기준을 통과한 조합이 생기면 이곳에 나타납니다.</Text>}
      {data?.demoted.length ? <><Text style={s.sub}>최근 강등</Text><View style={s.cards}>{data.demoted.map(card)}</View></> : null}
    </Box>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 6 },
  split: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 8 },
  card: { minWidth: 380, flexGrow: 1, flexBasis: 460, borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 12, gap: 6, backgroundColor: theme.panel2 },
  title: { color: theme.text, fontWeight: "700", fontSize: 15 },
  numbers: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  number: { minWidth: 100, flexGrow: 1, gap: 2 },
  value: { fontSize: 16, fontWeight: "700" },
  check: { fontSize: 12 },
  text: { color: theme.text, fontSize: 13, lineHeight: 20 },
  muted: { color: theme.muted, fontSize: 12 },
  warn: { color: theme.focus, fontSize: 12 },
  sub: { color: theme.text, fontWeight: "700", fontSize: 14, marginTop: 14 },
  notice: { color: theme.mint, marginVertical: 6 },
  error: { color: theme.up, marginVertical: 6 },
});
