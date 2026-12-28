import { theme } from "./theme";
import {useApprovalReady,approvalWait} from "./ApprovalGate";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View, type TextStyle } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Session } from "./connection";
import { adoptInput, allocationLine, buyLines, everyNames, scheduleUnit, withScheduleSize, modeNames, sellLines, type Allocation, filterLibrary, gradeFilters, isLowGrade, kindFilters, nextNames, pct, recommendLine, sample, type Next, type Recommend, type Rules } from "./strategy-lab-text";
import { parseSymbols } from "./signals-text";
import { compareRows, decisionLine, pathColumns, proposalNames, proposalRows, proposalTitle, scoreKpis, scoreNames, type Proposal, type ScoreCard, type ScoreStatus } from "./scorecard-text";

// 전략 만들기 and 전략 보관함, matching web/lab.js. The server engine computes every number.
type Draft = { id?: string; version?: number; saved?: string; name: string; rules: Rules; prompt: string; questions: string[]; model?: string; status?: string; signalSymbols?: string[];
  scorecards?: ScoreCard[]; pausedReason?: string | null; proposals?: Proposal[]; allocation?: Allocation | null };
type Check = { label: string; state: "pass" | "warn" | "fail"; detail: string };
type Run = {
  id: string; symbol: string; name: string; market: "KR" | "US"; version: number; from: string; to: string; bars: number;
  metrics: Record<string, number | null>; grade: { letter: string; score: number; checks: Check[]; split: string };
  equity: { day: string; equity: number; hold: number }[];
  trades: { entryDay: string; entryPrice: number; exitDay: string; exitPrice: number; returnPct: number; reason: string }[];
  others: { symbol: string; name: string; totalReturnPct: number; buyHoldPct: number; trades: number }[];
  monteCarlo: { returnPct: { p5: number; p50: number; p95: number }; lossProbabilityPct: number } | null;
  assumptions: { capital: number; costs: { buyPct: number; sellPct: number; sellTaxPct: number; slippagePct: number }; schedule?: string | null };
  explanation?: { verdict: string; tone: "good" | "mixed" | "weak"; points: string[]; cautions: string[]; next?: Next };
  aiCommentary?: AiCommentary | null;
};
type AiCommentary = { summary: string; strengths: string[]; weaknesses: string[]; tryNext: string[]; model: string; createdAt: string };
type Item = { id: string; name: string; market: "KR" | "US"; status: string; pinned: boolean; version: number; runId: string | null; grade: string | null;
  scoreStatus?: ScoreStatus | null; pausedReason?: string | null; pendingProposals?: number; kind?: "recommended" | "mine"; recommend?: Recommend | null; next?: Next; allocation?: Allocation | null;
  summary: { name?: string; totalReturnPct: number; maxDrawdownPct: number; trades: number } | null };
const statusNames: Record<string, string> = { draft: "초안", verified: "검증됨", signal: "시그널 켜짐", paused: "정지", archived: "보관" };
const reasonNames: Record<string, string> = { signal: "매도 조건", stop: "손절", target: "익절", time: "보유 기간", end: "기간 끝" };
const tone = (v: number | null | undefined) => (v == null || v === 0 ? theme.text : v > 0 ? theme.up : theme.down);
const limits = [["stopLossPct", "손절 %"], ["takeProfitPct", "익절 %"], ["maxHoldDays", "최대 보유 거래일"], ["positionPct", "1회 투입 %"]] as const;

