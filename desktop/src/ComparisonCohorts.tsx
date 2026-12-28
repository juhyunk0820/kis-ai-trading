import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet, Text, TextInput, View } from "react-native";
import { cohortPath, cohortResults, cohortTitle, freezeRequest, kindLabel, splitLabel, verifyCohort, versionResults,
  type Axis, type Cohort, type CohortDetail, type CohortList, type Horizon, type Judgment, type Performance, type Revision, type Split } from "./comparison-cohorts";
import { pct } from "./evaluation-text";
import { traceClaims, traceQuery, type TraceRow } from "./comparison-trace";
import { graphEndpoint, groups as claimGroups, type Answer } from "./graph-text";
import { HttpError, request, type Session } from "./connection";
import { Box, Button } from "./controls";
import { when } from "./ontology-text";
import { theme } from "./theme";

function Summary({ item }: { item:Cohort }) {
  return <View style={s.description}>
    <Text style={s.body}>{cohortTitle(item)}</Text>
    <Text style={s.note}>원본 확인 {item.verified}/{item.expected}회 · 고정 {when(item.frozenAt)}</Text>
  </View>;
}

function Paged<T>({ items, size = 10, renderItem }: { items:T[]; size?:number; renderItem:(item:T)=>React.ReactElement }) {
  const [start,setStart] = useState(0);
  const end = Math.min(items.length,start+size);
  if (!items.length) return <Text style={s.note}>해당 기록이 없습니다.</Text>;
  return <>
    {items.length > size && <View style={s.row}>
      <Text style={s.note}>{start+1}–{end} / {items.length}건</Text>
      <Button secondary disabled={!start} onPress={() => setStart(start-size)}>이전</Button>
      <Button secondary disabled={end === items.length} onPress={() => setStart(end)}>다음</Button>
    </View>}
    {items.slice(start,end).map(renderItem)}
  </>;
}

function Groups({ groups }: { groups:Performance["groups"] }) {
  return <>
    <View style={s.row}>
      {groups.map(g => <View key={g.kind} style={s.group}>
        <Text style={s.em}>{kindLabel(g.kind)}</Text>
        <Text style={s.body}>평균 {pct(g.stockPct)} · {g.stockCount}/{g.total}건</Text>
        <Text style={s.body}>지수 대비 {pct(g.relativePct,true)} · {g.paired}/{g.total}건</Text>
      </View>)}
    </View>
    {!groups.length && <Text style={s.warn}>아직 이 기간의 성과 집계가 없습니다.</Text>}
  </>;
}

function Versions({ data, horizon }: { data:Performance; horizon:Horizon }) {
  const [axis,setAxis] = useState<Axis>("model");
  const [split,setSplit] = useState<Split>(data.breakdowns?.find(v => v.axis === "model")?.split ?? "review");
  const items = versionResults(data.breakdowns,axis,split,horizon);
  return <>
    <Text style={s.warn}>시간순으로 나눈 관찰값입니다. 모델과 설정마다 시장 상황과 표본 수가 달라 동일 시점 A/B 실험처럼 우열을 판단할 수 없습니다.</Text>
    <View style={s.row}>
      <Text style={s.body}>비교 기준</Text>
      {(["model","prompt","strategy"] as const).map(a => <Button key={a} secondary={axis !== a} selected={axis === a}
        onPress={() => setAxis(a)}>{{model:"모델",prompt:"프롬프트",strategy:"전략"}[a]}</Button>)}
    </View>
    <View style={s.row}>
      <Text style={s.body}>기간 구분</Text>
      {(["review","holdout","pending"] as const).map(k => <Button key={k} selected={k === split} secondary={k !== split}
        onPress={() => setSplit(k)}>{k === "pending" ? "구분 보류" : splitLabel(k)}</Button>)}
    </View>
    <Text style={s.note}>앞선 회차는 검토, 뒤의 회차는 검증에 사용합니다. 회차가 부족할 때는 구분을 보류합니다.</Text>
    <Paged key={[axis,split,horizon].join("/")} items={items} size={3} renderItem={v => <View key={v.key} style={s.entry}>
      <View style={s.row}>
        <Text selectable style={s.em}>{v.label}</Text>
        <Text style={s.note}>{v.split === "pending" ? "구분 보류" : splitLabel(v.split)} · {v.sessions}회차</Text>
      </View>
      <Groups groups={v.groups} />
    </View>} />
  </>;
}

