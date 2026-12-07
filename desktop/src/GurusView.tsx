import { theme } from "./theme";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Session } from "./connection";
import { changeText, filterRows, filters, groups, usd, type Filter, type GuruCard, type Holding, type CommonPick } from "./gurus-text";

// 구루 포트폴리오, matching web/gurus.js: SEC 13F holdings with quarter-on-quarter changes and common picks.
type List = { items: GuruCard[]; picks: CommonPick[]; note: string };
type Detail = {
  id: string; name: string; manager: string; intro: string; secName: string | null; secUrl: string; error: string | null; previousPeriod: string | null;
  filing: { period: string; filed: string; url: string; fetchedAt: string; stale: boolean } | null;
  summary: { totalValue: number; positions: number; top10Pct: number; new: number; added: number; reduced: number; sold: number } | null;
  holdings: Holding[]; options: Holding[];
};
const tone = (c: string) => (c === "new" || c === "added" ? theme.up : c === "reduced" || c === "sold" ? theme.down : theme.muted);
const open = (url: string) => { void Linking.openURL(url).catch(() => {}); };

export function GurusView({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [list, setList] = useState<List | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [shown, setShown] = useState(20);
  const [options, setOptions] = useState(false);
  const [error, setError] = useState("");
  const expired = useRef(onExpired); expired.current = onExpired;
  const call = useCallback(async <T,>(path: string) => {
    try { return await request<T>(session.base, path, session.token); }
    catch (e) { if (e instanceof HttpError && e.status === 401) expired.current(); throw e; }
  }, [session.base, session.token]);
  useEffect(() => {
    let live = true;
    setError("");
    (id ? call<Detail>("/api/gurus/" + id).then((d) => { if (live) setDetail(d); }) : call<List>("/api/gurus").then((l) => { if (live) setList(l); }))
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : "조회 실패"); });
    return () => { live = false; };
  }, [id, call]);

  const errorBox = error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null;
  if (id) {
    const d = detail, f = d?.filing, sum = d?.summary;
    const counts: Record<Filter, number> = { all: d ? filterRows(d.holdings, "all").length : 0, new: sum?.new ?? 0, sold: sum?.sold ?? 0, added: sum?.added ?? 0, reduced: sum?.reduced ?? 0 };
    const rows = d ? filterRows(d.holdings, filter) : [];
    return (
      <Box title={d ? d.name + " · " + d.manager : "구루 포트폴리오"}>
        <View style={s.row}><Button secondary onPress={() => { setId(null); setDetail(null); }}>← 투자자 목록</Button></View>
        {errorBox}
        {!d ? <Text style={s.muted}>불러오는 중입니다.</Text> : <>
          <Text style={s.text}>{d.intro}</Text>
          <Text style={s.muted}>SEC 등록명 {d.secName ?? "확인 전"} · <Text style={s.link} accessibilityRole="link" onPress={() => open(d.secUrl)}>SEC 공시 목록</Text>
            {f ? <> · <Text style={s.link} accessibilityRole="link" onPress={() => open(f.url)}>이번 공시 원문</Text></> : null}</Text>
          {f ? <Text style={s.muted}>보고기간 {f.period} · 접수 {f.filed} · 비교 {d.previousPeriod ?? "직전 공시 없음"}</Text> : null}
          {d.error ? <Text style={s.error}>{d.error}</Text> : null}
          {!f || !sum ? <Text style={s.muted}>아직 수집한 13F 공시가 없습니다.</Text> : <>
            {f.stale ? <Text style={s.warn}>보고기간 말부터 140일이 지나도록 새 13F가 없습니다. 운용을 접었거나 신고 대상에서 빠졌을 수 있습니다.</Text> : null}
            <View style={s.tiles}>{([["총 평가액", usd(sum.totalValue)], ["보유 종목", sum.positions + "개"], ["상위 10종목 비중", sum.top10Pct.toFixed(1) + "%"], ["신규 / 전량 매도", sum.new + " / " + sum.sold]] as const)
              .map(([label, value]) => <View key={label} style={s.tile}><Text style={s.muted}>{label}</Text><Text style={s.tileValue}>{value}</Text></View>)}</View>
            <View style={s.row}>{filters.map(([key, label]) => (
              <Button key={key} secondary={filter !== key} selected={filter === key} onPress={() => { setFilter(key); setShown(20); }}>{label + " " + counts[key]}</Button>))}</View>
            {rows.length ? rows.slice(0, shown).map((h) => <HoldingRow key={h.cusip + h.putCall} h={h} />) : <Text style={s.muted}>해당하는 종목이 없습니다.</Text>}
            {rows.length > shown ? <View style={s.row}><Button secondary onPress={() => setShown(shown + 20)}>{"20개 더 보기 (" + (rows.length - shown) + "개 남음)"}</Button></View> : null}
            {d.options.length ? <>
              <Pressable accessibilityRole="button" onPress={() => setOptions(!options)}><Text style={s.label}>{(options ? "▾ " : "▸ ") + "옵션 포지션 " + d.options.length + "개 · 평가액은 기초자산 기준"}</Text></Pressable>
              {options ? d.options.map((h) => <HoldingRow key={h.cusip + h.putCall} h={{ ...h, issuer: h.issuer + (h.putCall === "put" ? " 풋" : " 콜") }} />) : null}
            </> : null}
          </>}
        </>}
      </Box>
    );
  }
  return (
    <Box title="구루 포트폴리오">
      <Text style={s.muted}>SEC 13F 기준 · 분기 말 뒤 최대 45일 늦게 공개 · 미국 상장 주식과 옵션만 · 공매도·채권·해외 주식은 빠짐 · 참고용</Text>
      {errorBox}
      {!list ? <Text style={s.muted}>불러오는 중입니다.</Text> : !list.items.length ?
        <Text style={s.muted}>아직 수집한 투자자가 없습니다. SEC 조회용 연락처를 등록하면(키 등록 -Provider SEC) 하루 두 번 SEC에서 13F를 받아 옵니다.</Text> : <>
        <Text style={s.label}>구루들의 공통 픽</Text>
        <Text style={s.muted}>2명 이상이 보유한 종목 · 연기금·국부펀드와 140일 넘게 새 공시가 없는 투자자는 제외</Text>
        {list.picks.length ? list.picks.map((p) => (
          <View key={p.cusip} style={s.line}>
            <Text style={s.flexText}><Text style={s.bold}>{p.ticker ?? p.cusip}</Text> <Text style={s.muted}>{p.issuer}</Text>{p.mine ? <Text style={s.mine}> 보유 중</Text> : null}</Text>
            <Text style={s.cell}>{p.holders}명</Text><Text style={s.cell}>{usd(p.value)}</Text><Text style={[s.muted, s.names]}>{p.names.join(", ")}</Text>
          </View>)) : <Text style={s.muted}>2명 이상이 함께 보유한 종목이 아직 없습니다.</Text>}
        {groups.map(([key, label]) => {
          const rows = list.items.filter((i) => i.group === key);
          if (!rows.length) return null;
          return <View key={key}>
            <Text style={s.label}>{label}</Text>
            <View style={s.cards}>{rows.map((i) => (
              <Pressable key={i.id} accessibilityRole="button" accessibilityLabel={i.name + " 보유 종목 보기"} onPress={() => { setId(i.id); setDetail(null); setFilter("all"); setShown(20); }} style={s.card}>
                <Text style={s.cardTitle}>{i.name}</Text>
                <Text style={s.muted}>{i.manager}</Text>
                {i.period ? <>
                  <Text style={s.text}><Text style={s.tileValue}>{usd(i.totalValue)}</Text> <Text style={s.muted}>{i.positions}종목</Text></Text>
                  <Text style={s.muted}>{i.period} 보고 · {String(i.filed).slice(5)} 접수</Text>
                </> : <Text style={s.muted}>아직 수집한 공시 없음</Text>}
                {i.error ? <Text style={s.error}>{i.error}</Text> : i.period && i.stale ? <Text style={s.warnText}>최근 분기 공시 없음</Text> : null}
              </Pressable>))}</View>
          </View>;
        })}
      </>}
    </Box>
  );
}

