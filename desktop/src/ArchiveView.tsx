import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { request, type Session } from "./connection";
import { Box, Button } from "./controls";
import type { ArchiveRun, ArchiveBlock } from "./archive-types";
export type { ArchiveBlock } from "./archive-types";

function formatted(runs: ArchiveRun[]) {
  return runs.map((r, i) => {
    const url = /^https?:\/\//i.test(r.url || "") ? r.url : undefined;
    return <Text key={i} accessibilityRole={url ? "link" : undefined} onPress={url ? () => { void Linking.openURL(url).catch(() => {}); } : undefined}
      style={[r.bold && s.bold, r.italic && s.italic, r.strike && s.strike, r.code && s.code, !!url && s.link]}>{r.text}</Text>;
  });
}
export function ArchiveMarkdown({ blocks, fallback = "" }: { blocks?: ArchiveBlock[]; fallback?: string }) {
  if (!blocks) return <Text selectable style={s.body}>{fallback}</Text>;
  return <View style={s.document}>{blocks.map((b, i) => {
    switch (b.type) {
      case "rule": return <View key={i} style={s.rule} />;
      case "quote": return <View key={i} style={s.quote}><ArchiveMarkdown blocks={b.blocks} /></View>;
      case "list": return <View key={i} style={s.document}>{b.items.map((item, ix) =>
        <View key={ix} style={s.listRow}><Text style={s.body}>{b.start === null ? "•" : (b.start + ix) + "."}</Text>
          <View style={s.grow}><ArchiveMarkdown blocks={item} /></View></View>)}</View>;
      case "table": return <ScrollView horizontal key={i} accessibilityLabel="자료 표">
        <View>{b.rows.map((r, ix) => <View key={ix} style={s.tableRow}>{r.map((cell, ci) =>
          <View key={ci} style={s.cell}><Text selectable style={[s.body, ix === 0 && s.bold]}>{formatted(cell)}</Text></View>)}</View>)}</View>
      </ScrollView>;
      case "heading": return <Text key={i} accessibilityRole="header" selectable style={[s.body, s.heading, (b.depth || 1) > 2 && s.smallHeading]}>{formatted(b.runs)}</Text>;
      case "code": return <Text key={i} selectable style={[s.body, s.code]}>{formatted(b.runs)}</Text>;
      default: return <Text key={i} selectable style={s.body}>{formatted(b.runs)}</Text>;
    }
  })}</View>;
}