type Access = { session:Session; onExpired:(message:string)=>void };
type Evidence = { row:TraceRow; session:Session; detail:CohortDetail; claims?:ReturnType<typeof traceClaims>; error?:string };
const traceIdentity = (row:TraceRow) => row.marker + ":" + ("ref" in row ? row.ref : "market-" + row.side);
function useTrace({session,onExpired,detail}:Access & {detail:CohortDetail}) {
  const [shown,setShown] = useState<Evidence>();
  const generation = useRef(0);
  function close() { generation.current++; setShown(undefined); }
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(close,300000);
    const listener = AppState.addEventListener("change",state => { if (state !== "active") close(); });
    return () => { clearTimeout(timer); listener.remove(); };
  }, [shown]);
  useEffect(() => () => { generation.current++; }, [session,detail]);
  async function open(row:TraceRow) {
    const mine = ++generation.current;
    const current = {row,session,detail};
    setShown(current);
    try {
      const query = traceQuery(detail,row);
      const result = await request<Answer>(session.base,graphEndpoint,session.token,query);
      if (mine !== generation.current) return;
      setShown({...current,claims:traceClaims(query,result)});
    } catch (err) {
      if (mine !== generation.current) return;
      if (err instanceof HttpError && err.status === 401) return onExpired(err.message);
      setShown({...current,error:err instanceof Error ? err.message : "근거를 확인하지 못했습니다."});
    }
  }
  // A row belongs to exactly one visible page and one result revision.
  return (row:TraceRow) => !shown || shown.session !== session || shown.detail !== detail ||
      traceIdentity(shown.row) !== traceIdentity(row) ?
    <Button secondary onPress={() => void open(row)}>판단 근거</Button> :
    <View style={s.trace}>
      <View style={s.row}>
        <Button secondary onPress={close}>근거 닫기</Button>
        <Text style={s.note}>읽기 전용 · {when(detail.performance?.asOf)} · 외부 모델 호출 없음</Text>
      </View>
      {shown.error ? <Text style={s.warn} accessibilityRole="alert">{shown.error}</Text> :
        !shown.claims ? <Text style={s.note}>판단 근거를 확인하고 있습니다.</Text> :
        shown.claims.map(c => <View key={c.id} style={s.entry}>
          <Text style={c.group === "limit" ? s.warn : s.em}>{claimGroups[c.group]}</Text>
          <Text style={s.body}>{c.text}</Text>
          {c.paths.map((path,i) => <Text key={i} selectable style={s.note}>{path.map(k =>
            k.startsWith("result:") ? k.slice(0,19) + "…" : k).join(" → ")}</Text>)}
        </View>)}
    </View>;
}

function Outcomes({ data, horizon, trace }: { data:Performance; horizon:Horizon; trace:ReturnType<typeof useTrace> }) {
  const [kind,setKind] = useState<Judgment>();
  const {groups,rows} = useMemo(() => cohortResults(data,horizon,kind),[data,horizon,kind]);
  return <>
    <Groups groups={groups} />
    <View style={s.row}>
      <Button secondary={!!kind} selected={!kind} onPress={() => setKind(undefined)}>전체 종목</Button>
      {(["buy","sell","hold","unselected"] as const).map(k => <Button key={k}
        selected={kind === k} secondary={kind !== k} onPress={() => setKind(k)}>{kindLabel(k)}</Button>)}
    </View>
    <Text style={s.note}>이 필터는 아래 종목 목록에만 적용됩니다. 명시한 종목 보류와 미선정을 구분합니다.</Text>
    <Paged key={horizon + "/" + kind} items={rows} renderItem={r => <View key={r.marker + "/" + r.ref} style={s.entry}>
      <View style={s.row}>
        <Text style={s.em}>{r.symbol} · {kindLabel(r.kind)}</Text>
        <Text style={s.note}>{r.day} → {r.level?.day ?? "종가일 미확인"} · {r.ref}</Text>
      </View>
      <Text style={s.body}>종목 {pct(r.level?.stockPct ?? null)} · {r.benchmark} {pct(r.level?.benchmarkPct ?? null)} · 지수 대비 {pct(r.level?.relativePct ?? null,true)}</Text>
      {(!r.level || !!r.level.reason) && <Text style={s.warn}>{r.level?.reason || "해당 기간 자료 대기"}</Text>}
      {trace(r)}
    </View>} />
  </>;
}

