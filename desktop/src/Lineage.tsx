// 경위 서랍과 기록 열기 (Windows). 웹 web/lineage.js와 같은 내용: 주문 경위(시그널 → 전략 → 의도 → 후보 → 제안 → 주문 → 일지 → 결과),
// 그때 자료로 보기(판단 재현), 종목·전략 한눈에, 기록 한 건과 연결. 안의 ref를 누르면 그 기록으로 이어 가고, "뒤로"로 돌아온다.
import { theme } from "./theme";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Button } from "./controls";
import { HttpError, request, type Session } from "./connection";
import { counts, kindName, outcomeText, pathKinds, refKind, refPath, replayKinds, signed, stamp, stepTone } from "./lineage-text";

type Step = { at: string | null; step: string; ref: string; summary: string };
type Lineage = { found?: false; note?: string; status: string; strategy: { ref: string; name: string } | null; stock: string | null; steps: Step[];
  outcomes: { horizonDays: number; returnPct: number }[] };
type Item = { ref: string; title?: string; day?: string; severity?: string | null; name?: string; side?: string; barDay?: string; kind?: string; status?: string };
type Replay = { found?: false; note?: string; decision: { at: string };
  knownThen: { closes: { day: string; close: number }[]; disclosures: Item[]; news: Item[]; reports: Item[]; scorecard: { day: string; status: string } | null };
  learnedLater: { closes: { day: string; close: number }[]; outcomes: { horizon: number; returnPct: number }[]; order: { status: string; filled: number; quantity: number } | null } };
type Symbol360 = { name: string; summary: string; quote: { price: number; currency: string; asOf: string } | null; signals: Item[]; intents: Item[]; candidates: Item[]; orders: Item[]; disclosures: Item[]; events: Item[] };
type Strategy360 = { found?: false; note?: string; name: string; status: string; pausedReason: string | null; backtest: { grade: string; symbol: string; version: number } | null;
  allocation: { mode: string; budgetPct: number } | null; scorecard: { day: string; status: string } | null; last30d: { signals: { status: string; n: number }[]; intents: { status: string; n: number }[] };
  orders: { status: string; n: number }[]; outcomes: { horizon: number; avgReturnPct: number; winPct: number }[]; recentSignals: Item[] };
type Entity = { found?: false; note?: string; time?: { meaning: string; value: string | null }; data?: Record<string, unknown>; links?: { ref: string; about: string }[] };