export function StrategyLab({ session, mode, onExpired, onOpen, onSignals, openRequest }: { session: Session; mode: "make" | "library"; onExpired: () => void; onOpen: () => void; onSignals: () => void;
  openRequest?: { id: string; n: number } | null }) {
  const [market, setMarket] = useState<"KR" | "US">("KR");
  const [prompt, setPrompt] = useState("");
  const [templates, setTemplates] = useState<{ label: string; prompt: string }[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [symbol, setSymbol] = useState("");
  const [years, setYears] = useState(3);
  const [signalText, setSignalText] = useState("");
  const [items, setItems] = useState<Item[] | null>(null);
  const [busy, setBusy] = useState("");
  const ready=useApprovalReady();
  const [error, setError] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [kind, setKind] = useState("");
  const [gradeFilter, setGradeFilter] = useState("");
  const [lowOk, setLowOk] = useState(false);
  useEffect(() => setLowOk(false), [run?.id]);
  const [adopt, setAdopt] = useState<{ block: string | null; used: number } | null>(null);
  const [adoptMode, setAdoptMode] = useState<Allocation["mode"]>("alert");
  const [budget, setBudget] = useState("20");
  const [maxPositions, setMaxPositions] = useState("5");
  const expiry = useRef(onExpired); expiry.current = onExpired;
  const call = useCallback(async <T,>(path: string, body?: unknown) => {
    try { return await request<T>(session.base, path, session.token, body); }
    catch (e) { if (e instanceof HttpError && e.status === 401) expiry.current(); throw e; }
  }, [session.base, session.token]);
  async function act(name: string, fn: () => Promise<void>) {
    setBusy(name); setError("");
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "요청 실패"); } finally { setBusy(""); }
  }
  const loadList = useCallback(() => call<{ items: Item[] }>("/api/strategies").then((x) => setItems(x.items)), [call]);
  useEffect(() => { void call<{ items: { label: string; prompt: string }[] }>("/api/strategies/templates").then((x) => setTemplates(x.items)).catch(() => {}); }, [call]);
  useEffect(() => { if (mode === "library") void loadList().catch((e) => setError(e instanceof Error ? e.message : "조회 실패")); }, [mode, loadList]);

  const parse = () => act("parse", async () => {
    const out = await call<{ name: string; rules: Rules; questions: string[]; model: string }>("/api/strategies/parse", { prompt, market });
    setDraft({ name: out.name, rules: out.rules, prompt, questions: out.questions, model: out.model }); setRun(null); setSymbol("");
  });
  const execute = () => act("run", async () => {
    if (!draft) return;
    let d = draft;
    if (!d.id) {
      const s = await call<{ id: string; version: number; rules: Rules }>("/api/strategies", { name: d.name, market: d.rules.market, prompt, rules: d.rules, source: d.model && d.model !== "template" ? "ai" : "owner" });
      d = { ...d, id: s.id, version: s.version, saved: JSON.stringify(s.rules) };
    } else {
      const changed = JSON.stringify(d.rules) !== d.saved || prompt !== d.prompt;
      const s = await call<{ version: number; rules: Rules; prompt: string }>("/api/strategies/" + d.id, changed ? { name: d.name, rules: d.rules, prompt, expectedVersion: d.version } : { name: d.name });
      d = { ...d, version: s.version, saved: JSON.stringify(s.rules), prompt: s.prompt };
    }
    setDraft({ ...d, questions: [] });
    setRun(await call<Run>("/api/backtests", { strategyId: d.id, symbol: symbol || (d.rules.market === "KR" ? "005930" : "AAPL"), years }));
  });
  const open = (item: Item) => act("open", async () => {
    const s = await call<{ id: string; version: number; name: string; rules: Rules; prompt: string; market: "KR" | "US"; status: string; signalSymbols: string[];
      scorecards?: ScoreCard[]; pausedReason?: string | null; proposals?: Proposal[]; allocation?: Allocation | null }>("/api/strategies/" + item.id);
    setDraft({ id: s.id, version: s.version, name: s.name, rules: s.rules, prompt: s.prompt, saved: JSON.stringify(s.rules), questions: [], status: s.status, signalSymbols: s.signalSymbols,
      scorecards: s.scorecards ?? [], pausedReason: s.pausedReason ?? null, proposals: s.proposals ?? [], allocation: s.allocation ?? null });
    await loadAdopt(s.id, s.market);
    setAdoptMode(s.allocation?.mode ?? "alert"); setBudget(String(s.allocation?.budgetPct ?? 20)); setMaxPositions(String(s.allocation?.maxPositions ?? 5));
    setReviewNote("");
    setSignalText(s.signalSymbols.join(", "));
    setPrompt(s.prompt); setMarket(s.market);
    const r = item.runId ? await call<Run>("/api/backtests/" + item.runId) : null;
    setRun(r); setSymbol(r?.symbol ?? "");
    onOpen();
  });
  // 추천 전략 hands over a strategy to open; each request carries a new n so the same strategy can be opened again.
  const opened = useRef(0);
  useEffect(() => {
    if (!openRequest || openRequest.n === opened.current) return;
    opened.current = openRequest.n;
    void open({ id: openRequest.id, runId: null } as Item);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);
  async function reloadDraft(d: Draft) {
    const s = await call<{ version: number; rules: Rules; prompt: string; status: string; scorecards?: ScoreCard[]; pausedReason?: string | null; proposals?: Proposal[] }>("/api/strategies/" + d.id);
    setDraft({ ...d, version: s.version, rules: s.rules, prompt: s.prompt, saved: JSON.stringify(s.rules), status: s.status,
      scorecards: s.scorecards ?? [], pausedReason: s.pausedReason ?? null, proposals: s.proposals ?? [] });
    setPrompt(s.prompt);
  }
  const askReview = () => act("review", async () => {
    if (!draft?.id) return;
    const r = await call<{ message: string }>("/api/strategies/" + draft.id + "/review", {});
    await reloadDraft(draft); setReviewNote(r.message);
  });
  const decide = (id: string, decision: "approve" | "reject") => act("proposal", async () => {
    if (!draft?.id) return;
    const r = await call<{ status: string; version?: number }>("/api/strategies/proposals/" + id, { decision });
    await reloadDraft(draft);
    setReviewNote(r.status === "approved" ? "v" + r.version + " 버전을 만들었습니다. 새 버전으로 백테스트를 다시 실행해 확인하세요." : "제안을 거절했습니다.");
  });
  const comment = () => act("comment", async () => {
    if (!run) return;
    const id = run.id;
    const ai = await call<AiCommentary>("/api/backtests/" + id + "/commentary", {});
    // Another run may be open by now; the answer belongs only to the run it was asked for.
    setRun((current) => (current && current.id === id ? { ...current, aiCommentary: ai } : current));
  });
  const switchSignals = (on: boolean) => act("signal", async () => {
    if (!draft?.id) return;
    const out = await call<{ status: string; signalSymbols: string[]; pausedReason?: string | null }>("/api/strategies/" + draft.id,
      on ? { status: "signal", signalSymbols: parseSymbols(signalText || run?.symbol || ""), confirmLowGrade: lowOk } : { status: "paused" });
    setDraft({ ...draft, status: out.status, signalSymbols: out.signalSymbols, pausedReason: out.pausedReason ?? null });
    if (on) onSignals();
  });
  async function loadAdopt(id: string, m: "KR" | "US") {
    const a = await call<{ block: string | null; allocations: { used: Record<"KR" | "US", number> } }>("/api/strategies/" + id + "/adoption");
    setAdopt({ block: a.block, used: a.allocations.used[m] ?? 0 });
  }
  const changeAdoption = (remove: boolean) => act("adopt", async () => {
    if (!remove&&!ready)throw Error(approvalWait);
    if (!draft?.id) return;
    const v = adoptInput(adoptMode, budget, maxPositions);
    if (!remove && typeof v === "string") throw new Error(v);
    const out = await call<{ allocation?: Allocation }>("/api/strategies/" + draft.id + "/adoption", remove ? { remove: true } : v);
    setDraft({ ...draft, allocation: remove ? null : out.allocation ?? null });
    await loadAdopt(draft.id, draft.rules.market);
  });
  const update = (id: string, body: object) => act("update", async () => { await call("/api/strategies/" + id, body); await loadList(); });

  const errorBox = error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null;
  const shown = items ? filterLibrary(items, kind, gradeFilter) : null;
  if (mode === "library") return (
    <Box title={"전략 보관함" + (shown ? " · " + shown.filter((i) => i.status !== "archived").length + "개" : "")}>
      <View style={s.row}>{kindFilters.map(([v, l]) => <Button key={"k" + v} secondary={kind !== v} selected={kind === v} onPress={() => setKind(v)}>{l}</Button>)}</View>
      <View style={s.row}>{gradeFilters.map(([v, l]) => <Button key={"g" + v} secondary={gradeFilter !== v} selected={gradeFilter === v} onPress={() => setGradeFilter(v)}>{l}</Button>)}</View>
      {errorBox}
      {!shown ? <Text style={s.muted}>불러오는 중</Text> : !shown.length ? <Text style={s.muted}>{items?.length ? "조건에 맞는 전략이 없습니다." : "저장된 전략이 없습니다. 전략 만들기에서 시작하세요."}</Text> :
        <View style={s.cards}>{shown.map((i) => (
          <View key={i.id} style={[s.card, i.status === "archived" && s.dim]}>
            <View style={s.split}><Text style={s.cardTitle}>{i.pinned ? "📌 " : ""}{i.name}</Text>{i.grade ? <Text style={[s.badge, gradeTone(i.grade)]}>{i.grade}</Text> : null}</View>
            {i.recommend ? <Text style={[s.muted, { color: i.recommend.status === "active" ? theme.mint : theme.muted }]}>{recommendLine(i.recommend)}</Text> : null}
            <View style={s.row}><Text style={s.muted}>{(i.market === "KR" ? "국내" : "미국") + " · v" + i.version + " · " + (statusNames[i.status] ?? i.status)}</Text>
              {i.scoreStatus ? <Text style={[s.scoreChip, scoreTone(i.scoreStatus)]}>{scoreNames[i.scoreStatus]}</Text> : null}</View>
            {i.allocation ? <Text style={[s.muted, { color: theme.mint }]}>{"채택 · " + modeNames[i.allocation.mode] + " · 예산 " + Number(i.allocation.budgetPct) + "%"}</Text> : null}
            {i.pendingProposals ? <Text style={[s.scoreChip, scoreTone("watch"), { alignSelf: "flex-start" }]}>수정 제안 {i.pendingProposals}건</Text> : null}
            {i.pausedReason ? <Text style={[s.muted, { color: theme.up }]}>{i.pausedReason}</Text> : null}
            {i.summary ? <Text style={s.text}>{i.summary.name} <Text style={{ color: tone(i.summary.totalReturnPct) }}>{pct(i.summary.totalReturnPct)}</Text>
              <Text style={s.muted}> · 낙폭 {pct(i.summary.maxDrawdownPct)} · {i.summary.trades}회</Text></Text> : i.recommend ? null : <Text style={s.muted}>아직 백테스트 전</Text>}
            <NextLine next={i.next} />
            <View style={s.row}>
              <Button secondary onPress={() => void open(i)}>열기</Button>
              <Button secondary onPress={() => void update(i.id, { pinned: !i.pinned })}>{i.pinned ? "고정 해제" : "고정"}</Button>
              <Button secondary onPress={() => void update(i.id, { status: i.status === "archived" ? "verified" : "archived" })}>{i.status === "archived" ? "꺼내기" : "보관"}</Button>
            </View>
          </View>
        ))}</View>}
    </Box>
  );

  const r = draft?.rules;
  // 정기 매수 is the owner's own plan: its grade is shown but does not gate switching it on.
  const low = !!run && isLowGrade(run.grade.letter) && !r?.schedule;
  return (
    <>
      <Box title="① 말로 설명하기">
        <View style={s.row}>
          <Button secondary={market !== "KR"} selected={market === "KR"} onPress={() => setMarket("KR")}>국내</Button>
          <Button secondary={market !== "US"} selected={market === "US"} onPress={() => setMarket("US")}>미국</Button>
        </View>
        <TextInput accessibilityLabel="전략 설명" multiline maxLength={4000} value={prompt} onChangeText={setPrompt} style={[s.input, s.area]}
          placeholder="예) 20일선이 60일선을 위로 뚫으면 사고, 아래로 뚫으면 판다. 손절 8%." placeholderTextColor={theme.muted} />
        <View style={s.row}><Text style={s.muted}>예시</Text>{templates.map((t) => (
          <Pressable key={t.label} accessibilityRole="button" onPress={() => setPrompt(t.prompt)} style={s.chip}><Text style={s.chipText}>{t.label}</Text></Pressable>))}</View>
        <View style={s.row}><Button disabled={!!busy || !prompt.trim()} onPress={() => void parse()}>{busy === "parse" ? "변환 중…" : "전략으로 변환"}</Button></View>
      </Box>
      {errorBox}
      {draft && r && <Box title={"② 전략 확인" + (draft.version ? " · v" + draft.version : "")}>
        <Text style={s.label}>전략 이름</Text>
        <TextInput accessibilityLabel="전략 이름" maxLength={80} value={draft.name} onChangeText={(name) => setDraft({ ...draft, name })} style={s.input} />
        <Text style={s.label}>언제 사나요</Text>{buyLines(r).map((l) => <Text key={l} style={s.text}>• {l}</Text>)}
        <Text style={s.label}>언제 파나요</Text>{sellLines(r).map((l) => <Text key={l} style={s.text}>• {l}</Text>)}
        <Text style={s.muted}>{r.schedule ? "정기 매수일 개장 시가 (실제 주문은 전날 종가 +2% 지정가)" : "봉 마감 확인 후 다음 봉 시가"} · {r.market === "KR" ? "수수료 0.015% · 매도 거래세 0.20%" : "수수료 0.25%"} · 슬리피지 0.05%</Text>
        {r.schedule ? <View style={s.row}>
          {(["day", "week", "month"] as const).map((e) => <Button key={e} secondary={r.schedule!.every !== e} selected={r.schedule!.every === e}
            onPress={() => setDraft({ ...draft, rules: { ...r, schedule: { ...r.schedule!, every: e } } })}>{everyNames[e]}</Button>)}
          <View style={s.limit}><Text style={s.muted}>{scheduleUnit(r.schedule) === "shares" ? "1회 수량(주)" : "1회 금액(" + (r.market === "KR" ? "원" : "USD") + ")"}</Text>
            <TextInput accessibilityLabel="정기 매수 1회 수량" keyboardType="numeric" style={s.input}
              value={String(r.schedule[scheduleUnit(r.schedule)] ?? "")}
              onChangeText={(v) => { const n = v.trim() === "" ? null : Number(v);
                // The unit stays what it was, so clearing the box and typing again keeps shares as shares.
                setDraft({ ...draft, rules: { ...r, schedule: withScheduleSize(r.schedule!, n) } }); }} /></View>
        </View> : null}
        <View style={s.row}>{limits.filter(([key]) => !(r.schedule && key === "positionPct")).map(([key, label]) => (
          <View key={key} style={s.limit}><Text style={s.muted}>{label}</Text>
            <TextInput accessibilityLabel={label} keyboardType="numeric" style={s.input} value={r[key] == null ? "" : String(r[key])} placeholder="없음" placeholderTextColor={theme.muted}
              onChangeText={(v) => setDraft({ ...draft, rules: { ...r, [key]: v.trim() === "" ? null : Number(v) } })} /></View>))}</View>
        {draft.questions.length ? <View style={s.note}>{draft.questions.map((q) => <Text key={q} style={s.noteText}>{q}</Text>)}</View> : null}
        <Text style={s.label}>③ 백테스트</Text>
        <View style={s.row}>
          <TextInput accessibilityLabel="종목 코드" style={[s.input, s.symbol]} value={symbol} onChangeText={(v) => setSymbol(v.trim().toUpperCase())}
            placeholder={r.market === "KR" ? "005930" : "AAPL"} placeholderTextColor={theme.muted} />
          {[1, 3, 5, 0].map((y) => <Button key={y} secondary={years !== y} selected={years === y} onPress={() => setYears(y)}>{y ? "최근 " + y + "년" : "전체"}</Button>)}
          <Button disabled={!!busy} onPress={() => void execute()}>{busy === "run" ? "계산 중…" : draft.id ? "저장하고 다시 실행" : "저장하고 실행"}</Button>
        </View>
      </Box>}
      {run && <Result run={run} busy={busy} onAsk={() => void comment()} />}
      {run && draft?.id && <Box title="⑤ 시그널로 켜기">
        <Text style={s.text}>{draft.rules.schedule ? "켜면 정기 매수일마다 시그널 화면에 매수 제안을 올립니다. 아래에서 채택하면 전략 예산 안에서 정해진 날 개장 때 자동으로 삽니다. 정기 매수는 신뢰도 등급과 관계없이 켤 수 있습니다."
          : "시그널을 켜면 장 마감 뒤 일봉으로 조건을 검사합니다. 시그널 화면에서 직접 채택하거나, 아래에서 전략을 자동으로 채택해 건별 승인 없이 주문 후보를 만들 수 있습니다."}</Text>
        {draft.status === "signal" ? <Text style={[s.text, { color: theme.mint }]}>시그널 켜짐 · {(draft.signalSymbols ?? []).join(", ")}</Text> : null}
        {low && draft.status !== "signal" ? <>
          <Text style={[s.text, { color: theme.up }]}>신뢰도 {run.grade.letter} 결과입니다. 검증 항목 다수를 통과하지 못해 실제 신호도 맞지 않을 가능성이 큽니다.</Text>
          <View style={s.row}><Button secondary={!lowOk} selected={lowOk} onPress={() => setLowOk(!lowOk)}>{(lowOk ? "☑ " : "☐ ") + "위험을 이해했고 그래도 켭니다"}</Button></View>
        </> : null}
        <View style={s.row}>
          <TextInput accessibilityLabel="시그널 종목 코드" style={[s.input, s.flex]} value={signalText || (draft.status === "signal" ? "" : run.symbol)} onChangeText={setSignalText}
            placeholder="종목 코드(쉼표로 구분, 최대 30개)" placeholderTextColor={theme.muted} />
          <Button secondary={low && draft.status !== "signal"} disabled={!!busy || (low && draft.status !== "signal" && !lowOk)}
            onPress={() => void switchSignals(true)}>{busy === "signal" ? "켜는 중…" : draft.status === "signal" ? "종목 바꿔 다시 켜기" : low ? "그래도 시그널로 켜기" : "시그널로 켜기"}</Button>
          {draft.status === "signal" ? <Button secondary disabled={!!busy} onPress={() => void switchSignals(false)}>시그널 끄기</Button> : null}
        </View>
      </Box>}
      {draft?.id && <Box title={"⑥ 채택 → 자동매매" + (adopt ? " · 같은 시장 예산 " + adopt.used + "% 사용 중" : "")}>
        {draft.allocation ? <Text style={[s.text, { color: theme.mint }]}>{allocationLine(draft.allocation)}</Text>
          : <Text style={s.muted}>채택하면 장 마감 뒤 이 전략의 신호가 매매 의도가 됩니다. 자동은 위임 한도 안에서 건별 승인 없이 주문 후보가 되고, 알림은 제안 카드로만 올라옵니다.</Text>}
        {adopt?.block && !draft.allocation ? <Text style={[s.text, { color: theme.up }]}>{adopt.block}</Text> : null}
        <View style={s.row}>
          {(["alert", "auto"] as const).map((m) => <Button key={m} secondary={adoptMode !== m} selected={adoptMode === m} onPress={() => setAdoptMode(m)}>{modeNames[m]}</Button>)}
          <View style={s.limit}><Text style={s.muted}>전략 예산 %</Text>
            <TextInput accessibilityLabel="전략 예산 %" keyboardType="numeric" style={s.input} value={budget} onChangeText={setBudget} /></View>
          <View style={s.limit}><Text style={s.muted}>동시 보유 종목 수</Text>
            <TextInput accessibilityLabel="동시 보유 종목 수" keyboardType="numeric" style={s.input} value={maxPositions} onChangeText={setMaxPositions} /></View>
        </View>
        <View style={s.row}>
          <Button secondary={!!adopt?.block} disabled={!!busy || !!adopt?.block} onPress={() => void changeAdoption(false)}>{busy === "adopt" ? "저장 중…" : draft.allocation ? "조건 바꾸기" : "채택하기"}</Button>
          {draft.allocation ? <Button secondary disabled={!!busy} onPress={() => void changeAdoption(true)}>채택 해제</Button> : null}
        </View>
      </Box>}
      {draft?.id && <Scorecard card={draft.scorecards?.[0]} pausedReason={draft.pausedReason ?? null} />}
      {draft?.id && <Box title="⑦ 주간 리뷰 · 매주 마지막 거래일 장 마감 뒤 · 승인해야 적용">
        <View style={s.row}><Button secondary disabled={!!busy} onPress={() => void askReview()}>{busy === "review" ? "리뷰 중…" : "지금 리뷰 받기"}</Button>
          {reviewNote ? <Text style={[s.muted, s.flex]}>{reviewNote}</Text> : null}</View>
        {!draft.proposals?.length ? <Text style={s.muted}>아직 제안이 없습니다. 성적표가 표본 부족을 벗어난 전략만 정기 리뷰합니다.</Text> :
          draft.proposals.slice(0, 3).map((p) => (
            <View key={p.id} style={[s.proposal, p.status === "pending" && { borderColor: theme.focus }, (p.status === "stale" || p.status === "rejected") && s.dim]}>
              <View style={s.split}><Text style={s.cardTitle}>{proposalTitle(p)}</Text><Text style={[s.scoreChip, { color: theme.text, borderColor: theme.border }]}>{proposalNames[p.status]}</Text></View>
              {p.changes.map((c) => <Text key={c} style={s.text}>• {c}</Text>)}
              <Text style={s.muted}>{p.rationale}</Text>
              <View style={s.line}><Text style={[s.flexText, s.muted]}>같은 조건 백테스트 · {p.symbol}</Text><Text style={s.cellMuted}>현재 v{p.baseVersion}</Text><Text style={s.cellMuted}>수정안</Text></View>
              {proposalRows(p).map(([label, a, b, ta, tb]) => <View key={label} style={s.line}><Text style={s.flexText}>{label}</Text>
                <Text style={[s.cell, ta != null && { color: tone(ta) }]}>{a}</Text><Text style={[s.cell, tb != null && { color: tone(tb) }]}>{b}</Text></View>)}
              {p.status === "pending" ? <View style={s.row}>
                <Button disabled={!!busy} onPress={() => void decide(p.id, "approve")}>{"승인하고 v" + (p.baseVersion + 1) + " 만들기"}</Button>
                <Button secondary disabled={!!busy} onPress={() => void decide(p.id, "reject")}>거절</Button></View>
                : p.status === "approved" ? <Text style={s.muted}>v{p.newVersion}으로 저장했습니다. 이전 버전과 기록은 남아 있습니다.</Text> : null}
            </View>))}
      </Box>}
    </>
  );
}