function Sessions({ detail, saved, onRevision, session, onExpired }: Access & { detail:CohortDetail; saved:boolean; onRevision:(r:Revision)=>void }) {
  const p = detail.performance;
  const trace = useTrace({session,onExpired,detail});
  const [showHistory,setShowHistory] = useState(false);
  const [section,setSection] = useState<"stocks" | "versions" | "market" | "sessions">(p ? "stocks" : "sessions");
  const [horizon,setHorizon] = useState<Horizon>(5);
  return <>
    <Summary item={detail.cohort} />
    <Text selectable style={s.note}>고정판 지문 · {detail.cohort.digest}</Text>
    <Text style={s.note}>{detail.note}</Text>
    {detail.revisions?.length ? <>
      <Button secondary selected={showHistory} onPress={() => setShowHistory(!showHistory)}>
        {showHistory ? "저장 이력 접기" : "저장한 성과판 " + detail.revisions.length + "개 보기"}
      </Button>
      {showHistory && <Paged items={detail.revisions} size={4} renderItem={r =>
        <View key={r.digest} style={s.row}>
          <Text style={s.body}>{when(r.asOf)}</Text>
          <Text style={s.note}>지문 {r.digest.slice(0,12)}</Text>
          <Button secondary disabled={saved && r.digest === p?.digest} onPress={() => onRevision(r)}>
            {saved && r.digest === p?.digest ? "선택한 성과판" : "이 시점 열기"}
          </Button>
        </View>} />}
    </> : <Text style={s.warn}>조회할 수 있는 저장 성과판이 없습니다. 현재 조회로 새 판이 저장되지는 않습니다.</Text>}
    {p ? <>
      <Text style={saved ? s.warn : s.em}>{saved ? "과거 성과판 · 회차별 이용 가능 여부는 현재 기준" : "현재 조회 · 읽기 전용"}</Text>
      <Text selectable style={s.note}>평가 {when(p.asOf)} · 성과판 지문 {p.digest}</Text>
      <View style={s.row}>
        <Button selected={section === "stocks"} secondary={section !== "stocks"} onPress={() => setSection("stocks")}>종목 성과</Button>
        {p.breakdowns && <Button selected={section === "versions"} secondary={section !== "versions"} onPress={() => setSection("versions")}>버전별 비교</Button>}
        <Button selected={section === "market"} secondary={section !== "market"} onPress={() => setSection("market")}>시장 보류</Button>
        <Button selected={section === "sessions"} secondary={section !== "sessions"} onPress={() => setSection("sessions")}>회차별 표본</Button>
      </View>
    </> : <Text style={s.note}>성과 자료 대기 중입니다. 고정된 회차와 표본을 표시합니다.</Text>}
    {(section === "stocks" || section === "versions") && p && <>
      <View style={s.row}>
        {([1,5,20] as const).map(h => <Button key={h} selected={h === horizon} secondary={h !== horizon}
          onPress={() => setHorizon(h)}>{h + "거래일"}</Button>)}
      </View>
      <Text style={s.note}>판단일 시가부터 선택한 거래일 종가까지의 종목 수익률을 단순 평균합니다. 매도도 등락 부호를 유지합니다. 지수 대비는 종목 수익률에서 같은 기간 지수 수익률을 뺀 값입니다.</Text>
      <Text style={s.note}>각 항목은 유효 표본 수 / 전체 표본 수입니다. 실제 주문 체결 손익은 판단 추적에서 확인하세요.</Text>
      {section === "stocks" ? <Outcomes data={p} horizon={horizon} trace={trace} /> : <Versions data={p} horizon={horizon} />}
    </>}
    {section === "market" && p && <>
      <Text style={s.note}>시장 보류 {p.marketHolds.length}건 · 시장 전체에 대한 방향별 보류이며 종목 수익률 표본에서 제외합니다.</Text>
      <Paged items={p.marketHolds} renderItem={h => <View key={h.marker + "/" + h.side} style={s.entry}>
        <Text style={s.em}>{h.day} · {kindLabel(h.side)} 보류</Text>
        <Text style={s.body}>{h.reason || "보류 사유 미확인"}</Text>
        {trace(h)}
      </View>} />
    </>}
    {section === "sessions" && <>
      <Text style={s.body}>검토·검증 구분은 고정 당시 기준입니다. 이후 자료 확인이 어려운 회차는 사유를 표시합니다.</Text>
      <Paged items={detail.sessions} renderItem={row => <View key={row.marker} style={s.entry}>
        <View style={s.row}>
          <Text style={s.body}>{row.day}</Text>
          <Text style={row.split === "pending" ? s.warn : s.em}>{splitLabel(row.split)}</Text>
          <Text style={s.body}>표본 {row.count}건</Text>
          {!row.eligible && <Text style={s.warn}>비교 제외</Text>}
          {row.archived && <Text style={s.note}>원문 보관 처리</Text>}
          <Text selectable style={s.note}>{row.marker}</Text>
        </View>
        {!!row.reason && <Text style={s.warn}>{row.reason}</Text>}
      </View>} />
    </>}
  </>;
}

