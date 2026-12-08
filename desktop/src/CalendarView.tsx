import { theme } from "./theme";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Session } from "./connection";
import { addDays, dayLabel, groupByDate, kindTone, type Calendar, type MarketFilter } from "./calendar-text";

// 이벤트 캘린더, matching web/calendar.js: closures, changed hours and expiries; for the owner also app schedules and filings.
const toneColor = { alert: theme.up, warn: theme.focus, info: theme.down, plain: theme.muted } as const;
export function CalendarView({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [market, setMarket] = useState<MarketFilter>("all");
  const [start, setStart] = useState<string | null>(null);
  const [data, setData] = useState<Calendar | null>(null);
  const [error, setError] = useState("");
  const expired = useRef(onExpired); expired.current = onExpired;
  const load = useCallback(async () => {
    const q = start ? "?from=" + start + "&to=" + addDays(start, 42) : "";
    try { setData(await request<Calendar>(session.base, "/api/calendar" + q, session.token)); setError(""); }
    catch (e) { if (e instanceof HttpError && e.status === 401) expired.current(); setError(e instanceof Error ? e.message : "조회 실패"); }
  }, [session.base, session.token, start]);
  useEffect(() => { void load(); }, [load]);
  const step = (n: number) => setStart(n === 0 || !data ? null : addDays(data.from, n));
  const days = data ? groupByDate(data.items, market) : [];
  return (
    <Box title="이벤트 캘린더">
      <View style={s.split}>
        <View style={s.row}>{([["all", "전체"], ["KR", "국내"], ["US", "미국"]] as const).map(([key, label]) => (
          <Button key={key} secondary={market !== key} selected={market === key} onPress={() => setMarket(key)}>{label}</Button>))}</View>
        <View style={s.row}><Button secondary onPress={() => step(-28)}>이전 4주</Button><Button secondary onPress={() => step(0)}>오늘</Button><Button secondary onPress={() => step(28)}>다음 4주</Button></View>
      </View>
      {data ? <Text style={s.muted}>{data.from} ~ {data.to} · {data.note}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      {!data ? <Text style={s.muted}>일정을 불러오는 중입니다.</Text> : !days.length ? <Text style={s.muted}>이 기간에는 표시할 일정이 없습니다.</Text> : days.map(([date, items]) => (
        <View key={date} style={[s.day, date === data.today && s.today, date < data.today && s.past]}>
          <Text style={s.title}>{dayLabel(date)}{date === data.today ? " · 오늘" : ""}</Text>
          {items.map((i, n) => (
            <View key={n} style={s.item}>
              <Text style={[s.kind, { color: toneColor[kindTone(i.kind)], borderColor: toneColor[kindTone(i.kind)] }]}>{data.kinds[i.kind] ?? i.kind}</Text>
              <View style={s.body}>
                <Text style={s.text}>{i.title}{i.time ? "  " + i.time : ""}</Text>
                <Text style={s.muted}>{i.detail}</Text>
              </View>
            </View>))}
        </View>))}
    </Box>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 4 },
  split: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 },
  day: { borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 10, gap: 6, marginTop: 8, backgroundColor: theme.panel2 },
  today: { borderColor: theme.mint },
  past: { opacity: 0.6 },
  title: { color: theme.text, fontWeight: "700", fontSize: 14 },
  item: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  kind: { width: 92, textAlign: "center", fontSize: 12, borderWidth: 1, borderRadius: 10, paddingVertical: 2 },
  body: { flex: 1, gap: 2 },
  text: { color: theme.text, fontSize: 13, fontWeight: "600" },
  muted: { color: theme.muted, fontSize: 12 },
  error: { color: theme.up, marginVertical: 6 },
});