function RefChip({ refId, label, onOpen }: { refId: string; label?: string; onOpen: (ref: string) => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={(label || refId) + " 열기"} onPress={() => onOpen(refId)} style={({ pressed }) => [s.chip, pressed && s.chipPressed]}>
    <Text style={s.chipText}>{label || refId}</Text>
  </Pressable>;
}
const Chips = ({ items, onOpen, label }: { items: Item[]; onOpen: (ref: string) => void; label?: (x: Item) => string }) =>
  items.length ? <View style={s.chips}>{items.map((x) => <RefChip key={x.ref} refId={x.ref} label={label ? label(x) : x.title || x.ref} onOpen={onOpen} />)}</View> : <Text style={s.meta}>없음</Text>;
const H = ({ children }: { children: string }) => <Text style={s.h4}>{children}</Text>;
const Line = ({ left, right }: { left: string; right: string }) => <View style={s.line}><Text style={s.meta}>{left}</Text><Text selectable style={s.text}>{right}</Text></View>;

/** Shows one ref. Starts at `start`; refs inside open in place, with a back button. `inline` hides the title row (inside an order box). */
export function LineageBox({ session, start, onExpired, inline = false }: { session: Session; start: string; onExpired?: () => void; inline?: boolean }) {
  const [stack, setStack] = useState<{ ref: string; mode: "path" | "replay" }[]>([{ ref: start, mode: "path" }]);
  // 응답은 요청한 ref·모드와 함께 둔다. 모드를 바꾼 직후 이전 모드의 응답이 다른 화면으로 그려지지 않게 한다.
  const [loaded, setLoaded] = useState<{ key: string; data: unknown } | null>(null), [error, setError] = useState("");
  const gen = useRef(0);
  useEffect(() => { setStack([{ ref: start, mode: "path" }]); }, [start]);
  const top = stack[stack.length - 1];
  const want = session.base + " " + session.token + " " + top.mode + " " + top.ref;
  const data = loaded && loaded.key === want ? loaded.data : null;
  useEffect(() => {
    const mine = ++gen.current;
    setError("");
    request<unknown>(session.base, refPath(top.ref, top.mode), session.token)
      .then((d) => { if (mine === gen.current) setLoaded({ key: want, data: d }); })
      .catch((e) => { if (mine !== gen.current) return; if (e instanceof HttpError && e.status === 401) onExpired?.(); setError(e instanceof Error ? e.message : "불러오지 못했습니다."); });
  }, [session.base, session.token, top.ref, top.mode]);
  const open = (ref: string) => setStack((x) => [...x, { ref, mode: "path" }]);
  const kind = refKind(top.ref);
  const title = (top.mode === "replay" ? "그때 자료로 보기" : pathKinds.includes(kind) ? "경위" : kindName[kind] || "기록") + " · " + top.ref;
  return <View style={s.wrap} accessibilityLabel={title}>
    {(!inline || stack.length > 1) && <View style={s.head}>
      {stack.length > 1 && <Button secondary onPress={() => setStack((x) => x.slice(0, -1))}>뒤로</Button>}
      <Text style={s.title} numberOfLines={1}>{title}</Text>
    </View>}
    {replayKinds.includes(kind) && <View style={s.chips}>
      <Button secondary={top.mode !== "path"} selected={top.mode === "path"} onPress={() => setStack((x) => [...x.slice(0, -1), { ref: top.ref, mode: "path" }])}>경위</Button>
      <Button secondary={top.mode !== "replay"} selected={top.mode === "replay"} onPress={() => setStack((x) => [...x.slice(0, -1), { ref: top.ref, mode: "replay" }])}>그때 자료로 보기</Button>
    </View>}
    {!!error && <Text style={s.error}>{error}</Text>}
    {!data && !error && <Text style={s.meta}>불러오는 중입니다…</Text>}
    {!!data && (top.mode === "replay" ? <ReplayView r={data as Replay} onOpen={open} /> : pathKinds.includes(kind) ? <PathView l={data as Lineage} onOpen={open} />
      : kind === "stock" ? <SymbolView v={data as Symbol360} onOpen={open} /> : kind === "strategy" ? <StrategyView v={data as Strategy360} onOpen={open} />
      : <EntityView v={data as Entity} onOpen={open} />)}
  </View>;
}

function PathView({ l, onOpen }: { l: Lineage; onOpen: (ref: string) => void }) {
  if (l.found === false) return <Text style={s.meta}>{l.note}</Text>;
  return <View style={s.gap}>
    <View style={s.chips}><Text style={s.status}>지금 상태 </Text><Text selectable style={s.text}>{l.status}</Text>
      {l.strategy && <RefChip refId={l.strategy.ref} label={"전략 " + l.strategy.name} onOpen={onOpen} />}
      {l.stock && <RefChip refId={l.stock} label="종목 한눈에" onOpen={onOpen} />}</View>
    <View style={s.timeline}>
      {l.steps.map((x, i) => <View key={i} style={s.step}>
        <View style={[s.dot, stepTone(x.step) === "event" ? s.dotEvent : stepTone(x.step) === "journal" ? s.dotJournal : null]} />
        <View style={s.stepHead}><Text style={s.stepTitle}>{x.step}</Text><Text style={s.meta}>{stamp(x.at)}</Text></View>
        {!!x.summary && <Text selectable style={s.meta}>{x.summary}</Text>}
        <View style={s.chips}><RefChip refId={x.ref} onOpen={onOpen} /></View>
      </View>)}
    </View>
    {!!l.outcomes.length && <Line left="시그널 결과" right={outcomeText(l.outcomes)} />}
  </View>;
}
function ReplayView({ r, onOpen }: { r: Replay; onOpen: (ref: string) => void }) {
  if (r.found === false) return <Text style={s.meta}>{r.note}</Text>;
  const k = r.knownThen, a = r.learnedLater;
  const closes = (c: { day: string; close: number }[]) => c.length ? c.map((x) => x.day + " 종가 " + x.close.toLocaleString("ko-KR")).join("\n") : "없음";
  return <View style={s.replay}>
    <View style={s.side}>
      <Text style={s.stepTitle}>그때 알던 자료</Text><Text style={s.meta}>{stamp(r.decision.at)} 판단 이전 기록만</Text>
      <H>일봉</H><Text selectable style={s.meta}>{closes(k.closes)}</Text>
      <H>공시</H><Chips items={k.disclosures} onOpen={onOpen} label={(d) => d.day + " " + d.title + (d.severity === "block" ? " · 자동매매 제외" : d.severity === "caution" ? " · 주의" : "")} />
      <H>뉴스·자료</H><Chips items={k.news} onOpen={onOpen} />
      <H>보고서</H><Chips items={k.reports} onOpen={onOpen} />
      {k.scorecard && <Text style={s.meta}>전략 성적표 {k.scorecard.day} · {k.scorecard.status}</Text>}
    </View>
    <View style={[s.side, s.later]}>
      <Text style={s.stepTitle}>나중에 안 것</Text><Text style={s.meta}>판단 뒤에 생긴 자료 · 그때 근거가 될 수 없습니다</Text>
      <H>이후 일봉</H><Text selectable style={s.meta}>{closes(a.closes)}</Text>
      <H>시그널 결과</H><Text style={s.meta}>{a.outcomes.length ? a.outcomes.map((o) => o.horizon + "거래일 뒤 " + signed(o.returnPct)).join(" · ") : "없음"}</Text>
      {a.order && <Text style={s.meta}>주문 {a.order.status} · 체결 {a.order.filled}/{a.order.quantity}주</Text>}
    </View>
  </View>;
}
function SymbolView({ v, onOpen }: { v: Symbol360; onOpen: (ref: string) => void }) {
  return <View style={s.gap}>
    <View style={s.chips}><Text style={s.status}>{v.name} </Text><Text selectable style={s.text}>{v.summary}</Text></View>
    {v.quote && <Line left={"시세 · " + stamp(v.quote.asOf)} right={v.quote.price.toLocaleString("ko-KR") + " " + v.quote.currency} />}
    <H>최근 시그널</H><Chips items={v.signals} onOpen={onOpen} /><H>진행 중 의도</H><Chips items={v.intents} onOpen={onOpen} />
    <H>주문 안 된 후보</H><Chips items={v.candidates} onOpen={onOpen} /><H>주문</H><Chips items={v.orders} onOpen={onOpen} />
    <H>공시</H><Chips items={v.disclosures} onOpen={onOpen} /><H>알림</H><Chips items={v.events} onOpen={onOpen} />
  </View>;
}
function StrategyView({ v, onOpen }: { v: Strategy360; onOpen: (ref: string) => void }) {
  if (v.found === false) return <Text style={s.meta}>{v.note}</Text>;
  return <View style={s.gap}>
    <View style={s.chips}><Text style={s.status}>{v.name} </Text><Text style={s.text}>{v.status}{v.pausedReason ? " · " + v.pausedReason : ""}</Text></View>
    <Line left="백테스트" right={v.backtest ? v.backtest.grade + " 등급 · " + v.backtest.symbol + " v" + v.backtest.version : "없음"} />
    <Line left="채택 예산" right={v.allocation ? (v.allocation.mode === "auto" ? "자동 실행 " : "알림 ") + v.allocation.budgetPct + "%" : "채택 전"} />
    <Line left="성적표" right={v.scorecard ? v.scorecard.day + " · " + v.scorecard.status : "없음"} />
    <Line left="30일 시그널" right={counts(v.last30d.signals)} /><Line left="30일 의도" right={counts(v.last30d.intents)} /><Line left="주문" right={counts(v.orders)} />
    <Line left="시그널 결과" right={v.outcomes.length ? v.outcomes.map((o) => o.horizon + "일 " + o.avgReturnPct + "% (" + o.winPct + "%↑)").join(" · ") : "없음"} />
    <Text style={s.meta}>{v.note}</Text>
    <Chips items={v.recentSignals} onOpen={onOpen} label={(x) => x.barDay + " " + x.name + " " + x.side} />
  </View>;
}
function EntityView({ v, onOpen }: { v: Entity; onOpen: (ref: string) => void }) {
  if (v.found === false) return <Text style={s.meta}>{v.note}</Text>;
  const rows = Object.entries(v.data ?? {}).filter(([, x]) => x !== null && x !== "" && !(Array.isArray(x) && !x.length)).slice(0, 24);
  return <View style={s.gap}>
    {!!v.time?.meaning && <Text style={s.meta}>{v.time.meaning} · {stamp(v.time.value)}</Text>}
    {rows.map(([k, x]) => <Line key={k} left={k} right={typeof x === "object" ? JSON.stringify(x).slice(0, 300) : String(x)} />)}
    {!!v.links?.length && <><H>이어진 기록</H><View style={s.chips}>{v.links.map((l) => <RefChip key={l.ref + l.about} refId={l.ref} label={l.about + " · " + l.ref} onOpen={onOpen} />)}</View></>}
  </View>;
}

const s = StyleSheet.create({
  wrap: { gap: 8 }, gap: { gap: 6 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: theme.text, fontWeight: "700", fontSize: 15, flexShrink: 1 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  chip: { borderWidth: 1, borderColor: theme.buttonBorder, backgroundColor: theme.field, borderRadius: 5, paddingHorizontal: 8, paddingVertical: 3 },
  chipPressed: { backgroundColor: theme.selected }, chipText: { color: theme.mint, fontSize: 12 },
  status: { color: theme.mint, fontWeight: "700" }, text: { color: theme.text, flexShrink: 1 },
  meta: { color: theme.muted, fontSize: 12, lineHeight: 18 }, error: { color: theme.danger },
  h4: { color: theme.muted, fontSize: 12, fontWeight: "700", marginTop: 6 },
  line: { flexDirection: "row", justifyContent: "space-between", gap: 10, paddingVertical: 3, borderBottomWidth: 1, borderBottomColor: theme.border },
  timeline: { borderLeftWidth: 2, borderLeftColor: theme.border, marginLeft: 6, paddingLeft: 14, gap: 10 },
  step: { gap: 2 },
  dot: { position: "absolute", left: -21, top: 4, width: 10, height: 10, borderRadius: 5, backgroundColor: theme.mint, borderWidth: 2, borderColor: theme.panel },
  dotEvent: { backgroundColor: theme.focus }, dotJournal: { backgroundColor: theme.muted },
  stepHead: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  stepTitle: { color: theme.text, fontWeight: "700" },
  replay: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  side: { flex: 1, minWidth: 240, borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 10, gap: 3 },
  later: { borderStyle: "dashed" },
});
