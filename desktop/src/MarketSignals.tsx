import { theme } from "./theme";
import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "./controls";
import { money, num, signed } from "./signals-text";
import { checkText, groupByKind, hitText, periods, pointText, recordText, type Scorecard, type SignalDay } from "./market-signals-text";

// 시장 신호 · 신호 성적표, matching web/signals.js. Signals here never place orders.
const tone = (v: number | null | undefined) => (v == null || v === 0 ? theme.text : v > 0 ? theme.up : theme.down);
export function MarketSignals({ tab, call, onChart }: { tab: "market" | "score"; call: <T>(path: string) => Promise<T>; onChart: (market:"KR"|"US",symbol:string,name:string) => void }) {
  const [market, setMarket] = useState<"KR" | "US">("KR");
  const [kind, setKind] = useState("");
  const [period, setPeriod] = useState("1y");
  const [day, setDay] = useState<SignalDay | null>(null);
  const [score, setScore] = useState<Scorecard | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      const m = "?market=" + market;
      const [d, sc] = await Promise.all([
        tab === "market" ? call<SignalDay>("/api/market-signals" + m + (kind ? "&kind=" + kind : "")) : Promise.resolve(null),
        call<Scorecard>("/api/market-signals/scorecard" + m + "&period=" + (tab === "market" ? "1y" : period)),
      ]);
      setDay(d); setScore(sc);
    } catch (e) { setError(e instanceof Error ? e.message : "조회 실패"); }
  }, [call, tab, market, kind, period]);
  useEffect(() => { setDay(null); setScore(null); void load(); }, [load]);
  const byKind = Object.fromEntries((score?.kinds ?? []).map((k) => [k.kind, k]));

  const markets = (
    <View style={s.row}>{([["KR", "국내"], ["US", "미국"]] as const).map(([key, label]) => (
      <Button key={key} secondary={market !== key} selected={market === key} onPress={() => { setMarket(key); setKind(""); }}>{label}</Button>))}
      <Button secondary onPress={() => void load()}>새로고침</Button></View>
  );
  if (error) return <>{markets}<Text accessibilityRole="alert" style={s.error}>{error}</Text></>;

  if (tab === "score") return (
    <>
      <View style={s.split}>{markets}<View style={s.row}>{periods.map(([key, label]) => (
        <Button key={key} secondary={period !== key} selected={period === key} onPress={() => setPeriod(key)}>{label}</Button>))}</View></View>
      {!score ? <Text style={s.muted}>신호 성적표를 불러오는 중입니다.</Text> : <>
        <Text style={s.muted}>{score.from} ~ {score.to} · {score.note}</Text>
        <View style={[s.tr, s.th]}>{["신호", "발생", "1일 뒤", "5일 뒤", "20일 뒤", "5일 적중", "지수 대비(5일)", "판정"].map((h, i) => (
          <Text key={h} style={[s.muted, cols[i]]}>{h}</Text>))}</View>
        {score.kinds.map((k) => (
          <View key={k.kind} style={s.tr}>
            <Text style={[s.text, cols[0]]}><Text style={[s.badge, k.side === "buy" ? s.buy : s.sell]}> {k.side === "buy" ? "매수" : "매도"} </Text> {k.label}</Text>
            <Text style={[s.text, cols[1]]}>{num(k.count, 0)}<Text style={s.muted}> · {num(k.symbols, 0)}종목</Text></Text>
            {k.avg.map((v, i) => <Text key={i} style={[s.text, cols[2 + i], { color: tone(v) }]}>{signed(v)}</Text>)}
            <Text style={[s.text, cols[5]]}>{hitText(k.hit5)}</Text>
            <Text style={[s.text, cols[6], { color: tone(k.excess5) }]}>{pointText(k.excess5)}</Text>
            <Text style={[s.text, cols[7]]}>{k.verdict}</Text>
          </View>))}
        <Text style={s.muted}>과거 일봉을 채우는 중에는 표본이 적습니다. 성적이 좋은 신호는 다음 단계에서 청산 규칙과 묶어 추천 전략으로 검증합니다.</Text>
      </>}
    </>
  );

  return (
    <>
      {markets}
      {!day ? <Text style={s.muted}>시장 신호를 불러오는 중입니다.</Text> : <>
        <Text style={s.muted}>{day.note} · {day.timing}</Text>
        {day.day ? <View style={s.row}>
          <Button secondary={!!kind} selected={!kind} onPress={() => setKind("")}>{"전체 " + num(Object.values(day.counts).reduce((a, b) => a + b, 0), 0)}</Button>
          {(score?.kinds ?? []).filter((k) => day.counts[k.kind]).map((k) => (
            <Button key={k.kind} secondary={kind !== k.kind} selected={kind === k.kind} onPress={() => setKind(k.kind)}>{k.label + " " + num(day.counts[k.kind], 0)}</Button>))}
        </View> : null}
        {!day.items.length ? <Text style={s.muted}>{day.day ? "이 날짜에 해당하는 신호가 없습니다." : day.note}</Text> : null}
        {groupByKind(day.items).map(([key, list]) => {
          const k = byKind[key], shown = kind ? list : list.slice(0, 8);
          return (
            <View key={key} style={s.group}>
              <View style={s.split}>
                <Text style={s.title}><Text style={[s.badge, k?.side === "sell" ? s.sell : s.buy]}> {k?.side === "sell" ? "매도" : "매수"} </Text> {k?.label ?? key} <Text style={s.muted}>{num(day.counts[key] ?? list.length, 0)}종목</Text></Text>
                <Text style={s.muted}>지난 1년 {recordText(k)}</Text>
              </View>
              <Text style={s.muted}>{k?.about ?? ""}</Text>
              {shown.map((x) => (
                <View key={x.symbol} style={s.tr}>
                  <Text style={[s.text, s.name]}>{x.name} <Text style={s.muted}>{x.symbol}</Text>{x.held ? <Text style={s.held}> 보유</Text> : null}</Text>
                  <Text style={[s.text, s.close]}>{money(x.close, day.market)}</Text>
                  <View style={s.checks}>{x.checks.map((c, i) => <Text key={i} style={s.check}>{checkText(c)}</Text>)}</View>
                  <Button secondary onPress={()=>onChart(day.market,x.symbol,x.name)}>차트</Button>
                </View>))}
              {!kind && list.length > shown.length ? <View style={s.row}><Button secondary onPress={() => setKind(key)}>{(k?.label ?? key) + " " + num(day.counts[key], 0) + "종목 모두 보기"}</Button></View> : null}
            </View>
          );
        })}
      </>}
    </>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 6 },
  split: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 },
  group: { borderTopWidth: 1, borderColor: theme.border, paddingTop: 12, marginTop: 8, gap: 6 },
  title: { color: theme.text, fontWeight: "700", fontSize: 15 },
  badge: { fontSize: 12, fontWeight: "700", borderRadius: 4, overflow: "hidden" },
  buy: { color: theme.up, backgroundColor: "rgba(242,97,109,0.2)" },
  sell: { color: theme.down, backgroundColor: "rgba(92,155,255,0.2)" },
  tr: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderColor: theme.border },
  th: { paddingVertical: 4 },
  name: { width: 220 },
  close: { width: 110 },
  checks: { flex: 1, gap: 2 },
  check: { color: theme.text, fontSize: 12 },
  held: { color: theme.mint, fontSize: 11 },
  text: { color: theme.text, fontSize: 13, lineHeight: 20 },
  muted: { color: theme.muted, fontSize: 12 },
  error: { color: theme.up, marginVertical: 6 },
});
const cols: object[] = [{ width: 190 }, { width: 90 }, { width: 70 }, { width: 70 }, { width: 70 }, { width: 70 }, { width: 100 }, { flex: 1 }];