type Section = "reports" | "questions";
type Item = { id: string; title: string; asOf: string; kind?: string; scheduledFor?: string; status: string };
type Detail = Item & { blocks: ArchiveBlock[]; body: string; sources: (string | {id: string; label: string})[] };
type Category = {id: string; label: string};
type Page = {items: Item[]; next: string | null; categories: Category[]};
const time = (value: string) => new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false }) + " KST";
function state(section: Section, status: string) {
  if (section === "reports") return status === "pending" ? "AI 해설 대기" : "";
  const labels: Record<string,string> = {answered:"답변 완료", pending:"답변 작성 중", failed:"답변 실패", interrupted:"답변 미완료"};
  return labels[status] || "";
}
export function ArchiveView({ session, owner, refreshKey }: { session: Session; owner: boolean; refreshKey: string | number }) {
  const [section, setSection] = useState<Section>("reports"), [kind, setKind] = useState(""), [search, setSearch] = useState("");
  const [query, setQuery] = useState(""), [filterOpen, setFilterOpen] = useState(false), [categories, setCategories] = useState<Category[]>([]);
  const [rows, setRows] = useState<Item[]>([]), [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false), [error, setError] = useState(""), [detail, setDetail] = useState<Detail | null>(null);
  const [selectedId, setSelectedId] = useState(""), [detailError, setDetailError] = useState("");
  const pageVersion = useRef(0), detailVersion = useRef(0);
  const load = useCallback(async (cursor: string | null) => {
    const seq = ++pageVersion.current;
    setLoading(true); setError("");
    if (!cursor) { setRows([]); setNext(null); }
    const params = [query && "q=" + encodeURIComponent(query), section === "reports" && kind && "kind=" + encodeURIComponent(kind),
      cursor && "cursor=" + encodeURIComponent(cursor)].filter(Boolean).join("&");
    try {
      const response = await request<Page>(session.base, "/api/archive/" + section + (params ? "?" + params : ""), session.token);
      if (seq !== pageVersion.current) return;
      setRows(prior => cursor ? prior.concat(response.items) : response.items); setNext(response.next);
      if (section === "reports") setCategories(response.categories);
    } catch (e) { if (seq === pageVersion.current) setError(e instanceof Error ? e.message : "기록 조회 실패"); }
    finally { if (seq === pageVersion.current) setLoading(false); }
  }, [session.base, session.token, section, kind, query]);
  useEffect(() => { void load(null); return () => { pageVersion.current++; }; }, [load, refreshKey]);
  useEffect(() => {
    if (!selectedId) return;
    const seq = ++detailVersion.current;
    setDetail(null); setDetailError("");
    void request<Detail>(session.base, "/api/archive/" + section + "/" + encodeURIComponent(selectedId), session.token)
      .then(r => { if (seq === detailVersion.current) setDetail(r); })
      .catch((e: Error) => { if (seq === detailVersion.current) setDetailError(e.message); });
    return () => { detailVersion.current++; };
  }, [session.base, session.token, section, selectedId, refreshKey]);
  function change(tab: Section) {
    setSelectedId(""); setDetail(null); setDetailError(""); setQuery(""); setSearch(""); setKind(""); setFilterOpen(false); setSection(tab);
  }
  function find() {
    setSelectedId("");
    if (query === search.trim()) void load(null);
    else setQuery(search.trim());
  }
  const pretty = (r: Item) => [time(r.scheduledFor || r.asOf), categories.find(c => c.id === r.kind)?.label, state(section, r.status)].filter(Boolean).join(" · ");
  const questions = section === "questions";
  return <Box title={questions ? "질문 보관함" : "평가서 보관함"}>
    <View style={s.buttons}>
      <Button onPress={() => change("reports")} secondary={questions} selected={!questions}>평가서</Button>
      {owner && <Button onPress={() => change("questions")} secondary={!questions} selected={questions}>질문과 답변</Button>}
      <Button secondary disabled={loading} onPress={() => void load(null)}>새로고침</Button>
    </View>
    {!questions && <Button secondary onPress={() => setFilterOpen(v => !v)}>
      {"종류 · " + (categories.find(c => c.id === kind)?.label || "모든 종류")}
    </Button>}
    {filterOpen && !questions && <View style={s.buttons}>{[{id:"",label:"모든 종류"}, ...categories].map(c =>
      <Button key={"kind-" + c.id} selected={c.id === kind} secondary={c.id !== kind} onPress={() => {
        setSelectedId(""); setKind(c.id); setFilterOpen(false); setQuery(search.trim());
      }}>{c.label}</Button>)}</View>}
    <View style={s.searchRow}>
      <TextInput accessibilityLabel="보관함 검색어" placeholder={questions ? "질문 또는 답변 검색" : "제목 또는 본문 검색"}
        placeholderTextColor="#566d72" style={s.input} value={search} maxLength={160} onChangeText={setSearch} onSubmitEditing={find} />
      <Button secondary onPress={find}>검색</Button>
    </View>
    {error ? <Text style={s.error} accessibilityRole="alert">{error}</Text> : null}
    {selectedId ? <View style={s.reading}>
      <Button secondary onPress={() => setSelectedId("")}>목록으로</Button>
      {detailError ? <Text style={s.error}>{detailError}</Text> : detail ?
        <><Text style={s.heading} accessibilityRole="header" selectable>{detail.title}</Text>
          <Text style={s.meta}>{pretty(detail)}</Text>
          {detail.body ? <ArchiveMarkdown blocks={detail.blocks} fallback={detail.body} /> : <Text style={s.meta}>{state(section, detail.status)}</Text>}
          {detail.sources.map((src,i) => <Text selectable key={i} style={s.meta}>근거 · {typeof src === "string" ? src : src.label + " · " + src.id}</Text>)}</>
        : <Text style={s.meta}>기록을 불러오는 중…</Text>}
    </View> : <>
      {rows.map(r => <Pressable key={r.id} accessibilityRole="button" accessibilityLabel={r.title + " 열기"} style={s.row}
        onPress={() => {setDetail(null); setDetailError(""); setSelectedId(r.id);}}>
        <View style={s.grow}><Text style={s.title}>{r.title}</Text><Text style={s.meta}>{pretty(r)}</Text></View>
        <Text style={s.open}>열기</Text></Pressable>)}
      {loading ? <Text style={s.meta}>기록을 불러오는 중…</Text> : null}
      {!rows.length && !loading && !error ? <Text style={s.meta}>{query || kind ? "조건에 맞는 기록이 없습니다."
        : questions ? "아직 저장된 질문이 없습니다." : "아직 저장된 평가서가 없습니다."}</Text> : null}
      {next && <Button disabled={loading} secondary onPress={() => void load(next)}>이전 기록 더 보기</Button>}
    </>}
  </Box>;
}
const s = StyleSheet.create({
  body: { color:"#142d3a", fontSize:15, lineHeight:24 }, heading:{ color:"#142d3a", fontSize:19, lineHeight:27, fontWeight:"700" },
  smallHeading:{fontSize:16}, bold:{fontWeight:"700"}, italic:{fontStyle:"italic"}, strike:{textDecorationLine:"line-through"},
  link:{color:"#09665c",textDecorationLine:"underline"}, code:{fontFamily:"Consolas",backgroundColor:"#e3ebe8"},
  document:{gap:8,minWidth:0}, quote:{paddingLeft:10,borderLeftWidth:3,borderLeftColor:"#639e91"},
  rule:{borderTopWidth:1,borderColor:"#9fb4af"}, tableRow:{flexDirection:"row"}, cell:{width:152,borderWidth:0.5,borderColor:"#91a8a1",padding:5},
  listRow:{flexDirection:"row",gap:6}, grow:{flex:1,minWidth:0}, buttons:{flexDirection:"row",gap:7,flexWrap:"wrap"},
  searchRow:{flexDirection:"row",gap:7,alignItems:"center",marginTop:5},input:{backgroundColor:"white",borderColor:"#95aba6",borderRadius:4,borderWidth:1,padding:8,flex:1,minWidth:0,color:"#142d3a"},
  reading:{gap:9,marginTop:8},row:{flexDirection:"row",alignItems:"center",gap:10,paddingVertical:10,borderTopWidth:1,borderTopColor:"#ccd9d5"},
  meta:{color:"#486169",fontSize:13,lineHeight:19},title:{fontSize:15,fontWeight:"600",color:"#142d3a"},open:{color:"#075d52",fontWeight:"600"},error:{color:"#93322b"},
});
