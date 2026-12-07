import { theme } from "./theme";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, Text, TextInput, View } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Session } from "./connection";

// 공시 보드, matching web/disclosures.js: stored DART filings by day, kind and scope.
type Item = { receiptNo: string; symbol: string; corpName: string; reportName: string; filer: string; day: string; kind: string;
  risk: { label: string; severity: string } | null; held: boolean; watched: boolean; url: string | null };
type Board = { day: string | null; days: { day: string; n: number }[]; counts: Record<string, number>; total?: number; items: Item[]; note: string };
const scopes = [["all", "전체"], ["mine", "내 종목"], ["risk", "위험 공시"]] as const;
export const disclosureKinds: Record<string, string> = { risk: "위험 공시", earnings: "실적", major: "주요사항", ownership: "지분·소유", periodic: "정기보고서", fair: "공정·자율공시", other: "기타" };

export function DisclosuresView({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [scope, setScope] = useState<string>("all");
  const [kind, setKind] = useState("");
  const [day, setDay] = useState("");
  const [query, setQuery] = useState("");
  const [q, setQ] = useState("");
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState("");
  const expired = useRef(onExpired); expired.current = onExpired;
  useEffect(() => { const t = setTimeout(() => setQ(query.trim()), 300); return () => clearTimeout(t); }, [query]);
  const load = useCallback(async () => {
    const params = "scope=" + scope + (day ? "&day=" + day : "") + (kind ? "&kind=" + kind : "") + (q ? "&q=" + encodeURIComponent(q) : "");
    try { const b = await request<Board>(session.base, "/api/disclosures?" + params, session.token); setBoard(b); setError(""); if (b.day && b.day !== day) setDay(b.day); }
    catch (e) { if (e instanceof HttpError && e.status === 401) expired.current(); setError(e instanceof Error ? e.message : "조회 실패"); }
  }, [session.base, session.token, scope, day, kind, q]);
  useEffect(() => { void load(); }, [load]);
  const index = board?.days.findIndex((d) => d.day === day) ?? -1;
  const step = (by: number) => { const next = board?.days[index + by]; if (next) setDay(next.day); };

  return (
    <Box title="공시 보드">
      <View style={s.row}>
        {scopes.map(([key, label]) => <Button key={key} secondary={scope !== key} selected={scope === key} onPress={() => { setScope(key); setKind(""); }}>{label}</Button>)}
        <View style={s.spacer} />
        <Button secondary disabled={!board || index < 0 || index >= board.days.length - 1} onPress={() => step(1)}>◀ 이전 날</Button>
        <Text style={s.day}>{day ? day + " · " + (board?.days[index]?.n ?? 0) + "건" : "—"}</Text>
        <Button secondary disabled={index <= 0} onPress={() => step(-1)}>다음 날 ▶</Button>
        <TextInput accessibilityLabel="공시 검색" value={query} onChangeText={setQuery} placeholder="회사명·종목코드·보고서명" placeholderTextColor={theme.muted} style={s.input} />
      </View>
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      {!board ? <Text style={s.muted}>불러오는 중입니다.</Text> : <>
        <Text style={s.muted}>{board.note}</Text>
        {board.day ? <View style={s.row}>
          <Button secondary={!!kind} selected={!kind} onPress={() => setKind("")}>{"전체 " + (board.total ?? 0)}</Button>
          {Object.entries(disclosureKinds).map(([key, label]) => <Button key={key} secondary={kind !== key} selected={kind === key} disabled={!board.counts[key]} onPress={() => setKind(key)}>{label + " " + (board.counts[key] ?? 0)}</Button>)}
        </View> : null}
        {board.items.length ? board.items.map((x) => (
          <View key={x.receiptNo} style={[s.line, x.risk && s.risky]}>
            <Text style={[s.kind, { color: x.kind === "risk" ? theme.up : x.kind === "earnings" ? theme.mint : theme.muted }]}>{disclosureKinds[x.kind] ?? x.kind}</Text>
            <Text style={s.corp}><Text style={s.bold}>{x.corpName}</Text> <Text style={s.muted}>{x.symbol}</Text>{x.held ? <Text style={s.mine}> 보유</Text> : x.watched ? <Text style={s.mine}> 시그널 대상</Text> : null}</Text>
            <Text style={s.title} accessibilityRole={x.url ? "link" : undefined} onPress={x.url ? () => { void Linking.openURL(x.url!).catch(() => {}); } : undefined}>
              {x.reportName}{x.risk ? <Text style={{ color: x.risk.severity === "block" ? theme.up : theme.focus }}>  {x.risk.label}</Text> : null}</Text>
            <Text style={s.muted}>{x.day} · {x.filer}</Text>
          </View>)) : <Text style={s.muted}>{scope === "mine" ? "보유 종목이나 시그널 대상 종목의 공시가 이 날짜에 없습니다." : "해당하는 공시가 없습니다."}</Text>}
      </>}
    </Box>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 6 },
  spacer: { flex: 1 },
  day: { color: theme.text, fontSize: 13, minWidth: 120, textAlign: "center" },
  input: { color: theme.text, borderWidth: 1, borderColor: theme.border, borderRadius: 5, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: theme.nav, width: 220 },
  muted: { color: theme.muted, fontSize: 12 },
  bold: { color: theme.text, fontWeight: "700" },
  mine: { color: theme.mint, fontSize: 11 },
  error: { color: theme.up, marginVertical: 4 },
  line: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, paddingHorizontal: 4, borderBottomWidth: 1, borderColor: theme.border },
  risky: { backgroundColor: "rgba(242,97,109,0.06)" },
  kind: { width: 86, fontSize: 12 },
  corp: { width: 200, color: theme.text, fontSize: 13 },
  title: { flex: 1, color: theme.text, fontSize: 13 },
});
