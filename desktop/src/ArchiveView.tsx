import { theme } from "./theme";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { request, type Session, type Snapshot } from "./connection";
import { denied, sessionReads } from "./session-reads";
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

type Item = { id: string; title: string; asOf: string; kind?: string; scheduledFor?: string; status: string };
type Detail = Item & { blocks: ArchiveBlock[]; body: string; sources: (string | {id: string; label: string})[] };
type Category = {id: string; label: string};
type Page = {items: Item[]; next: string | null; categories: Category[]};
const time = (value: string) => new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false }) + " KST";
export function ArchiveView({ session, data, onExpired, refreshKey, initialId="" }: {
  session: Session; data: Snapshot; onExpired:()=>void; refreshKey: string | number; initialId?:string;
}) {
  const [kind, setKind] = useState(""), [search, setSearch] = useState("");
  const [query, setQuery] = useState(""), [filterOpen, setFilterOpen] = useState(false);
  const store=sessionReads(session,data);
  const params = [query && "q=" + encodeURIComponent(query), kind && "kind=" + encodeURIComponent(kind)].filter(Boolean).join("&");
  const path="/api/archive/reports" + (params ? "?" + params : "");
  const selection=useMemo(()=>({store,path}),[store,path]);
  const [list,setList]=useState<{selection:object; page:Page}>();
  const page=list?.selection===selection ? list.page : store.peek<Page>(path);
  const {items:rows=[],categories=[],next}=page??{};
  const [loading, setLoading] = useState(false), [error, setError] = useState(""), [detail, setDetail] = useState<Detail | null>(null);
  const [selectedId, setSelectedId] = useState(initialId), [detailError, setDetailError] = useState("");
  const pageVersion = useRef(0), detailVersion = useRef(0);
  const load = useCallback(async (cursor: string | null) => {
    const seq = ++pageVersion.current;
    setLoading(true); setError("");
    try {
      // Reuse only the first page. A cursor always belongs to the freshly fetched list.
      const response = cursor
        ? await request<Page>(session.base,path+(params?"&":"?")+"cursor="+encodeURIComponent(cursor),session.token)
        : await store.refresh<Page>(path,undefined,refreshKey);
      if (seq !== pageVersion.current) return;
      setList(prior=>({selection,page:cursor&&prior?.selection===selection
        ? {...response,items:prior.page.items.concat(response.items)} : response}));
    } catch (e) {
      if(seq!==pageVersion.current)return;
      if(denied(e)){store.close();onExpired();return;}
      if(!cursor)setList(undefined);
      setError(e instanceof Error ? e.message : "기록 조회 실패");
    }
    finally { if (seq === pageVersion.current) setLoading(false); }
  }, [session,selection,refreshKey,onExpired]);
  useEffect(() => { void load(null); return () => { pageVersion.current++; }; }, [load]);
  useEffect(() => {
    if (!selectedId) return;
    const seq = ++detailVersion.current;
    setDetail(null); setDetailError("");
    void request<Detail>(session.base, "/api/archive/reports" + "/" + encodeURIComponent(selectedId), session.token)
      .then(r => { if (seq === detailVersion.current) setDetail(r); })
      .catch((e: Error) => {
        if(seq!==detailVersion.current)return;
        if(denied(e)){store.close();onExpired();return;}
        setDetailError(e.message);
      });
    return () => { detailVersion.current++; };
  }, [session,store,onExpired,selectedId,refreshKey]);
  function find() {
    setSelectedId("");
    if (query === search.trim()) void load(null);
    else setQuery(search.trim());
  }
  const pretty = (r: Item) => [time(r.scheduledFor || r.asOf), categories.find(c => c.id === r.kind)?.label, r.status==="paused"?"AI 해설 중지":r.status==="pending"?"AI 해설 대기":""].filter(Boolean).join(" · ");
  return <Box title="평가서 보관함">
    <View style={s.buttons}>
      <Button secondary disabled={loading} onPress={() => void load(null)}>새로고침</Button>
    </View>
    <Button secondary onPress={() => setFilterOpen(v => !v)}>
      {"종류 · " + (categories.find(c => c.id === kind)?.label || "모든 종류")}
    </Button>
    {filterOpen && <View style={s.buttons}>{[{id:"",label:"모든 종류"}, ...categories].map(c =>
      <Button key={"kind-" + c.id} selected={c.id === kind} secondary={c.id !== kind} onPress={() => {
        setSelectedId(""); setKind(c.id); setFilterOpen(false); setQuery(search.trim());
      }}>{c.label}</Button>)}</View>}
    <View style={s.searchRow}>
      <TextInput accessibilityLabel="보관함 검색어" placeholder="제목 또는 본문 검색"
        placeholderTextColor={theme.muted} style={s.input} value={search} maxLength={160} onChangeText={setSearch} onSubmitEditing={find} />
      <Button secondary onPress={find}>검색</Button>
    </View>
    {error ? <Text style={s.error} accessibilityRole="alert">{error}{page?" · 이전 목록 표시":""}</Text> : null}
    {selectedId ? <View style={s.reading}>
      <Button secondary onPress={() => setSelectedId("")}>목록으로</Button>
      {detailError ? <Text style={s.error}>{detailError}</Text> : detail ?
        <><Text style={s.heading} accessibilityRole="header" selectable>{detail.title}</Text>
          <Text style={s.meta}>{pretty(detail)}</Text>
          {detail.body ? <ArchiveMarkdown blocks={detail.blocks} fallback={detail.body} /> : <Text style={s.meta}>{detail.status==="pending"?"AI 해설 대기":""}</Text>}
          {detail.sources.map((src,i) => <Text selectable key={i} style={s.meta}>근거 · {typeof src === "string" ? src : src.label + " · " + src.id}</Text>)}</>
        : <Text style={s.meta}>기록을 불러오는 중…</Text>}
    </View> : <>
      {rows.map(r => <Pressable key={r.id} accessibilityRole="button" accessibilityLabel={r.title + " 열기"} style={s.row}
        onPress={() => {setDetail(null); setDetailError(""); setSelectedId(r.id);}}>
        <View style={s.grow}><Text style={s.title}>{r.title}</Text><Text style={s.meta}>{pretty(r)}</Text></View>
        <Text style={s.open}>열기</Text></Pressable>)}
      {loading || (!page && !error) ? <Text style={s.meta}>{page?"목록 갱신 중…":"기록을 불러오는 중…"}</Text> : null}
      {page && !rows.length && !loading && !error ? <Text style={s.meta}>{query || kind ? "조건에 맞는 기록이 없습니다."
        : "아직 저장된 평가서가 없습니다."}</Text> : null}
      {next && <Button disabled={loading || list?.selection!==selection} secondary onPress={() => void load(next)}>이전 기록 더 보기</Button>}
    </>}
  </Box>;
}
const s = StyleSheet.create({
  body: { color:theme.text, fontSize:15, lineHeight:24 }, heading:{ color:theme.text, fontSize:19, lineHeight:27, fontWeight:"700" },
  smallHeading:{fontSize:16}, bold:{fontWeight:"700"}, italic:{fontStyle:"italic"}, strike:{textDecorationLine:"line-through"},
  link:{color:theme.mint,textDecorationLine:"underline"}, code:{fontFamily:"Consolas",backgroundColor:theme.field},
  document:{gap:8,minWidth:0}, quote:{paddingLeft:10,borderLeftWidth:3,borderLeftColor:theme.buttonBorder},
  rule:{borderTopWidth:1,borderColor:theme.border}, tableRow:{flexDirection:"row"}, cell:{width:152,borderWidth:0.5,borderColor:theme.border,padding:5},
  listRow:{flexDirection:"row",gap:6}, grow:{flex:1,minWidth:0}, buttons:{flexDirection:"row",gap:7,flexWrap:"wrap"},
  searchRow:{flexDirection:"row",gap:7,alignItems:"center",marginTop:5},input:{backgroundColor:theme.field,borderColor:theme.fieldBorder,borderRadius:4,borderWidth:1,padding:8,flex:1,minWidth:0,color:theme.text},
  reading:{gap:9,marginTop:8},row:{flexDirection:"row",alignItems:"center",gap:10,paddingVertical:10,borderTopWidth:1,borderTopColor:theme.border},
  meta:{color:theme.muted,fontSize:13,lineHeight:19},title:{fontSize:15,fontWeight:"600",color:theme.text},open:{color:theme.mint,fontWeight:"600"},error:{color:theme.danger},
});
