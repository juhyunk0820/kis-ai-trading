import { theme } from "./theme";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Session } from "./connection";
import { alertOptions, alertState, alertValue, pct, price, signalChip, staleNote, type AlertKind, type WatchItem, type WatchList } from "./watchlist-text";

// 관심종목·알림, matching web/watchlist.js. Alerts are checked after each close and arrive in the AX panel's 알림 tab; no orders.
const tone = (v: number | null) => (v == null || v === 0 ? theme.text : v > 0 ? theme.up : theme.down);
type Match = { symbol: string; name: string };
export function Watchlist({ session, onExpired, onChart }: { session: Session; onExpired: () => void; onChart: (market:"KR"|"US",symbol:string,name:string) => void }) {
  const [market, setMarket] = useState<"KR" | "US">("KR");
  const [data, setData] = useState<WatchList | null>(null);
  const [term, setTerm] = useState("");
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [form, setForm] = useState<{ symbol: string; kind: AlertKind; value: string } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const expired = useRef(onExpired); expired.current = onExpired;
  const call = useCallback(async <T,>(path: string, body?: unknown) => {
    try { return await request<T>(session.base, path, session.token, body); }
    catch (e) { if (e instanceof HttpError && e.status === 401) expired.current(); throw e; }
  }, [session.base, session.token]);
  const load = useCallback(async () => {
    try { setData(await call<WatchList>("/api/watchlist")); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "조회 실패"); }
  }, [call]);
  useEffect(() => { void load(); }, [load]);
  async function change(body: Record<string, unknown>, done: string) {
    setError(""); setNotice("");
    try { await call("/api/watchlist", body); setNotice(done); } catch (e) { setError(e instanceof Error ? e.message : "저장 실패"); }
    await load();
  }
  async function search() {
    if (!term.trim()) { setMatches(null); return; }
    try { setMatches((await call<{ items: Match[] }>("/api/market/" + market + "?q=" + encodeURIComponent(term.trim()))).items); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "검색 실패"); }
  }
  function submitAlert() {
    if (!form) return;
    const value = alertValue(form.kind, form.value);
    if (typeof value === "string") { setError(value); return; }
    setForm(null);
    void change({ action: "alert", market, symbol: form.symbol, kind: form.kind, value }, "알림을 걸었습니다.");
  }
  const items = (data?.items ?? []).filter((i) => i.market === market);
  const listed = new Set(items.map((i) => i.symbol));
  function card(i: WatchItem) {
    const f = form?.symbol === i.symbol ? form : null;
    return (
      <View key={i.symbol} style={s.card}>
        <View style={s.split}>
          <Text style={s.title}>{i.name} <Text style={s.muted}>{i.symbol}{i.exchange ? " · " + i.exchange : ""}{i.held ? " · 보유 중" : ""}</Text></Text>
          <View style={s.row}><Button secondary onPress={()=>onChart(market,i.symbol,i.name)}>차트</Button>
            <Button secondary onPress={() => void change({ action: "remove", market, symbol: i.symbol }, "관심종목에서 뺐습니다.")}>빼기</Button></View>
        </View>
        {i.note ? <Text style={s.muted}>{i.note}</Text> : null}
        <View style={s.numbers}>
          <View style={s.number}><Text style={s.muted}>종가{i.day ? " " + i.day.slice(5) : ""}</Text><Text style={s.value}>{price(i.market, i.close)}</Text></View>
          <View style={s.number}><Text style={s.muted}>1일</Text><Text style={[s.value, { color: tone(i.change1) }]}>{pct(i.change1)}</Text></View>
          <View style={s.number}><Text style={s.muted}>20일</Text><Text style={[s.value, { color: tone(i.change20) }]}>{pct(i.change20)}</Text></View>
        </View>
        {i.stale ? <Text style={s.warn}>{staleNote}</Text> : null}
        {i.signals.length ? <View style={s.row}>{i.signals.map((x) => <Text key={x.kind + x.day} style={[s.chip, { color: x.side === "buy" ? theme.mint : theme.up }]}>{signalChip(x)}</Text>)}</View>
          : <Text style={s.muted}>최근 일주일 시장 신호 없음</Text>}
        {i.alerts.map((a) => (
          <View key={a.id} style={s.row}><Text style={[s.text, !a.active && { color: theme.muted }]}>{a.text} <Text style={s.muted}>{alertState(a)}</Text></Text>
            <Button secondary onPress={() => void change({ action: "unalert", id: a.id }, "알림을 지웠습니다.")}>지우기</Button></View>))}
        {f ? (
          <View style={s.row}>
            {alertOptions.map(([k, label]) => <Button key={k} secondary={f.kind !== k} selected={f.kind === k} onPress={() => setForm({ ...f, kind: k })}>{label}</Button>)}
            {f.kind === "signal" ? null : <TextInput accessibilityLabel="기준값" value={f.value} onChangeText={(value) => setForm({ ...f, value })} style={s.input} placeholder={f.kind.startsWith("change") ? "예: 5" : "기준 종가"} placeholderTextColor={theme.muted} />}
            <Button onPress={submitAlert}>걸기</Button><Button secondary onPress={() => setForm(null)}>취소</Button>
          </View>
        ) : <View style={s.row}><Button secondary onPress={() => setForm({ symbol: i.symbol, kind: "price_above", value: "" })}>알림 추가</Button></View>}
      </View>
    );
  }
  return (
    <Box title="관심종목">
      <View style={s.split}>
        <View style={s.row}>{([["KR", "국내"], ["US", "미국"]] as const).map(([key, label]) => (
          <Button key={key} secondary={market !== key} selected={market === key} onPress={() => { setMarket(key); setMatches(null); setForm(null); }}>{label}</Button>))}</View>
        <Button secondary onPress={() => void load()}>새로고침</Button>
      </View>
      <View style={s.row}>
        <TextInput accessibilityLabel="종목명 또는 코드" value={term} onChangeText={setTerm} onSubmitEditing={() => void search()} style={[s.input, s.search]} placeholder="종목명 또는 코드" placeholderTextColor={theme.muted} />
        <Button onPress={() => void search()}>검색</Button>
      </View>
      {matches ? <View style={s.row}>{matches.length ? matches.slice(0, 8).map((m) => (
        <Button key={m.symbol} secondary disabled={listed.has(m.symbol)} onPress={() => void change({ action: "add", market, symbol: m.symbol }, "관심종목에 담았습니다.")}>
          {(listed.has(m.symbol) ? "✓ " : "+ ") + m.name + " " + m.symbol}</Button>)) : <Text style={s.muted}>검색 결과가 없습니다.</Text>}</View> : null}
      {data ? <Text style={s.muted}>{data.note} {data.items.length}/{data.limit}종목.</Text> : null}
      {notice ? <Text accessibilityRole="alert" style={s.notice}>{notice}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      {!data ? <Text style={s.muted}>관심종목을 불러오는 중입니다.</Text> : items.length ? <View style={s.cards}>{items.map(card)}</View> :
        <Text style={s.muted}>담긴 종목이 없습니다. 위에서 검색해 담으세요.</Text>}
    </Box>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 4 },
  split: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 8 },
  card: { minWidth: 380, flexGrow: 1, flexBasis: 460, borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 12, gap: 6, backgroundColor: theme.panel2 },
  title: { color: theme.text, fontWeight: "700", fontSize: 15 },
  numbers: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  number: { minWidth: 100, flexGrow: 1, gap: 2 },
  value: { color: theme.text, fontSize: 16, fontWeight: "700" },
  chip: { fontSize: 12, borderWidth: 1, borderColor: theme.border, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  input: { color: theme.text, borderWidth: 1, borderColor: theme.border, borderRadius: 5, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: theme.nav, minWidth: 110 },
  search: { minWidth: 260 },
  text: { color: theme.text, fontSize: 13 },
  muted: { color: theme.muted, fontSize: 12 },
  warn: { color: theme.focus, fontSize: 12 },
  notice: { color: theme.mint, marginVertical: 6 },
  error: { color: theme.up, marginVertical: 6 },
});