function scoreTone(status: ScoreStatus) {
  const c = status === "ok" ? theme.mint : status === "watch" ? theme.focus : status === "stop" ? theme.up : theme.muted;
  return { color: c, borderColor: c };
}
/** 피드백 v1: the server's 성적표 for the newest version that has signals. */
function Scorecard({ card, pausedReason }: { card?: ScoreCard; pausedReason: string | null }) {
  const paused = pausedReason ? <View style={s.note}><Text style={s.noteText}>{pausedReason} · 다시 켜면 오늘부터 새 기준으로 판단합니다.</Text></View> : null;
  if (!card) return <Box title="⑥ 실전 비교">{paused}
    <Text style={s.muted}>시그널로 켜면 장 마감 뒤 모든 시그널(채택하지 않은 것 포함)의 1·5·20거래일 뒤 수익을 채점해 백테스트와 나란히 보여 줍니다.</Text></Box>;
  const d = card.data;
  return (
    <Box title={"⑥ 실전 비교 · v" + card.version + " · " + card.day + " 계산 · " + d.horizon + "거래일 뒤 기준"}>
      <View style={s.row}><Text style={[s.scoreChip, scoreTone(card.status)]}>{scoreNames[card.status]}</Text><Text style={[s.muted, s.flex]}>{d.reason}</Text></View>
      {paused}
      <View style={s.kpis}>{scoreKpis(d).map(([label, value, t]) => (
        <View key={label} style={s.kpi}><Text style={s.muted}>{label}</Text><Text style={[s.kpiValue, { color: t == null ? theme.text : tone(t) }]}>{value}</Text></View>))}</View>
      <View style={s.line}><Text style={[s.flexText, s.muted]}>항목</Text><Text style={s.cellMuted}>실전 시그널</Text><Text style={s.cellMuted}>백테스트 기대</Text></View>
      {compareRows(d).map(([label, live, expected]) => <View key={label} style={s.line}>
        <Text style={s.flexText}>{label}</Text><Text style={s.cell}>{live}</Text><Text style={s.cellMuted}>{expected}</Text></View>)}
      <ScorePath data={d} />
      <Text style={[s.text, { marginTop: 8 }]}>{decisionLine(d)}</Text>
      <Text style={s.muted}>채택 여부와 상관없이 시그널 기준가 대비 수익(매도는 하락 회피가 +). 기대 범위 하위 5% 아래로 처음 내려가면 서버가 시그널을 멈춥니다.</Text>
    </Box>
  );
}
/** 누적 비교: live running average over the backtest range for the same number of signals (see pathColumns). */
function ScorePath({ data }: { data: ScoreCard["data"] }) {
  const height = 150, g = pathColumns(data.path, height);
  if (!g) return null;
  return (
    <View style={{ marginTop: 10 }} accessible accessibilityLabel={g.summary}>
      <Text style={s.label}>누적 비교 <Text style={{ color: theme.mint }}>● 실전 평균</Text> <Text style={{ color: theme.focus }}>▮ 백테스트 하위 5~50%</Text> <Text style={s.muted}>– 하위 25%</Text></Text>
      <View style={[s.pathBox, { height }]}>
        <View style={[s.pathZero, { top: g.zeroY }]} />
        {g.columns.map((c) => (
          <View key={c.n} style={s.pathCol}>
            {c.band ? <View style={[s.pathBand, { top: c.band.top, height: c.band.height }]} /> : null}
            {c.p25Y != null ? <View style={[s.pathP25, { top: c.p25Y }]} /> : null}
            <View style={[s.pathDot, { top: c.liveY - 3 }]} />
          </View>
        ))}
      </View>
      <View style={s.split}><Text style={s.muted}>{g.first}</Text><Text style={s.muted}>{g.last}</Text></View>
      <Text style={s.muted}>점이 금색 범위 아래로 내려가면 백테스트가 그 표본 수에서 거의 내지 않던 성적입니다. {data.minSample}건부터 범위 하위 5% 아래면 서버가 시그널을 멈춥니다.</Text>
    </View>
  );
}
function gradeTone(letter: string) {
  return letter <= "B" ? { backgroundColor: "#13584c", color: "#77e5cc" } : letter === "C" ? { backgroundColor: "#4d4325", color: "#f3c977" } : { backgroundColor: "#57262d", color: "#f2a0a8" };
}
/** 다음에 할 일: the server's action sentence, coloured by the kind of action. */
function NextLine({ next }: { next?: Next }) {
  if (!next) return null;
  const color = next.action === "signal" ? theme.mint : next.action === "drop" || next.action === "improve" ? theme.up : theme.focus;
  return <Text style={s.text}><Text style={{ color, fontWeight: "700" }}>{"[" + nextNames[next.action] + "] "}</Text>{next.text}</Text>;
}
/** 해설: the server's sentences from this card, then the model's review when the owner asks. */
function Commentary({ run, busy, onAsk }: { run: Run; busy: string; onAsk: () => void }) {
  const e = run.explanation, ai = run.aiCommentary;
  if (!e) return null;
  const edge = e.tone === "good" ? theme.mint : e.tone === "mixed" ? theme.focus : theme.up;
  const list = (items: string[], style: TextStyle = s.text) => items.map((x) => <Text key={x} style={style}>• {x}</Text>);
  return (
    <View style={[s.commentary, { borderLeftColor: edge }]}>
      <Text style={s.label}>해설 <Text style={s.muted}>이 결과 카드의 숫자로 계산</Text></Text>
      <Text style={[s.text, { fontWeight: "700" }]}>{e.verdict}</Text>
      <NextLine next={e.next} />
      {list(e.points)}
      {list(e.cautions, s.muted)}
      <View style={s.aiBox}>
        {ai ? <>
          <Text style={s.label}>AI 해설 <Text style={s.muted}>{(ai.model === "example" ? "합성 계좌 예시" : ai.model) + " · " + new Date(ai.createdAt).toLocaleString("ko-KR", { hour12: false })}</Text></Text>
          <Text selectable style={s.text}>{ai.summary}</Text>
          {ai.strengths.length ? <><Text style={s.muted}>강점</Text>{list(ai.strengths)}</> : null}
          {ai.weaknesses.length ? <><Text style={s.muted}>약점</Text>{list(ai.weaknesses)}</> : null}
          {ai.tryNext.length ? <><Text style={s.muted}>다음에 바꿔 볼 것</Text>{list(ai.tryNext)}</> : null}
        </> : <Text style={s.muted}>결과 카드 요약만 OpenAI에 보내 한 번 호출합니다. 주문은 나가지 않습니다.</Text>}
        <View style={s.row}><Button secondary={!!ai} disabled={!!busy} onPress={onAsk}>{busy === "comment" ? "AI 해설 작성 중…" : ai ? "AI 해설 다시 받기" : "AI 해설 받기"}</Button></View>
      </View>
    </View>
  );
}
function Result({ run, busy, onAsk }: { run: Run; busy: string; onAsk: () => void }) {
  const m = run.metrics, c = run.assumptions.costs;
  const kpis: [string, string, number | null][] = [["총수익률", pct(m.totalReturnPct), m.totalReturnPct], ["CAGR", pct(m.cagrPct), m.cagrPct], ["최대 낙폭", pct(m.maxDrawdownPct), -1],
    ["승률", m.winRatePct == null ? "—" : m.winRatePct.toFixed(1) + "%", null], ["매매 횟수", m.trades + "회", null], ["단순 보유 대비", pct(m.excessPct), m.excessPct]];
  const points = sample(run.equity, 90), values = points.flatMap((p) => [p.equity, p.hold]);
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const mark = { pass: "✓", warn: "△", fail: "✕" };
  return (
    <Box title={"④ 결과 · " + run.name + " " + run.symbol + " · v" + run.version}>
      <Text style={s.muted}>{run.from} ~ {run.to} · {run.bars}거래일{run.assumptions.schedule ? " · 정기 매수 " + run.assumptions.schedule + " · 시작 자금 = 계획 전체 매수 금액" : ""} · 매수 {c.buyPct}% · 매도 {c.sellPct}% · 매도세 {c.sellTaxPct}% · 슬리피지 {c.slippagePct}% · 단순 보유 {pct(m.buyHoldPct)}</Text>
      <View style={s.kpis}>{kpis.map(([label, value, t]) => (
        <View key={label} style={s.kpi}><Text style={s.muted}>{label}</Text><Text style={[s.kpiValue, { color: t == null ? theme.text : tone(t) }]}>{value}</Text></View>))}</View>
      <View style={s.gradeRow}>
        <Text style={[s.grade, gradeTone(run.grade.letter)]}>{run.grade.letter}</Text>
        <View style={s.flex}>{run.grade.checks.map((k) => <Text key={k.label} style={s.text}>
          <Text style={{ color: k.state === "pass" ? theme.mint : k.state === "warn" ? theme.focus : theme.up }}>{mark[k.state]}</Text> {k.label} <Text style={s.muted}>{k.detail}</Text></Text>)}</View>
      </View>
      <Commentary run={run} busy={busy} onAsk={onAsk} />
      <Text style={s.label}>자산 곡선 <Text style={{ color: theme.mint }}>■ 전략</Text> <Text style={s.muted}>■ 단순 보유</Text></Text>
      <View style={s.curve} accessibilityLabel={"자산 곡선. 전략 " + pct(m.totalReturnPct) + ", 단순 보유 " + pct(m.buyHoldPct)}>
        {points.map((p) => (
          <View key={p.day} style={s.curveCol}>
            <View style={[s.dot, s.holdDot, { bottom: ((p.hold - min) / span) * 120 }]} />
            <View style={[s.dot, { bottom: ((p.equity - min) / span) * 120 }]} />
          </View>
        ))}
      </View>
      {run.monteCarlo ? <Text style={s.text}>몬테카를로 1,000회 · 최종 수익 하위 5% {pct(run.monteCarlo.returnPct.p5)} · 중앙 {pct(run.monteCarlo.returnPct.p50)} · 상위 5% {pct(run.monteCarlo.returnPct.p95)} · 손실 확률 {run.monteCarlo.lossProbabilityPct.toFixed(1)}%</Text> : null}
      <Text style={s.label}>다른 종목에도 · 같은 규칙</Text>
      {run.others.length ? run.others.slice(0, 10).map((o) => <View key={o.symbol} style={s.line}><Text style={s.flexText}>{o.name}</Text>
        <Text style={[s.cell, { color: tone(o.totalReturnPct) }]}>{pct(o.totalReturnPct)}</Text><Text style={s.cellMuted}>보유 {pct(o.buyHoldPct)}</Text><Text style={s.cellMuted}>{o.trades}회</Text></View>)
        : <Text style={s.muted}>비교할 종목의 일봉이 아직 부족합니다.</Text>}
      <Text style={s.label}>거래 목록 · {run.trades.length}건</Text>
      {run.trades.slice().reverse().slice(0, 20).map((t) => <View key={t.entryDay} style={s.line}>
        <Text style={s.flexText}>{t.entryDay} → {t.exitDay}</Text><Text style={[s.cell, { color: tone(t.returnPct) }]}>{pct(t.returnPct)}</Text>
        <Text style={s.cellMuted}>{reasonNames[t.reason] ?? t.reason}</Text></View>)}
    </Box>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 6 },
  split: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  input: { color: theme.text, borderWidth: 1, borderColor: theme.border, borderRadius: 5, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: theme.nav, minWidth: 110 },
  area: { minHeight: 96, textAlignVertical: "top", marginVertical: 6 },
  symbol: { width: 120 },
  limit: { gap: 4 },
  chip: { borderWidth: 1, borderColor: theme.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 },
  chipText: { color: theme.text, fontSize: 12 },
  commentary: { borderWidth: 1, borderLeftWidth: 3, borderColor: theme.border, borderRadius: 7, padding: 12, marginVertical: 8, backgroundColor: theme.panel2, gap: 3 },
  aiBox: { borderTopWidth: 1, borderColor: theme.border, marginTop: 8, paddingTop: 6, gap: 3 },
  proposal: { borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 12, marginTop: 10, gap: 4 },
  scoreChip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 2, fontSize: 11 },
  label: { color: theme.text, fontWeight: "700", marginTop: 12, marginBottom: 4 },
  text: { color: theme.text, fontSize: 13, lineHeight: 20 },
  muted: { color: theme.muted, fontSize: 12 },
  error: { color: theme.up, marginVertical: 6 },
  note: { borderLeftWidth: 3, borderColor: theme.focus, paddingHorizontal: 10, paddingVertical: 6, marginTop: 8 },
  noteText: { color: "#f8dfb6", fontSize: 12 },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  card: { minWidth: 260, flexGrow: 1, flexBasis: 260, borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 12, gap: 6, backgroundColor: theme.panel2 },
  dim: { opacity: 0.6 },
  cardTitle: { color: theme.text, fontWeight: "700", fontSize: 14, flex: 1 },
  badge: { fontWeight: "800", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 5, overflow: "hidden" },
  kpis: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginVertical: 8 },
  pathBox: { flexDirection: "row", marginTop: 6, borderRadius: 6, backgroundColor: theme.nav, overflow: "hidden", paddingHorizontal: 4 },
  pathZero: { position: "absolute", left: 0, right: 0, height: 1, backgroundColor: theme.border },
  pathCol: { flex: 1, marginHorizontal: 1 },
  pathBand: { position: "absolute", left: 0, right: 0, backgroundColor: "rgba(243,201,119,0.22)", borderRadius: 2 },
  pathP25: { position: "absolute", left: "20%", right: "20%", height: 1, backgroundColor: "rgba(243,201,119,0.75)" },
  pathDot: { position: "absolute", alignSelf: "center", width: 6, height: 6, borderRadius: 3, backgroundColor: theme.mint },
  kpi: { minWidth: 120, flexGrow: 1, padding: 10, borderWidth: 1, borderColor: theme.border, borderRadius: 7, backgroundColor: theme.panel2, gap: 3 },
  kpiValue: { fontSize: 19, fontWeight: "700" },
  gradeRow: { flexDirection: "row", gap: 14, alignItems: "center", marginVertical: 6 },
  grade: { fontSize: 30, fontWeight: "800", width: 60, height: 60, lineHeight: 60, textAlign: "center", borderRadius: 9, overflow: "hidden" },
  flex: { flex: 1 },
  curve: { height: 128, flexDirection: "row", alignItems: "flex-end", backgroundColor: theme.nav, borderRadius: 6, paddingHorizontal: 4, overflow: "hidden" },
  curveCol: { flex: 1, height: 124 },
  dot: { position: "absolute", left: 0, right: 0, height: 2, backgroundColor: theme.mint },
  holdDot: { backgroundColor: theme.muted, opacity: 0.6 },
  line: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4, borderBottomWidth: 1, borderColor: theme.border },
  flexText: { flex: 1, color: theme.text, fontSize: 13 },
  cell: { minWidth: 70, textAlign: "right", fontSize: 13 },
  cellMuted: { minWidth: 70, textAlign: "right", fontSize: 12, color: theme.muted },
});
