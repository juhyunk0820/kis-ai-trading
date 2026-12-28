// 운영 관리 › AI 운영 (Windows). 웹 web/aiops.js와 같은 내용: 개요, 트레이스, 버전, 지식 저장소, 외부 AI 연결, 데이터 지도, 저장소·백업.
import { theme } from "./theme";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Session } from "./connection";
import { LineageBox } from "./Lineage";
import { Quality } from "./Quality";
import { qualityTabs, type QualityTab } from "./quality-text";
import { kbKinds, latestUsed, lineDiff, num, sec, seoulInput, sevenDays, shortVersion, size, taskName, todayTotals, traceName, usd, type UsageRow } from "./aiops-text";

type Tab = QualityTab | "overview" | "traces" | "versions" | "knowledge" | "mcp" | "datamap" | "storage";
const tabs: ReadonlyArray<readonly [Tab, string]> = [["overview", "개요"], ...qualityTabs, ["traces", "트레이스"], ["versions", "버전"], ["knowledge", "지식 저장소"], ["mcp", "외부 AI 연결"], ["datamap", "데이터 지도"], ["storage", "저장소·백업"]];
type Last = { at: string; ok: boolean; ms: number; error: string | null } | null;
type Role = { id: string; label: string; when: string; model: string | null; modelOverride: string | null; state: string | null; last: Last;
  today: { calls: number; errors: number; inputTokens: number; outputTokens: number } };
type Roles = { simulated: boolean; roles: Role[] };
type TraceRow = { id: string; name: string; subject: string | null; startedAt: string; ok: boolean | null; error: string | null; calls: number; errors: number; steps: number; costUsd: number | null; ms: number };
type Call = { id: string; at: string; task: string; model: string; ms: number; ok: boolean; error: string | null; inputTokens: number | null; outputTokens: number | null;
  cachedTokens: number | null; reasoningTokens: number | null; costUsd: number | null; promptVersion: string | null; request: unknown; response: unknown; archivedKey: string | null; purgedAt: string | null };
type Span = { id: string; at: string; kind: string; name: string; ms: number; ok: boolean; input: unknown; error: string | null };
type Trace = { id: string; name: string; subject: string | null; startedAt: string; endedAt: string | null; ok: boolean | null; error: string | null; calls: Call[]; spans: Span[] };
type Version = { id: string; task: string; firstSeen: string; lastSeen: string; calls: number; errors: number; avgMs: number | null; avgInputTokens: number | null; avgOutputTokens: number | null; costUsd: number | null };
type VersionBody = { id: string; task: string; instructions: string; schema: unknown; tools: string[]; firstSeen: string; lastSeen: string };
type Kb = { vector: boolean; kinds: { kind: string; docs: number; chunks: number; embedded: number; latest: string | null }[]; lastRun: { updatedAt: string; changed?: number; embedded?: number; behind?: boolean } | null };
type Hit = { kindLabel: string; title: string; knownAt: string; symbol: string | null; text: string; score: number; matchedBy: string[] };
type Client = { id: string; name: string; createdAt: string; lastUsedAt: string | null; calls: number };
type Storage = { registered: boolean; keepDays: number; disk: { at: string; freeBytes: number; totalBytes: number; freePct: number; dbBytes: number; level: string } | null;
  lastBackup: { label: string; startedAt: string; finishedAt: string | null; rows: number; bytes: number; objects: number } | null;
  runs: { kind: string; label: string; startedAt: string; ok: boolean | null; rows: number; message: string | null }[] };
type Catalog = { entities: { kind: string; label: string; table: string; about: string; time: { column: string; meaning: string }; links: { to: string; via: string; about: string }[]; tools: string[] }[];
  playbooks: { name: string; title: string; description: string; chip: string }[]; tools: { name: string; description: string }[]; shapedTools: string[] };
type AppEvent = { id: string; at: string; kind: string; severity: string; title: string; body: string | null };

const when = (v: string | null | undefined) => v ? new Intl.DateTimeFormat("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul" }).format(new Date(v)) : "—";
const pretty = (v: unknown) => { try { return JSON.stringify(typeof v === "string" ? JSON.parse(v) : v, null, 2); } catch { return String(v); } };