type Props = Access & { mode:"fixture" | "paper"; initialMarket?:Cohort["market"] };
export function ComparisonCohorts({ session, mode, initialMarket, onExpired }:Props) {
  const [market,setMarket] = useState<Cohort["market"]>(initialMarket ?? "KR");
  const [from,setFrom] = useState(""), [to,setTo] = useState("");
  const [list,setList] = useState<CohortList | null>(null);
  const [detail,setDetail] = useState<CohortDetail | null>(null);
  const [selected,setSelected] = useState<Cohort | null>(null);
  const [saved,setSaved] = useState(false);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const generation = useRef(0), active = useRef(false);

  // An explicit button action is the sole POST path. Reads cannot re-freeze a set.
  async function load(action:"list" | "freeze" | Cohort, revision?:Revision) {
    if (active.current) return;
    active.current = true;
    const id = ++generation.current;
    setBusy(true); setError(""); setDetail(null);
    setSelected(typeof action === "string" ? null : action);
    try {
      if (action === "list") {
        const result = await request<CohortList>(session.base,cohortPath(),session.token);
        if (id !== generation.current) return;
        if (!Array.isArray(result?.items)) throw Error("비교 집단 목록을 확인할 수 없습니다.");
        setList(result);
      } else {
        const payload = action === "freeze" ? freezeRequest(market,from,to) : undefined;
        const path = action === "freeze" ? cohortPath() : cohortPath(action.id,revision?.digest);
        const result = await request<CohortDetail>(session.base,path,session.token,payload);
        if (id !== generation.current) return;
        const item = result?.cohort;
        if (!item || !Array.isArray(result.sessions) ||
            (payload && (item.market !== payload.market || item.from !== payload.from || item.to !== payload.to)))
          throw Error("요청한 집단과 고정판이 일치하지 않습니다. 목록을 다시 조회하세요.");
        if (action !== "freeze") verifyCohort(action,result,revision);
        setSelected(item);
        setSaved(!!revision);
        setDetail(result);
      }
    } catch (e) {
      if (id !== generation.current) return;
      if (e instanceof HttpError && e.status === 401) return onExpired(e.message);
      const message = e instanceof Error ? e.message : "비교 집단을 확인할 수 없습니다.";
      setError(revision ? "과거 성과판을 열지 못했습니다. " + message : message);
    } finally {
      if (id === generation.current) { active.current = false; setBusy(false); }
    }
  }
  useEffect(() => {
    setList(null);
    void load("list");
    return () => { generation.current++; active.current = false; };
  }, [session,mode]);

  return <Box title={"장기 비교 · " + (mode === "fixture" ? "합성 자료" : "모의계좌")}>
    <View style={s.row}>
      <Button secondary disabled={busy} onPress={() => void load("list")}>{selected ? "목록으로" : "목록 새로고침"}</Button>
      {selected && <Button secondary disabled={busy} onPress={() => void load(selected)}>현재 성과 다시 조회</Button>}
      {busy && <Text accessibilityLiveRegion="polite" style={s.note}>비교 집단을 확인하고 있습니다.</Text>}
    </View>
    {!!error && <Text accessibilityRole="alert" style={s.warn}>{error}</Text>}
    {detail ? <Sessions session={session} onExpired={onExpired} detail={detail} saved={saved}
      onRevision={r => void load(detail.cohort,r)} /> : selected ? null : <>
      <Text style={s.body}>자동 집단은 20거래일 단위입니다. 직접 고정하려면 해당 시장에서 거래가 끝난 날짜를 입력하세요.</Text>
      <View style={s.row}>
        {(["KR","US"] as const).map(m =>
          <Button key={m} selected={market === m} secondary={market !== m} disabled={busy}
            onPress={() => setMarket(m)}>{m === "KR" ? "국내" : "미국"}</Button>)}
        <View style={s.field}>
          <Text style={s.note}>시작일</Text>
          <TextInput accessibilityLabel="시작일" placeholder="YYYY-MM-DD" placeholderTextColor={theme.muted}
            style={s.input} editable={!busy} value={from} onChangeText={setFrom} />
        </View>
        <View style={s.field}>
          <Text style={s.note}>종료일</Text>
          <TextInput accessibilityLabel="종료일" placeholder="YYYY-MM-DD" placeholderTextColor={theme.muted}
            style={s.input} editable={!busy} value={to} onChangeText={setTo} />
        </View>
        <Button disabled={busy || !from.trim() || !to.trim()} onPress={() => void load("freeze")}>선택 기간 고정</Button>
      </View>
      {list && <>
        <Text style={s.note}>{list.note}</Text>
        <Text style={s.em}>고정한 집단 · {list.items.length}개</Text>
        {!list.items.length && <Text style={s.note}>아직 고정한 비교 집단이 없습니다.</Text>}
        {list.items.map(item => <View style={[s.entry,s.row]} key={item.id}>
          <Summary item={item} />
          <Button secondary disabled={busy} onPress={() => void load(item)}>회차 보기</Button>
        </View>)}
      </>}
    </>}
  </Box>;
}

const s = StyleSheet.create({
  row:{ flexDirection:"row", alignItems:"center", flexWrap:"wrap", columnGap:10, rowGap:7 },
  description:{ flexGrow:1, gap:4 },
  field:{ gap:3, flexBasis:135, flexGrow:1 },
  group:{ gap:4, flexBasis:220, flexGrow:1, backgroundColor:theme.panel2, borderRadius:6, padding:10 },
  trace:{ gap:6, backgroundColor:theme.panel2, borderRadius:6, padding:12 },
  entry:{ gap:6, borderTopWidth:1, borderColor:theme.border, paddingVertical:9 },
  input:{ color:theme.text, backgroundColor:theme.field, borderWidth:1, borderColor:theme.fieldBorder,
    borderRadius:5, paddingHorizontal:10, paddingVertical:7, minHeight:36 },
  body:{ color:theme.text, fontSize:14, lineHeight:21 },
  note:{ color:theme.muted, fontSize:13, lineHeight:19 },
  warn:{ color:theme.focus, fontSize:14, lineHeight:20 },
  em:{ color:theme.mint, fontSize:15, fontWeight:"700" },
});