function HoldingRow({ h }: { h: Holding }) {
  const change = changeText(h);
  return (
    <View style={s.line}>
      <Text style={s.flexText}><Text style={s.bold}>{h.ticker ?? "—"}</Text> <Text style={s.muted}>{h.issuer} · {h.cusip}</Text>{h.mine ? <Text style={s.mine}> 보유 중</Text> : null}</Text>
      <View style={s.bar}><View style={[s.barFill, { width: `${Math.min(100, Math.max(0, h.weightPct))}%` }]} /></View>
      <Text style={s.cell}>{h.weightPct.toFixed(2)}%</Text>
      <Text style={s.cell}>{usd(h.value)}</Text>
      <Text style={s.cell}>{h.shares.toLocaleString("ko-KR")}주</Text>
      <Text style={[s.change, { color: tone(h.change) }]}>{change}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 6 },
  label: { color: theme.text, fontWeight: "700", marginTop: 14, marginBottom: 6 },
  text: { color: theme.text, fontSize: 13, lineHeight: 20 },
  muted: { color: theme.muted, fontSize: 12 },
  bold: { color: theme.text, fontWeight: "700" },
  link: { color: theme.mint, textDecorationLine: "underline" },
  error: { color: theme.up, marginVertical: 4, fontSize: 12 },
  warn: { color: theme.focus, borderWidth: 1, borderColor: theme.focus, borderRadius: 6, padding: 8, marginVertical: 6, fontSize: 12 },
  warnText: { color: theme.focus, fontSize: 12 },
  mine: { color: theme.mint, fontSize: 11 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginVertical: 8 },
  tile: { minWidth: 140, flexGrow: 1, padding: 10, borderWidth: 1, borderColor: theme.border, borderRadius: 7, gap: 3 },
  tileValue: { color: theme.text, fontSize: 17, fontWeight: "700" },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  card: { minWidth: 230, flexGrow: 1, flexBasis: 240, borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 12, gap: 4, backgroundColor: theme.panel2 },
  cardTitle: { color: theme.text, fontWeight: "700", fontSize: 15 },
  line: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6, borderBottomWidth: 1, borderColor: theme.border },
  flexText: { flex: 1, color: theme.text, fontSize: 13 },
  cell: { minWidth: 76, textAlign: "right", fontSize: 13, color: theme.text },
  names: { flex: 1, textAlign: "right" },
  change: { minWidth: 100, textAlign: "right", fontSize: 12 },
  bar: { width: 70, height: 6, borderRadius: 3, backgroundColor: theme.nav, overflow: "hidden" },
  barFill: { height: 6, backgroundColor: theme.mint },
});