export function AiOps({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [tab, setTab] = useState<Tab>("overview");
  const qualitySession=useRef({token:session.token,revision:0});
  if(qualitySession.current.token!==session.token)qualitySession.current={token:session.token,revision:qualitySession.current.revision+1};
  const [error, setError] = useState("");
  const [roles, setRoles] = useState<Roles | null>(null);
  const [usage, setUsage] = useState<UsageRow[] | null>(null);
  const [traces, setTraces] = useState<TraceRow[] | null>(null);
  const [events, setEvents] = useState<AppEvent[]>([]);
  const [failedOnly, setFailedOnly] = useState(false);
  const [trace, setTrace] = useState<Trace | "loading" | null>(null);
  const [traceId, setTraceId] = useState("");
  const [bodies, setBodies] = useState<Set<string>>(new Set());
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [task, setTask] = useState("");
  const [version, setVersion] = useState<{ v: VersionBody; prev: VersionBody | null; prevMissing: boolean } | "loading" | null>(null);
  const [showFull, setShowFull] = useState(false);
  const [kb, setKb] = useState<Kb | null>(null);
  const [query, setQuery] = useState("");
  const [asOf, setAsOf] = useState("");
  const [kinds, setKinds] = useState<string[]>([]);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [clients, setClients] = useState<Client[] | null>(null);
  const [newName, setNewName] = useState("");
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [storage, setStorage] = useState<Storage | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null), [focus, setFocus] = useState(""), [refText, setRefText] = useState(""), [openRef, setOpenRef] = useState(""), [openSeq, setOpenSeq] = useState(0);
  const [busy, setBusy] = useState(false);
  const expired = useRef(onExpired); expired.current = onExpired;
  // Request generations: a slower, older response never replaces what the owner picked since.
  const traceGen = useRef(0), versionGen = useRef(0), loadGen = useRef(0);
  const get = useCallback(<T,>(path: string, body?: unknown) => request<T>(session.base, path, session.token, body), [session.base, session.token]);
  const fail = (e: unknown) => { if (e instanceof HttpError && e.status === 401) expired.current(); setError(e instanceof Error ? e.message : "불러오지 못했습니다."); };

  const openTrace = useCallback(async (id: string) => {
    const mine = ++traceGen.current;
    setTraceId(id); setTrace("loading"); setBodies(new Set());
    try { const t = await get<Trace>("/api/ai/traces/" + encodeURIComponent(id)); if (mine === traceGen.current) setTrace(t); }
    catch (e) { if (mine === traceGen.current) { setTrace(null); fail(e); } }
  }, [get]);
  const openVersion = useCallback(async (id: string, list: Version[]) => {
    const mine = ++versionGen.current;
    setVersion("loading"); setShowFull(false);
    const same = list.filter((v) => v.task === id.split("@")[0]);
    const at = same.findIndex((v) => v.id === id);
    const prevId = at >= 0 ? same[at + 1]?.id : undefined;
    try {
      const [v, prev] = await Promise.all([get<VersionBody>("/api/ai/prompts/" + encodeURIComponent(id)), prevId ? get<VersionBody>("/api/ai/prompts/" + encodeURIComponent(prevId)) : Promise.resolve(null)]);
      if (mine === versionGen.current) setVersion({ v, prev, prevMissing: at < 0 });
    } catch (e) { if (mine === versionGen.current) { setVersion(null); fail(e); } }
  }, [get]);

  const load = useCallback(async () => {
    const mine = ++loadGen.current;
    const stale = () => mine !== loadGen.current;
    try {
      if (tab === "overview") {
        const [r, u, t, ev] = await Promise.all([get<Roles>("/api/ai-roles"), get<{ days: UsageRow[] }>("/api/ai/usage?days=7"), get<TraceRow[]>("/api/ai/traces?limit=50"),
          get<{ events: AppEvent[] }>("/api/events?limit=40&kind=storage&kind=mcp&kind=ai")]);
        if (stale()) return;
        setRoles(r); setUsage(u.days); setTraces(t); setEvents(ev.events);
      } else if (tab === "traces") {
        const t = await get<TraceRow[]>("/api/ai/traces?limit=60" + (failedOnly ? "&failed=1" : ""));
        if (stale()) return;
        setTraces(t);
        if (t.length && !traceId) void openTrace(t[0].id);
      } else if (tab === "versions") {
        const v = await get<Version[]>("/api/ai/prompts");
        if (stale()) return;
        setVersions(v);
        if (!task && v.length) setTask(v[0].task);
      } else if (tab === "knowledge") { const k = await get<Kb>("/api/knowledge"); if (stale()) return; setKb(k); }
      else if (tab === "mcp") { const c = (await get<{ clients: Client[] }>("/api/mcp/clients")).clients; if (stale()) return; setClients(c); }
      else if (tab === "datamap") { const c = await get<Catalog>("/api/semantic/catalog"); if (stale()) return; setCatalog(c); }
      else if(tab==="storage") { const st = await get<Storage>("/api/storage"); if (stale()) return; setStorage(st); }
      setError("");
    } catch (e) { if (!stale()) fail(e); }
  }, [tab, failedOnly, get]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);

  const search = async () => {
    const at = seoulInput(asOf);
    if (at === undefined) { setError("기준 시각은 2026-12-11 08:30처럼 적어 주세요."); return; }
    if (!query.trim()) { setError("찾을 내용을 입력하세요."); return; }
    setBusy(true);
    try { setHits((await get<{ hits: Hit[] }>("/api/knowledge", { query: query.trim(), asOf: at, kinds })).hits); setError(""); } catch (e) { fail(e); }
    setBusy(false);
  };
  const changeMcp = async (input: { name?: string; revoke?: string }) => {
    setBusy(true);
    try {
      const r = await get<{ clients: Client[] | null; created?: { name: string; token: string } }>("/api/mcp/clients", input);
      if (r.clients) setClients(r.clients); if (r.created) { setCreated(r.created); setNewName(""); } setError("");
    } catch (e) { fail(e); }
    setBusy(false);
  };
  const goTrace = (id: string) => { setTab("traces"); void openTrace(id); };

  const kpi = (label: string, value: string, sub: string, color?: string) => (
    <View style={s.kpi} key={label}><Text style={s.muted}>{label}</Text><Text style={[s.kpiValue, color ? { color } : null]}>{value}</Text><Text style={s.small}>{sub}</Text></View>);

  function overview() {
    if (!roles || !usage || !traces) return <Text style={s.muted}>불러오는 중입니다…</Text>;
    const t = todayTotals(usage);
    const hourAgo = Date.now() - 3600_000;
    const recent = traces.filter((x) => Date.parse(x.startedAt) >= hourAgo);
    const recentFail = recent.filter((x) => x.ok === false || x.errors).length;
    const week = sevenDays(usage);
    const failed = traces.filter((x) => x.ok === false || x.errors).slice(0, 5);
    return <>
      <View style={s.kpis}>
        {kpi("오늘 호출", num(t.calls) + "회", "어제 " + num(t.yesterdayCalls) + "회")}
        {kpi("오늘 실패", num(t.errors) + "회", t.calls ? "실패율 " + ((t.errors / t.calls) * 100).toFixed(1) + "%" : "호출 없음", t.errors ? theme.up : undefined)}
        {kpi("최근 1시간 작업", num(recent.length) + (recent.length >= traces.length ? "건 이상" : "건"), (recentFail ? "그중 실패 " + recentFail + "건" : "실패 없음") + (recent.length >= traces.length ? " · 최근 " + traces.length + "건만 셈" : ""))}
        {kpi("오늘 비용", t.cost == null ? (t.calls ? "단가 미등록" : "$0") : usd(t.cost), t.unpriced ? "단가 없는 호출 " + num(t.unpriced) + "회" : "모델 단가 기준 추정")}
      </View>
      <Box title="담당 AI">
        {roles.simulated ? <Text style={s.muted}>합성 계좌 · 실제 AI 호출 없음</Text> : null}
        <View style={[s.tr, s.th]}>{["역할", "모델", "오늘 호출", "실패", "토큰", "마지막 호출", "상태"].map((h, i) => <Text key={h} style={[s.thText, cols[i]]}>{h}</Text>)}</View>
        {roles.roles.map((r) => <View key={r.id} style={s.tr}>
          <View style={cols[0]}><Text style={s.bold}>{r.label}</Text><Text style={s.small}>{r.when}</Text></View>
          <Text style={[s.td, cols[1]]}>{(r.model || (roles.simulated ? "AI 호출 없음" : "키 등록 대기")) + (r.modelOverride ? " · 지정" : "")}</Text>
          <Text style={[s.td, cols[2]]}>{num(r.today.calls)}</Text>
          <Text style={[s.td, cols[3], r.today.errors ? s.bad : null]}>{num(r.today.errors)}</Text>
          <Text style={[s.td, cols[4]]}>{num(r.today.inputTokens + r.today.outputTokens)}</Text>
          <View style={cols[5]}>{r.last ? <><Text style={s.td}>{when(r.last.at)}</Text><Text style={[s.small, r.last.ok ? null : s.bad]}>{(r.last.ok ? "성공" : "실패 · " + (r.last.error || "")) + " · " + sec(r.last.ms)}</Text></> : <Text style={s.small}>아직 없음</Text>}</View>
          <Text style={[s.td, cols[6]]}>{r.state || "—"}</Text>
        </View>)}
        <Text style={s.small}>모델 변경은 오른쪽 아래 AX 패널의 담당 AI 탭에서 합니다.</Text>
      </Box>
      <View style={s.split}>
        <View style={s.half}><Box title={"최근 7일 " + (week.byCost ? "비용" : "호출")}>
          <Text style={s.small}>{week.byCost ? "모델 단가로 계산한 추정치" : "단가가 등록되면 비용으로 바뀝니다"}</Text>
          <View style={s.bars}>{week.bars.map((b, i) => <View key={b.day} style={s.barCol}>
            <Text style={s.small}>{b.text}</Text>
            <View style={[s.bar, { height: Math.max(b.pct, 2) * 1.4, backgroundColor: i === 6 ? theme.mint : "#3b6d9c" }]} />
            <Text style={s.small}>{b.label}</Text></View>)}</View>
        </Box></View>
        <View style={s.half}><Box title="AI·저장소 알림">
          {events.length ? events.slice(0, 8).map((e) => <View key={e.id} style={[s.event, { borderLeftColor: e.severity === "critical" ? theme.up : e.severity === "warning" ? theme.focus : "#4f6d8f" }]}>
            <Text style={s.small}>{e.kind + " · " + when(e.at)}</Text><Text style={s.bold}>{e.title}</Text>{e.body ? <Text style={s.small}>{e.body}</Text> : null}</View>)
            : <Text style={s.muted}>아직 알림이 없습니다. 백업 완료·실패, 디스크 부족, 외부 AI 연결이 여기에 쌓입니다.</Text>}
        </Box></View>
      </View>
      {failed.length ? <Box title="최근 실패">{failed.map((x) => <View key={x.id} style={s.row}>
        <Button secondary onPress={() => goTrace(x.id)}>{traceName[x.name] || x.name}</Button><Text style={s.td}>{when(x.startedAt) + (x.error ? " · " + x.error : "")}</Text></View>)}</Box> : null}
    </>;
  }

  function traceView() {
    const t = trace;
    let detail: React.ReactNode;
    if (t === "loading") detail = <Text style={s.muted}>불러오는 중입니다…</Text>;
    else if (!t) detail = <Text style={s.muted}>왼쪽에서 기록을 고르면 모델 호출과 도구 단계를 순서대로 보여 줍니다.</Text>;
    else {
      const input = t.calls.reduce((a, c) => a + (c.inputTokens || 0), 0), cached = t.calls.reduce((a, c) => a + (c.cachedTokens || 0), 0), output = t.calls.reduce((a, c) => a + (c.outputTokens || 0), 0);
      const cost = t.calls.length && t.calls.every((c) => c.costUsd != null) ? t.calls.reduce((a, c) => a + (c.costUsd ?? 0), 0) : null;
      const steps = [...t.calls.map((x) => ({ at: x.at, call: x as Call | null, span: null as Span | null })), ...t.spans.map((x) => ({ at: x.at, call: null, span: x }))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      detail = <>
        <Text style={s.h}>{(traceName[t.name] || t.name) + (t.subject ? " · " + t.subject : "")}</Text>
        <Text style={s.small}>{when(t.startedAt) + " · 총 " + sec(t.endedAt ? Date.parse(t.endedAt) - Date.parse(t.startedAt) : null) + " · 토큰 입력 " + num(input) + (cached ? " (캐시 " + num(cached) + ")" : "") + " / 출력 " + num(output) + " · 비용 " + usd(cost)}</Text>
        {t.error ? <Text style={s.alert}>{t.error}</Text> : null}
        {steps.map(({ call, span }) => call ? <View key={"c" + call.id} style={[s.step, call.ok ? null : s.stepBad]}>
          <View style={s.stepHead}><Text style={s.bold}>{"모델 호출 · " + (taskName[call.task] || call.task)}</Text><Text style={s.small}>{sec(call.ms)}</Text></View>
          <Text style={s.small}>{call.model + (call.promptVersion ? " · 버전 " + shortVersion(call.promptVersion) : "") + " · 입력 " + num(call.inputTokens) + (call.cachedTokens ? " (캐시 " + num(call.cachedTokens) + ")" : "") + " · 출력 " + num(call.outputTokens) + " · " + usd(call.costUsd)}</Text>
          {call.ok ? null : <Text style={[s.small, s.bad]}>{call.error || "실패"}</Text>}
          {call.promptVersion ? <View style={s.row}><Button secondary onPress={() => { setTab("versions"); setTask(call.task); void get<Version[]>("/api/ai/prompts").then((v) => { setVersions(v); void openVersion(call.promptVersion!, v); }).catch(fail); }}>이 버전 보기</Button>
            {call.request || call.response ? <Button secondary selected={bodies.has(call.id)} onPress={() => setBodies((b) => { const n = new Set(b); if (n.has(call.id)) n.delete(call.id); else n.add(call.id); return n; })}>입력·출력 보기</Button> : null}</View>
            : call.request || call.response ? <View style={s.row}><Button secondary selected={bodies.has(call.id)} onPress={() => setBodies((b) => { const n = new Set(b); if (n.has(call.id)) n.delete(call.id); else n.add(call.id); return n; })}>입력·출력 보기</Button></View> : null}
          {bodies.has(call.id) ? <>{call.request ? <><Text style={s.small}>입력</Text><Text selectable style={s.pre}>{pretty(call.request).slice(0, 8000)}</Text></> : null}
            {call.response ? <><Text style={s.small}>출력</Text><Text selectable style={s.pre}>{pretty(call.response).slice(0, 8000)}</Text></> : null}</> : null}
          {!call.request && call.purgedAt ? <Text style={s.small}>본문은 보관 기간이 지나 지웠습니다.</Text> : !call.request && call.archivedKey ? <Text style={s.small}>본문은 R2에 보관되어 있습니다.</Text> : null}
        </View> : span ? <View key={"s" + span.id} style={[s.step, span.ok ? null : s.stepBad]}>
          <View style={s.stepHead}><Text style={s.bold}>{(span.kind === "retrieval" ? "지식 검색" : "도구") + " · " + span.name}</Text><Text style={s.small}>{sec(span.ms)}</Text></View>
          {span.input ? <Text style={s.small}>{JSON.stringify(span.input).slice(0, 300)}</Text> : null}
          {span.ok ? null : <Text style={[s.small, s.bad]}>{span.error || "실패"}</Text>}
        </View> : null)}
      </>;
    }
    return <View style={s.split}>
      <View style={s.side}><Box title="AI 작업 기록">
        <View style={s.row}><Button secondary={!failedOnly} selected={failedOnly} onPress={() => { setFailedOnly(!failedOnly); setTraces(null); }}>실패만</Button></View>
        {!traces ? <Text style={s.muted}>불러오는 중입니다…</Text> : !traces.length ? <Text style={s.muted}>{failedOnly ? "실패한 작업이 없습니다." : "아직 기록된 AI 작업이 없습니다. AX 대화, 장전 판단, 보고서가 AI를 부르면 여기에 쌓입니다."}</Text>
          : traces.map((x) => { const bad = x.ok === false || !!x.errors; return <View key={x.id} style={[s.item, x.id === traceId ? s.itemOn : null]}>
            <Text style={[s.pill, bad ? s.bad : s.good]}>{bad ? "실패" : "통과"}</Text>
            <Text style={s.bold} onPress={() => void openTrace(x.id)} accessibilityRole="button">{(traceName[x.name] || x.name) + (x.subject ? " · " + x.subject : "")}</Text>
            <Text style={s.small}>{when(x.startedAt) + " · " + sec(x.ms) + " · 호출 " + num(x.calls) + (x.steps ? " · 도구 " + num(x.steps) : "") + " · " + usd(x.costUsd)}</Text></View>; })}
      </Box></View>
      <View style={s.main}><Box title="상세">{detail}</Box></View>
    </View>;
  }

  function versionView() {
    if (!versions) return <Text style={s.muted}>불러오는 중입니다…</Text>;
    if (!versions.length) return <Box title="버전"><Text style={s.muted}>아직 기록된 프롬프트 버전이 없습니다. AI가 처음 호출될 때 지시문·출력 형식·도구 구성으로 버전이 자동으로 생깁니다.</Text></Box>;
    const tasks = [...new Set(versions.map((v) => v.task))];
    const list = versions.filter((v) => v.task === task);
    const cur = version !== "loading" ? version : null;
    const diff = cur?.prev && cur.prev.instructions !== cur.v.instructions ? lineDiff(cur.prev.instructions, cur.v.instructions) : [];
    const latest = latestUsed(list);
    return <>
      <View style={s.row}>{tasks.map((t) => <Button key={t} secondary={t !== task} selected={t === task} onPress={() => { setTask(t); setVersion(null); }}>{taskName[t] || t}</Button>)}</View>
      <View style={s.split}>
        <View style={s.side}><Box title={(taskName[task] || task) + " 버전"}>{list.map((v) => <View key={v.id} style={[s.item, cur?.v.id === v.id ? s.itemOn : null]}>
          <Text style={s.bold} onPress={() => void openVersion(v.id, versions)} accessibilityRole="button">{shortVersion(v.id) + (v.id === latest ? "  최근 사용" : "")}</Text>
          <Text style={s.small}>{when(v.firstSeen) + " 부터 · 호출 " + num(v.calls) + (v.errors ? " · 실패 " + num(v.errors) : "")}</Text>
          <Text style={s.small}>{"평균 " + sec(v.avgMs) + " · 입력 " + num(v.avgInputTokens) + " / 출력 " + num(v.avgOutputTokens) + " · " + usd(v.costUsd)}</Text></View>)}</Box></View>
        <View style={s.main}><Box title="버전 내용">
          {version === "loading" ? <Text style={s.muted}>불러오는 중입니다…</Text> : !cur ? <Text style={s.muted}>왼쪽에서 버전을 고르면 지시문 전문과 직전 버전과의 차이를 보여 줍니다.</Text> : <>
            <Text style={s.h}>{(taskName[cur.v.task] || cur.v.task) + " · " + shortVersion(cur.v.id)}</Text>
            <Text style={s.small}>{when(cur.v.firstSeen) + " ~ " + when(cur.v.lastSeen)}</Text>
            {cur.prev ? <>
              <Text style={s.sub}>{shortVersion(cur.prev.id) + " → " + shortVersion(cur.v.id) + " 변경"}</Text>
              <Text style={s.small}>{"지시문 " + (cur.prev.instructions === cur.v.instructions ? "같음" : "변경") + " · 출력 형식 " + (JSON.stringify(cur.prev.schema) !== JSON.stringify(cur.v.schema) ? "변경" : "같음") + " · 도구 " + (JSON.stringify(cur.prev.tools) !== JSON.stringify(cur.v.tools) ? "변경" : "같음")}</Text>
              {diff.length ? <View style={s.preBox}>{diff.map((d, i) => <Text key={i} style={[s.mono, { color: d.kind === "add" ? "#9af1d9" : "#ffb3b9" }]}>{(d.kind === "add" ? "+ " : "- ") + d.text}</Text>)}</View> : null}
            </> : <Text style={s.small}>{cur.prevMissing ? "직전 버전이 목록(최근 50개) 밖이라 비교하지 못했습니다." : "이 작업의 첫 버전입니다."}</Text>}
            {cur.v.tools.length ? <><Text style={s.sub}>{"쓸 수 있는 도구 " + cur.v.tools.length + "개"}</Text><Text style={s.mono}>{cur.v.tools.join("  ")}</Text></> : null}
            <View style={s.row}><Button secondary selected={showFull} onPress={() => setShowFull(!showFull)}>{"지시문 전문 (" + num(cur.v.instructions.length) + "자)"}</Button></View>
            {showFull ? <Text selectable style={s.pre}>{cur.v.instructions}</Text> : null}
          </>}
        </Box></View>
      </View>
    </>;
  }

  function knowledgeView() {
    if (!kb) return <Text style={s.muted}>불러오는 중입니다…</Text>;
    const byKind = new Map(kb.kinds.map((k) => [k.kind, k]));
    const total = kb.kinds.reduce((a, k) => a + k.chunks, 0), embedded = kb.kinds.reduce((a, k) => a + k.embedded, 0);
    return <>
      <View style={s.kpis}>
        {kpi("문서", num(kb.kinds.reduce((a, k) => a + k.docs, 0)) + "건", "보고서·뉴스·공시·일지·대화")}
        {kpi("조각", num(total) + "개", "임베딩 " + num(embedded) + "개")}
        {kpi("의미 검색", kb.vector ? "켜짐" : "꺼짐", kb.vector ? "pgvector · text-embedding-3-small" : "pgvector 없음 · 키워드 검색만")}
        {kpi("마지막 색인", kb.lastRun ? when(kb.lastRun.updatedAt) : "아직 없음", kb.lastRun ? "새 글 " + num(kb.lastRun.changed) + " · 임베딩 " + num(kb.lastRun.embedded) + (kb.lastRun.behind ? " · 남은 글 있음" : "") : "30분마다 실행")}
      </View>
      <Box title="색인 상태">
        <View style={[s.tr, s.th]}>{["자료", "문서", "조각", "임베딩", "가장 최근 글"].map((h) => <Text key={h} style={[s.thText, s.flex]}>{h}</Text>)}</View>
        {kbKinds.map(([k, label]) => { const x = byKind.get(k); return <View key={k} style={s.tr}>
          <Text style={[s.bold, s.flex]}>{label}</Text><Text style={[s.td, s.flex]}>{num(x?.docs)}</Text><Text style={[s.td, s.flex]}>{num(x?.chunks)}</Text><Text style={[s.td, s.flex]}>{num(x?.embedded)}</Text><Text style={[s.td, s.flex]}>{x?.latest ? when(x.latest) : "없음"}</Text></View>; })}
        <Text style={s.small}>AI는 판단 시각 이전에 앱이 알던 글만 찾습니다. 지난 판단을 재현할 때 미래 정보가 섞이지 않게 하는 규칙입니다.</Text>
      </Box>
      <Box title="검색 시험">
        <Text style={s.small}>AX의 지식 검색을 시험합니다. 의미 검색이 활성화된 경우 질문을 임베딩할 때 API 비용이 발생할 수 있습니다.</Text>
        <View style={s.row}>
          <TextInput accessibilityLabel="질문" value={query} onChangeText={setQuery} onSubmitEditing={() => void search()} placeholder="예: 반도체 업종 최근 공시" placeholderTextColor={theme.muted} style={[s.input, s.flex]} />
          <TextInput accessibilityLabel="기준 시각" value={asOf} onChangeText={setAsOf} placeholder="기준 시각 (선택) 2026-12-11 08:30" placeholderTextColor={theme.muted} style={[s.input, { width: 260 }]} />
          <Button disabled={busy} onPress={() => void search()}>찾기</Button>
        </View>
        <View style={s.row}><Text style={s.small}>자료 종류 (비우면 전체)</Text>{kbKinds.map(([k, l]) => <Button key={k} secondary={!kinds.includes(k)} selected={kinds.includes(k)} onPress={() => setKinds((v) => v.includes(k) ? v.filter((x) => x !== k) : [...v, k])}>{l}</Button>)}</View>
        {hits ? hits.length ? hits.map((h, i) => <View key={i} style={[s.step, { borderLeftColor: theme.down }]}>
          <View style={s.stepHead}><Text style={s.bold}>{"K-" + (i + 1) + " · " + h.kindLabel + " · " + h.title}</Text><Text style={s.small}>{String(h.score)}</Text></View>
          <Text style={s.small}>{when(h.knownAt) + (h.symbol ? " · " + h.symbol : "") + " · " + h.matchedBy.join("+") + " 검색"}</Text>
          <Text style={s.td}>{h.text.slice(0, 400) + (h.text.length > 400 ? "…" : "")}</Text></View>) : <Text style={s.muted}>찾은 조각이 없습니다.</Text> : null}
      </Box>
    </>;
  }

  function mcpView() {
    const endpoint = session.base.replace(/\/$/, "") + "/mcp";
    return <>
      <Box title="연결">
        <Text style={s.small}>{"tailnet 안에서만 접속됩니다 · 주소 " + endpoint}</Text>
        {created ? <View style={s.token}><Text style={s.bold}>{created.name + " 연결 토큰 · 지금 한 번만 보입니다"}</Text><Text selectable style={s.mono}>{created.token}</Text>
          <Text selectable style={s.pre}>{"claude mcp add --transport http kis-trading " + endpoint + " \\\n  --header \"Authorization: Bearer " + created.token + "\""}</Text>
          <View style={s.row}><Button secondary onPress={() => setCreated(null)}>확인했습니다</Button></View></View> : null}
        {!clients ? <Text style={s.muted}>불러오는 중입니다…</Text> : !clients.length ? <Text style={s.muted}>아직 만든 연결이 없습니다.</Text> : <>
          <View style={[s.tr, s.th]}>{["이름", "권한", "만든 날", "마지막 사용", "호출", ""].map((h, i) => <Text key={i} style={[s.thText, s.flex]}>{h}</Text>)}</View>
          {clients.map((c) => <View key={c.id} style={s.tr}><Text style={[s.bold, s.flex]}>{c.name}</Text><Text style={[s.td, s.flex]}>조회만</Text><Text style={[s.td, s.flex]}>{when(c.createdAt)}</Text>
            <Text style={[s.td, s.flex]}>{c.lastUsedAt ? when(c.lastUsedAt) : "아직 없음"}</Text><Text style={[s.td, s.flex]}>{num(c.calls)}</Text>
            <View style={s.flex}><Button secondary disabled={busy} onPress={() => void changeMcp({ revoke: c.id })}>차단</Button></View></View>)}</>}
        <View style={s.row}>
          <TextInput accessibilityLabel="새 연결 이름" value={newName} onChangeText={setNewName} maxLength={40} placeholder="새 연결 이름 · 예: 노트북 Claude Code" placeholderTextColor={theme.muted} style={[s.input, s.flex]} />
          <Button disabled={busy || !newName.trim()} onPress={() => void changeMcp({ name: newName.trim() })}>연결 만들기</Button>
        </View>
      </Box>
      <Box title="경계">
        <Text style={s.td}>• 조회만. 포트폴리오·주문·보고서 등을 조회할 수 있습니다. 오너 대화 전용 도구와 주문·설정 변경은 허용하지 않습니다.</Text>
        <Text style={s.td}>• 검색 비용. 외부 AI가 지식 검색을 요청하면 질문 임베딩에 API 비용이 발생할 수 있습니다.</Text>
        <Text style={s.td}>• 연결마다 토큰. 토큰은 만들 때 한 번만 보이고, 서버에는 해시만 남습니다. 잃어버리면 차단하고 새로 만드세요.</Text>
        <Text style={s.td}>• 속도 제한. 연결마다 분당 120회, 요청 64KB까지 받습니다.</Text>
        <Text style={s.td}>• 데이터 지도·플레이북. 외부 AI는 자료 kis://schema/entities(개체와 연결)와 kis://entity/{"{ref}"}, 프롬프트 6개(주문 경위 추적 등)도 받습니다. 데이터 지도 탭과 같은 내용입니다.</Text>
        <Text style={s.td}>• 모든 호출 기록. 외부 AI의 도구 호출은 트레이스 탭에 "외부 AI 연결"로 남습니다.</Text>
      </Box>
    </>;
  }

  // 데이터 지도: 앱 데이터 이해 계층(src/semantic)의 개체 목록. AX·외부 AI가 읽는 것과 같은 지도다.
  function datamapView() {
    const c = catalog;
    if (!c) return <Text style={s.muted}>불러오는 중입니다…</Text>;
    const label = Object.fromEntries(c.entities.map((e) => [e.kind, e.label]));
    return <>
      <Box title="기록 열기">
        <Text style={s.small}>ref 형식: 종류:id · 예 order:O-017, candidate:D-024, stock:KR:005930, strategy:3</Text>
        <View style={s.row}>
          <TextInput accessibilityLabel="ref" value={refText} onChangeText={setRefText} maxLength={100} placeholder="order:O-017" placeholderTextColor={theme.muted} style={[s.input, s.flex]} />
          <Button disabled={!refText.trim()} onPress={() => { setOpenRef(refText.trim()); setOpenSeq((n) => n + 1); }}>열기</Button>
        </View>
        {!!openRef && <LineageBox key={openSeq} session={session} start={openRef} onExpired={() => expired.current()} />}
      </Box>
      <Box title={"개체와 연결 · " + c.entities.length + "종"}>
        <View style={s.kpis}>{c.entities.map((e) => <View key={e.kind} style={[s.item, s.card, focus === e.kind && s.itemOn]}>
          <View style={s.stepHead}><Text style={s.bold}>{e.label}</Text><Text style={s.small}>{e.kind + " · " + e.table}</Text></View>
          <Text style={s.small}>{e.about}</Text>
          <Text style={s.small}>{"시각 " + e.time.column + " — " + e.time.meaning}</Text>
          {!!e.links.length && <View style={s.row}>{e.links.map((l, i) => <Button key={i} secondary onPress={() => setFocus(l.to)}>{"→ " + (label[l.to] || l.to)}</Button>)}</View>}
          <Text style={s.small}>{"읽는 도구 " + e.tools.join(", ")}</Text>
        </View>)}</View>
      </Box>
      <Box title="합성 조회">
        {c.tools.map((t) => <Text key={t.name} style={s.td}><Text style={s.bold}>{t.name}</Text>{"  " + t.description}</Text>)}
        <Text style={s.small}>{"기존 조회 도구 " + c.shapedTools.length + "개(" + c.shapedTools.join(", ") + ")의 결과 줄에는 ref와 연결이 붙어, AI가 다음 조회로 바로 이어갑니다."}</Text>
      </Box>
      <Box title="플레이북 · AX 추천 질문 · MCP 프롬프트">
        {c.playbooks.map((p) => <View key={p.name} style={s.tr}><Text style={[s.bold, s.flex]}>{p.title}</Text><Text style={[s.mono, s.flex]}>{p.name}</Text>
          <Text style={[s.td, { flex: 2 }]}>{p.description}</Text><Text style={[s.small, s.flex]}>{p.chip}</Text></View>)}
      </Box>
    </>;
  }

  function storageView() {
    const st = storage;
    if (!st) return <Text style={s.muted}>불러오는 중입니다…</Text>;
    const d = st.disk, b = st.lastBackup;
    return <>
      <View style={s.kpis}>
        {kpi("디스크 여유", d ? d.freePct + "%" : "확인 대기", d ? size(d.freeBytes) + " / " + size(d.totalBytes) + " · 15% 아래면 알림" : "서버 작업이 10분마다 확인합니다", d?.level === "critical" ? theme.up : d?.level === "low" ? theme.focus : undefined)}
        {kpi("DB 크기", d ? size(d.dbBytes) : "—", d ? "확인 " + when(d.at) : "")}
        {kpi("R2 백업", st.registered ? (b ? b.label : "첫 백업 대기") : "미등록", st.registered ? "매일 06:30 KST · " + st.keepDays + "일 보관" : "ops/Register-Credentials.ps1 -Provider R2")}
        {kpi("마지막 백업", b ? when(b.finishedAt || b.startedAt) : "없음", b ? num(b.rows) + "행 · " + size(b.bytes) + " · 파일 " + num(b.objects) + "개" : "")}
      </View>
      <Box title="최근 작업">
        {st.runs.length ? <>
          <View style={[s.tr, s.th]}>{["작업", "대상", "시작", "결과", "내용"].map((h) => <Text key={h} style={[s.thText, s.flex]}>{h}</Text>)}</View>
          {st.runs.map((r, i) => <View key={i} style={s.tr}><Text style={[s.td, s.flex]}>{({ backup: "DB 백업", prune: "오래된 백업 정리" } as Record<string, string>)[r.kind] || r.kind}</Text>
            <Text style={[s.td, s.flex]}>{r.label}</Text><Text style={[s.td, s.flex]}>{when(r.startedAt)}</Text>
            <Text style={[s.td, s.flex, r.ok === false ? s.bad : null]}>{r.ok === true ? "성공" : r.ok === false ? "실패" : "진행 중"}</Text><Text style={[s.td, s.flex]}>{r.message || (r.rows ? num(r.rows) + "행" : "")}</Text></View>)}</>
          : <Text style={s.muted}>아직 실행된 저장소 작업이 없습니다.</Text>}
        <Text style={s.small}>복원은 집 PC에서 ops/README.md의 "외부 저장소(R2) 백업과 디스크 경보" 순서를 따릅니다.</Text>
      </Box>
    </>;
  }

  return <View style={s.wrap}>
    <View style={s.row}>{tabs.map(([k, l]) => <Button key={k} secondary={tab !== k} selected={tab === k} onPress={() => { setTab(k); setError(""); }}>{l}</Button>)}</View>
    {error ? <Text accessibilityRole="alert" style={s.alert}>{error}</Text> : null}
    {tab === "versions" && <>
      <Button secondary onPress={() => { setTab("compare"); setError(""); }}>업무별 모델 비교</Button>
      <Text style={s.small}>과거 장전 판단을 재생해도 주문은 전송되지 않습니다. 모의계좌에서는 검증을 통과한 AX 조회·포트폴리오 평가서 모델을 직접 적용하고 이전 모델로 복구할 수 있습니다.</Text>
    </>}
    {tab === "overview" ? overview() : tab === "traces" ? traceView() : tab === "versions" ? versionView() : tab === "knowledge" ? knowledgeView() : tab === "mcp" ? mcpView() : tab === "datamap" ? datamapView() : tab==="storage" ? storageView() :
      <Quality key={tab+session.base+qualitySession.current.revision} session={session} tab={tab} onExpired={onExpired}/>}
  </View>;
}

const cols = [{ flex: 2.2 }, { flex: 1.4 }, { flex: 0.8 }, { flex: 0.6 }, { flex: 0.9 }, { flex: 1.6 }, { flex: 1.3 }];
const s = StyleSheet.create({
  wrap: { gap: 12 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 4 },
  kpis: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  kpi: { flexGrow: 1, flexBasis: 220, backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.border, borderRadius: 10, padding: 14, gap: 4 },
  kpiValue: { color: theme.text, fontSize: 24, fontWeight: "700" },
  split: { flexDirection: "row", flexWrap: "wrap", gap: 12, alignItems: "flex-start" },
  half: { flexGrow: 1, flexBasis: 420 },
  side: { flexGrow: 1, flexBasis: 300, maxWidth: 420 },
  main: { flexGrow: 3, flexBasis: 480 },
  flex: { flex: 1 },
  muted: { color: theme.muted, fontSize: 13 },
  small: { color: theme.muted, fontSize: 12 },
  bold: { color: theme.text, fontWeight: "700", fontSize: 14 },
  h: { color: theme.text, fontWeight: "700", fontSize: 17, marginBottom: 2 },
  sub: { color: theme.text, fontWeight: "700", fontSize: 14, marginTop: 10, marginBottom: 2 },
  td: { color: theme.text, fontSize: 13 },
  bad: { color: theme.up },
  good: { color: "#9af1d9" },
  alert: { color: theme.danger, backgroundColor: theme.alert, padding: 8, borderRadius: 6 },
  tr: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderColor: theme.border },
  th: { paddingVertical: 4 },
  thText: { color: theme.muted, fontSize: 12 },
  bars: { flexDirection: "row", alignItems: "flex-end", gap: 8, height: 190, marginTop: 8 },
  barCol: { flex: 1, alignItems: "center", justifyContent: "flex-end", gap: 4 },
  bar: { width: "70%", borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  event: { borderLeftWidth: 3, paddingLeft: 10, paddingVertical: 4, marginBottom: 6, gap: 2 },
  item: { borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 10, marginBottom: 6, gap: 3 },
  itemOn: { borderColor: theme.mint, backgroundColor: "#1b3449" },
  card: { flexGrow: 1, flexBasis: 260, backgroundColor: theme.panel },
  pill: { fontSize: 11 },
  step: { borderWidth: 1, borderColor: theme.border, borderLeftWidth: 3, borderLeftColor: theme.mint, borderRadius: 8, padding: 10, marginTop: 8, gap: 3 },
  stepBad: { borderLeftColor: theme.up },
  stepHead: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  pre: { color: theme.text, fontFamily: "Consolas", fontSize: 12, backgroundColor: theme.nav, borderWidth: 1, borderColor: theme.border, borderRadius: 6, padding: 8, marginTop: 4 },
  preBox: { backgroundColor: theme.nav, borderWidth: 1, borderColor: theme.border, borderRadius: 6, padding: 8, marginTop: 4, gap: 2 },
  mono: { color: theme.text, fontFamily: "Consolas", fontSize: 12 },
  token: { borderWidth: 1, borderColor: theme.focus, borderRadius: 8, padding: 10, marginVertical: 8, gap: 6 },
  input: { color: theme.text, borderWidth: 1, borderColor: theme.border, borderRadius: 5, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: theme.nav, minWidth: 200 },
});
