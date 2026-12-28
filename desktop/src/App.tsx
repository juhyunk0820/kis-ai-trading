import React, { useEffect, useRef, useState } from "react";
import { DeskViewport } from "./DeskViewport";
import { islandScale } from "./viewport";
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import type {
  Candidate,
  LinkState,
  Order,
  Session,
  Snapshot,
} from "./connection";
import { defaultServerAddress, HttpError, request, serverAddress, signIn, watch } from "./connection";

import { Button, Box } from "./controls";
import { MarketView } from "./MarketView";
import { IndexStrip, MarketQuotes, TapeStrip } from "./MarketTape";
import { MarketOverview } from "./MarketOverview";
import { StrategyLab } from "./StrategyLab";
import { SignalsView } from "./SignalsView";
import { RecommendedView } from "./RecommendedView";
import { Watchlist } from "./Watchlist";
import { CalendarView } from "./CalendarView";
import { GurusView } from "./GurusView";
import { DisclosuresView } from "./DisclosuresView";
import { AiOps } from "./AiOps";
import { AutomationStatus } from "./AutomationStatus";
import { DecisionTrace, OntologyHealth } from "./DecisionTrace";
import { EvaluationView } from "./EvaluationView";
import type { EvaluationFilter } from "./evaluation-text";
import { ChatView } from "./ChatView";
import { GraphRead } from "./GraphRead";
import { AxDock } from "./AxDock";
import { LineageBox } from "./Lineage";
import { UnifiedDesk } from "./UnifiedDesk";
import { ApprovalGate } from "./ApprovalGate";
import { chatDestination, controlReplies, holdingFocus, matchesReview, menuGroups, nativeTabs, orderFocus,
  orderSource, orderSources, ownerPages, pageKey, remember, selectedLedger,
  type Destination, type DeskList, type OrderSource, type Page, type Visit } from "./desk-navigation";
import { PerformanceFrame } from "./PerformanceFrame";
import { performanceDestinations, type PerformanceLink, type PerformanceView, type Period } from "./performance-bridge";
import { inquiry, selectFocus, type Focus } from "../../web/desk-core.js";
import { execution, orderBalance } from "../../web/desk-model.js";
import { ArchiveView } from "./ArchiveView";
import { ReportSettings } from "./ReportSettings";
import { StrategySettings } from "./StrategySettings";
import { AssetAllocation } from "./AssetAllocation";
import { theme } from "./theme";
import { OrderControls } from "./OrderControls";
import { ReleaseButton, ReleaseNotices, useDesktopUpdate } from "./ReleaseNotices";

const number = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("ko-KR") : "—";
const money = (n: number | null | undefined) =>
  n == null ? "—" : number(Math.round(n)) + "원";
const pct = (n: number | null | undefined) =>
  n == null ? "—" : (n > 0 ? "+" : "") + n.toFixed(2) + "%";
const time = (value: string | undefined) => {
  if (!value) return "확인 전";
  const d = new Date(value);
  return Number.isNaN(+d)
    ? "확인 전"
    : d.toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false }) +
        " KST";
};
const modes = {
  fixture: "검증용 합성 계좌",
  paper: "KIS 모의계좌",
  live: "KIS 실전계좌",
};
const market = (key: string) =>
  ({ KR: "국내", US: "미국", KRX: "국내", NASDAQ: "미국" })[key] || key;
const navGlyphs = ["\uE80F","\uE9D9","\uE734","\uE8AB","\uEB05","\uE8BD","\uE9E9","\uE713"];
const shortGroups = ["데스크","시장","AI 판단","주문","자산","AX","전략","운영"];
const menus = [
  "운용 데스크", "시그널", "포트폴리오", "보유 자산", "시장·후보", "관심종목", "이벤트 캘린더", "공시 보드", "구루 포트폴리오",
  "추천 전략", "전략 만들기", "전략 보관함", "전략 설정", "거래 일지", "AI 판단 평가", "AX·보고서", "운영 점검", "운영·계좌", "AI 운영", "공지사항",
] as const satisfies readonly Page[];
function Row({
  left,
  right,
  sub,
  accent = false,
}: {
  left: string;
  right: string;
  sub?: string;
  accent?: boolean;
}) {
  return (
    <View style={s.row}>
      <View style={s.rowLeft}>
        <Text style={s.rowTitle}>{left}</Text>
        {sub ? <Text style={s.rowSub}>{sub}</Text> : null}
      </View>
      <Text style={[s.rowValue, accent && s.positive]}>{right}</Text>
    </View>
  );
}
function trendText(history: Snapshot["history"]) {
  const vals = history
    .map((x) => x.valueKrw)
    .filter((x): x is number => x != null && Number.isFinite(x));
  return vals.length
    ? money(vals[0]) + " → " + money(vals[vals.length - 1])
    : "평가 이력 수집 전";
}
function Trend({
  history,
  returns = false,
}: {
  history: Snapshot["history"];
  returns?: boolean;
}) {
  const plotValue = returns ? pct : money;
  const [width, setWidth] = useState(0);
  const points = history.map(x=>x.valueKrw);
  const values = points.filter((v):v is number=>typeof v==="number"&&Number.isFinite(v));
  if (values.length < 2)
    return (
      <Text style={s.note}>
        비교할 평가 기록이 두 건 이상 쌓이면 추이를 표시합니다.
      </Text>
    );
  const min = values.reduce((a, b) => Math.min(a, b)),
    max = values.reduce((a, b) => Math.max(a, b)),
    height = 76;
  const ys = points.map((v) =>
    v == null || !Number.isFinite(v) ? null : max === min
      ? height / 2
      : height - 4 - ((v - min) / (max - min)) * (height - 8),
  );
  const stride = Math.max(1, Math.ceil((points.length - 1) / 150));
  const indexes = points
    .map((_, i) => i)
    .filter((i) => i % stride === 0 || i === points.length - 1);
  return (
    <View
      accessible
      accessibilityLabel={
        returns
          ? "기간 수익률 추이 " + plotValue(values[values.length - 1])
          : "원화 평가액 추이 " + trendText(history)
      }
    >
      <View
        style={s.plot}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      >
        {[0.18, 0.5, 0.82].map((x) => (
          <View key={x} style={[s.gridLine, { top: height * x }]} />
        ))}
        {width > 0 &&
          indexes.slice(1).map((i, k) => {
            const prior = indexes[k],
              x0 = (prior * width) / (points.length - 1),
              x1 = (i * width) / (points.length - 1),
              y0 = ys[prior],
              y1 = ys[i];
            if (y0 == null || y1 == null || ys.slice(prior+1,i).includes(null)) return null;
            const dx = x1 - x0,
              dy = y1 - y0,
              len = Math.hypot(dx, dy);
            return (
              <View
                key={i}
                style={[
                  s.plotLine,
                  {
                    width: len,
                    left: x0,
                    top: y0 - 1,
                    transformOrigin: "left center",
                    transform: [{ rotate: Math.atan2(dy, dx) + "rad" }],
                  },
                ]}
              />
            );
          })}
      </View>
      <View style={s.spaceBetween}>
        <Text style={s.note}>{time(history[0].at).split(" KST")[0]}</Text>
        <Text style={s.note}>{plotValue(points[points.length - 1])}</Text>
      </View>
    </View>
  );
}
function Authentication({ initialBase, initialError, onSession }: {
  initialBase: string;
  initialError: string;
  onSession: (s: Session) => void;
}) {
  const [base, setBase] = useState(initialBase),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(initialError);
  const [checkedBase, setCheckedBase] = useState(base),
    [demoBase, setDemoBase] = useState("");
  useEffect(() => {
    let alive = true;
    let origin: string;
    try {
      origin = serverAddress(checkedBase);
    } catch {
      return;
    }
    request<{ demo: boolean }>(origin, "/api/session-info")
      .then((r) => {
        if (alive) setDemoBase(r.demo ? checkedBase : "");
      })
      .catch(() => {
        if (alive) setDemoBase("");
      });
    return () => {
      alive = false;
    };
  }, [checkedBase]);
  async function connect(demo: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const session = await signIn(base, password, demo);
      setPassword("");
      onSession(session);
    } catch (e) {
      setError(e instanceof Error ? e.message : "연결 실패");
    } finally {
      setBusy(false);
    }
  }
  return (
    <ScrollView
      style={s.loginBackground}
      contentContainerStyle={s.loginPage}
      keyboardShouldPersistTaps="handled"
    >
      <View style={s.loginText}>
        <Text style={s.brand}>개인 운용 데스크</Text>
        <Text accessibilityRole="header" style={s.loginTitle}>
          내 계좌에 연결
        </Text>
        <Text style={s.loginDescription}>
          홈 서버에 접속해 운용 상태와 체결 내역을 확인합니다.
        </Text>
      </View>
      <View style={s.loginForm}>
        <Text style={s.label}>홈 서버 주소</Text>
        <TextInput
          value={base}
          onChangeText={(value) => {
            setBase(value);
            setError("");
          }}
          onEndEditing={() => setCheckedBase(base)}
          style={s.input}
          accessibilityLabel="홈 서버 주소"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
        />
        {demoBase === base && demoBase !== "" && (
          <Text style={s.note}>현재 주소는 개발용 합성 계좌입니다.</Text>
        )}
        <Text style={s.label}>오너 비밀번호</Text>
        <TextInput
          value={password}
          onChangeText={setPassword}
          style={s.input}
          accessibilityLabel="오너 비밀번호"
          secureTextEntry
          editable={!busy}
          onSubmitEditing={() => {
            if (password) void connect(false);
          }}
        />
        {error ? (
          <Text accessibilityRole="alert" style={s.error}>
            {error}
          </Text>
        ) : null}
        <Button
          onPress={() => void connect(false)}
          disabled={busy || !password}
        >
          {busy ? "연결 중" : "오너 로그인"}
        </Button>
        {demoBase === base && demoBase !== "" && (
          <Button secondary onPress={() => void connect(true)} disabled={busy}>
            검증용 합성 계좌 열기
          </Button>
        )}
        <Text style={s.note}>
          홈 서버 PC에서 운영 모의계좌에 접속할 때는 {defaultServerAddress}를 사용하세요.
        </Text>
      </View>
    </ScrollView>
  );
}
function Dashboard({
  session,
  logout,
}: {
  session: Session;
  logout: (message?: string) => void;
}) {
  const [page, setPage] = useState<Page>("운용 데스크"),
    [data, setData] = useState<Snapshot | null>(null),
    [link, setLink] = useState<LinkState>("연결 중"),
    [error, setError] = useState("");
  const [legacyId, setLegacyId] = useState<string>(),
    [busy, setBusy] = useState(false),
    [archiveRevision, setArchiveRevision] = useState(0);
  const [axTab,setAxTab] = useState<"chat"|"reports"|"graph">("chat");
  const [openedChatReport,setOpenedChatReport] = useState("");
  const [openedStrategy, setOpenedStrategy] = useState(false);
  const [evaluationFilter, setEvaluationFilter] = useState<EvaluationFilter>({});
  const [focusedMenu, setFocusedMenu] = useState<string | null>(null);
  const [destination,setDestination] = useState<Destination>("home");
  const [preview, setPreview] = useState(false);
  const [source,setSource] = useState<OrderSource>("전체");
  const [lightCharts,setLightCharts] = useState(false);
  const period = useRef<Partial<Period>>({});
  const [chartRefresh,refreshChart] = useState(0);
  const [frameVersion,resetFrame] = useState(0);
  const current = page === "AX·보고서" ? chatDestination(axTab,preview) : destination;
  const allowed = new Set(menuGroups.flatMap(([,items]) =>
    items.filter((item) => !ownerPages.has(item) || data?.canManageStrategy === true)));
  const routes = nativeTabs(data?.canManageStrategy === true,data?.mode ?? "")
    .map(route=>({...route,tabs:route.tabs.filter(tab=>allowed.has(tab.page))}))
    .filter(route=>route.tabs.length>0);
  const activeGroup = routes.find(route=>route.tabs.some(tab=>tab.id===current));
  const tabs = activeGroup?.tabs ?? [];
  const [labOpen, setLabOpen] = useState<{ id: string; n: number } | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [history, setHistory] = useState<readonly Visit[]>([]);
  const [list, setList] = useState<DeskList>();
  const [expanded, setExpanded] = useState(false);
  type Review = {action:"pause"|"halt"; version:string};
  const [{ticket,control}, setPanel] = useState<{ticket:number; control?:Review}>({ticket:0});
  const nextControl = useRef(0);
  function replaceControl(control?: Review) {
    setPanel({ticket:++nextControl.current, control});
  }
  const scope = useRef("");
  const [receivedAt, setReceivedAt] = useState<string>();
  const pageScroll = useRef<ScrollView>(null);
  const scrollY = useRef(0), restoreY = useRef<number | null>(null);
  function position(y: number) {
    scrollY.current = y;
    restoreY.current = y > 0 ? y : null;
    pageScroll.current?.scrollTo({y, animated: false});
  }
  const [ownerAction, setOwnerAction] = useState<
      { type: "approve"; candidate: Candidate; expectedVersion?: string } | { type: "enable" } | null
    >(null),
    [verification, setVerification] = useState(""),
    [times, setTimes] = useState<string | null>(null),
    [notice, setNotice] = useState("");
  const watcher = useRef<ReturnType<typeof watch> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const update = useDesktopUpdate();
  const outer = useWindowDimensions();
  const [client, setClient] = useState<{width:number; height:number}>();
  const {width, height} = client ?? outer;
  const scale = islandScale(outer.width, client?.width ?? 0, outer.scale);
  const viewport = React.useMemo(() => ({width, height, scale}), [width, height, scale]);
  const compact = width < 1180;
  const stackCards = width < 985;
  const connected = link === "변경 구독";
  const approvalReady = connected && data != null && data.automation?.workerDelayed !== true;
  useEffect(() => {
    let alive = true;
    watcher.current = watch(
      session,
      (snapshot) => {
        if (alive) {
          const next = snapshot.mode + "/" + (snapshot.canManageStrategy === true);
          if (scope.current && scope.current !== next) {
            setFocus(null); setHistory([]); setList(undefined); setLegacyId(undefined); replaceControl();
            setPage("운용 데스크"); setExpanded(false); setOpenedStrategy(false); setLabOpen(null);
            setDestination("home"); setSource("전체"); period.current={};
            setOwnerAction(null); setVerification(""); setTimes(null); setNotice("");
            setEvaluationFilter({}); setAxTab("chat"); setOpenedChatReport(""); setPreview(false);
            position(0);
          }
          scope.current = next;
          if (snapshot.automation?.workerDelayed) { setOwnerAction(null); setVerification(""); }
          setReceivedAt(new Date().toISOString());
          setData(snapshot);
          setRefreshing(false);
          setError("");
        }
      },
      (state) => {
        if (!alive) return;
        setLink(state);
        if (state !== "변경 구독") {
          setOwnerAction(null); setVerification("");
        }
      },
      (e) => {
        if (!alive) return;
        setRefreshing(false);
        if (e instanceof HttpError && e.status === 401) {
          logout(e.message);
          return;
        }
        setError(e.message);
      },
    );
    const listener = AppState.addEventListener("change", (v) => {
      if (v === "active") watcher.current?.refresh();
    });
    return () => {
      alive = false;
      nextControl.current++;
      listener.remove();
      watcher.current?.close();
      watcher.current = null;
    };
  }, [session, logout]);
  function refreshAccount() {
    if (!watcher.current || refreshing) return;
    setRefreshing(true);
    refreshChart(n=>n+1);
    void watcher.current.refresh();
  }
  function change(to: Page, filter?: EvaluationFilter, target?: Focus, previous?: Visit, displayedRow?:Focus, id?: Destination) {
    if (ownerPages.has(to) && data?.canManageStrategy !== true) return;
    const nextId = previous?.destination ?? id ?? (to === "AI 판단 평가" ? "judgments" : pageKey[to]);
    if (!routes.some(route=>route.tabs.some(tab=>tab.id===nextId && tab.page===to))) return;
    if (!previous) {
      const visit = {page, focus, list, legacyId, y: scrollY.current, expanded, evaluation: evaluationFilter, axTab, preview, destination:current, source};
      // Only a jump anchored to a particular record can be retraced.
      setHistory(items => (target || filter?.day) && to !== "운용 데스크" ? remember(items, visit, to, displayedRow) : []);
    }
    const next = previous ? previous.focus : target ?? (filter?.market && filter.day ? {market:filter.market, day:filter.day} : null);
    setFocus(next ? selectFocus(focus, next) : null);
    setList(previous?.list);
    setDestination(nextId);
    if (to === "거래 일지") setSource(previous?.source ?? (page===to && target?.orderId ? source : "전체"));
    if (to === "포트폴리오") {
      if (next?.symbol) period.current={...period.current,market:next.market,symbol:next.symbol};
      else if (!previous && page!==to && !id) period.current={from:period.current.from,to:period.current.to};
      resetFrame(n=>n+1);
    }
    setLegacyId(previous?.legacyId);
    setExpanded(previous?.expanded ?? false);
    setPreview(previous?.preview ?? false);
    if (previous) setAxTab(previous.axTab);
    else if (to==="AX·보고서") {
      setAxTab(nextId==="reports"?"reports":nextId==="preview"||nextId==="evidence"?"graph":"chat");
      setPreview(nextId==="preview");
      setOpenedChatReport("");
    }
    if (to === "AI 판단 평가") setEvaluationFilter(previous?.evaluation ?? filter ?? (next ? {market:next.market, day:next.day} : {}));
    if (to === "공지사항") void update.check();
    if (to === "전략 설정") setOpenedStrategy(true);
    setPage(to);
    position(previous?.y ?? 0);
    if (control || (to !== page && (to === "운영·계좌" || page === "운영·계좌"))) replaceControl();
    setOwnerAction(null);
    setVerification("");
    setNotice("");
    setError("");
  }
  function back() {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory(history.slice(0, -1));
    change(previous.page, undefined, undefined, previous);
  }
  function selectTab(id:Destination, target?:Focus, keepSelection=true) {
    const tab=routes.flatMap(r=>r.tabs).find(t=>t.id===id);
    if (!tab) return;
    const retain = keepSelection && page===tab.page && (page==="포트폴리오" ||
      (page==="AX·보고서" && (id==="evidence" || id==="preview")));
    change(tab.page,undefined,target ?? (retain ? focus ?? undefined : undefined),undefined,undefined,id);
  }
  function navigatePerformance(link:PerformanceLink) {
    const id=performanceDestinations[link.page];
    const day=data?.automation?.markets.find(m=>m.market===link.market)?.day;
    if (link.symbol && !day && id==="markets") {
      setNotice("선택한 종목의 시장 거래일을 아직 확인할 수 없습니다.");
      return;
    }
    // Scope each anchor to this selection. Never reuse an older order or decision ID.
    const stock=link.market && day ? {market:link.market,day,symbol:link.symbol} : undefined;
    if (link.symbol) period.current={...period.current,market:link.market,symbol:link.symbol};
    else if (page==="운용 데스크") period.current={from:period.current.from,to:period.current.to};
    selectTab(id,stock,false);
  }
  function choose(f: Focus) {
    setOwnerAction(null);
    setVerification("");
    if (page === "시장·후보" && f.symbol && (f.symbol !== focus?.symbol || f.market !== focus.market)) position(0);
    setFocus(previous => selectFocus(previous, f));
    setLegacyId(undefined);
  }
  function clearSelection() {
    setHistory([]);
    setOwnerAction(null);
    setVerification("");
    setFocus(null);
    setLegacyId(undefined);
    setEvaluationFilter({});
    if (page==="포트폴리오") {
      period.current={from:period.current.from,to:period.current.to}; resetFrame(n=>n+1);
    }
    if (page!=="AX·보고서") setPreview(false);
  }
  function open(to: Page, f?: Focus, report = false, displayedRow?:Focus) {
    change(to, undefined, f, undefined, displayedRow);
    if (to === "AX·보고서") {
      setAxTab(f && data?.canManageStrategy === true && data.mode !== "live" ? "graph" : "chat");
      setPreview(report);
    }
  }
  function viewOrder(o: Order) {
    if (!data) return;
    const target = orderFocus(data, o);
    open("거래 일지", target ?? undefined);
    if (!target) setLegacyId(o.id);
  }
  function showHolding(h:Snapshot["holdings"][number]) {
    if (!data) return;
    const item=holdingFocus(data,h);
    if (item) open("포트폴리오",item);
    else if(h.market==="KR"||h.market==="US") showStock(h.market,h.symbol,h.name);
    else setNotice("이 종목의 시장을 확인할 수 없습니다.");
  }
  function showStock(market:Focus["market"],symbol:string,name:string) {
    const day=data?.automation?.markets.find(m=>m.market===market)?.day;
    if (day) open("포트폴리오",{market,day,symbol,name});
    else {
      // A missing session day prevents an order anchor, not a symbol-level return query.
      period.current={...period.current,market,symbol};
      change("포트폴리오",undefined,undefined,undefined,undefined,"portfolio");
    }
  }
  function showChart(market:Focus["market"],symbol:string,name:string) {
    const day=data?.automation?.markets.find(m=>m.market===market)?.day;
    if (day) open("시장·후보",{market,day,symbol,name});
    else setNotice("이 종목의 시장 거래일을 확인할 수 없습니다.");
  }
  function review(action: "pause" | "halt") {
    if (data?.canManageStrategy !== true || !data.settingsVersion || data.halted) return;
    change("운영·계좌");
    replaceControl({ action, version: data.settingsVersion });
  }
  useEffect(() => {
    if (data?.canManageStrategy !== true && ownerPages.has(page)) change("운용 데스크");
  }, [data?.canManageStrategy, page]);
  function failure(e: unknown) {
    if (e instanceof HttpError && e.status === 401) logout(e.message);
    else setError(e instanceof Error ? e.message : "요청 실패");
  }
  async function mutate(path: string, payload: unknown, message: string) {
    if (busy) return;
    const started = scope.current;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await request<{started?: boolean} | undefined>(session.base, path, session.token, payload);
      if (started !== scope.current) return;
      if (path === "/api/report") setArchiveRevision((v) => v + 1);
      setNotice(path === "/api/strategy/US/power" && !response?.started ?
        "이미 조회 중이거나 KIS 연결 대기 중입니다. 1분 후 다시 시도하세요." : message);
      watcher.current?.refresh();
    } catch (e) {
      if (started === scope.current) failure(e);
    } finally {
      setBusy(false);
      setVerification("");
      setOwnerAction(null);
    }
  }
  function saveTimes() {
    const source = times ?? data?.reportTimes?.join(", ") ?? "";
    const entries = source.split(/[,\s]+/).filter(Boolean);
    if (
      entries.some((x) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(x)) ||
      new Set(entries).size !== entries.length
    ) {
      setError("중복되지 않는 HH:mm 시각을 쉼표로 구분해 입력하세요.");
      return;
    }
    void mutate(
      "/api/report-times",
      { times: entries },
      "보고서 발행 시각을 저장했습니다.",
    );
  }
  function openApproval(candidate: Candidate) {
    if (!approvalReady || data?.canManageStrategy !== true) return;
    if (candidate.market !== "KR" && candidate.market !== "US") return;
    setFocus({market:candidate.market,day:candidate.tradingDate,symbol:candidate.symbol,name:candidate.name,candidateId:candidate.id});
    setVerification("");
    setOwnerAction({ type: "approve", candidate: { ...candidate }, expectedVersion: data?.settingsVersion });
    setNotice("");
    setError("");
  }
  function verifyOwnerAction() {
    if (!ownerAction || !verification || data?.mode !== "live" || !data.canManageStrategy || !approvalReady) return;
    if (ownerAction.type === "enable") {
      void mutate(
        "/api/live-enable",
        { password: verification, confirm: true },
        "실전 거래 활성화를 확인했습니다.",
      );
      return;
    }
    const candidate = ownerAction.candidate;
    const current = data.candidates.find((x) => x.id === candidate.id);
    if (
      !current || page !== "시장·후보" || !matchesReview(focus, candidate) ||
      !data.liveEnabled ||
      current.symbol !== candidate.symbol ||
      current.market !== candidate.market ||
      current.side !== candidate.side ||
      current.quantity !== candidate.quantity ||
      current.price !== candidate.price ||
      current.tradingDate !== candidate.tradingDate
    ) {
      setError("후보가 갱신됐습니다. 최신 조건을 다시 확인하세요.");
      setVerification("");
      setOwnerAction(null);
      return;
    }
    void mutate(
      "/api/approve",
      { candidateId: candidate.id, expectedVersion: ownerAction.expectedVersion, password: verification },
      candidate.symbol + " 주문 조건을 승인했습니다.",
    );
  }
  const owner = data?.canManageStrategy === true;
  const graph = owner && data?.mode !== "live";
  const showLedger = page === "거래 일지" || page === "보유 자산" || page === "포트폴리오";
  const ledger = data && showLedger ? selectedLedger(data, focus, legacyId) : null;
  const selectedOrder = ledger?.order;
  const balance = ledger?.row?.balance ?? (data && selectedOrder ? orderBalance(data, selectedOrder) : null);
  const ledgerPanel = data && ledger && (focus?.symbol || legacyId) && (
    <Box title={(focus?.name || selectedOrder?.name || focus?.symbol || selectedOrder?.symbol || "기록") + " · " + (focus?.orderId || legacyId ? "주문과 잔고" : "선택한 자산")}>
      <View style={[s.duo, (compact || page==="거래 일지") && s.stacked]}>
        {selectedOrder ? <View style={page==="거래 일지"?undefined:s.flex}>
          <Text style={s.mode}>{[ledger.row?.origin, selectedOrder.side === "buy" ? "매수" : "매도", execution(selectedOrder).status].filter(Boolean).join(" · ")}</Text>
          <Row left="주문 번호" sub={time(selectedOrder.updatedAt)} right={selectedOrder.id} />
          <Row left="주문 가격" right={number(selectedOrder.price) + (selectedOrder.market === "US" ? " USD" : selectedOrder.market === "KR" ? "원" : "")} />
          <Row left="주문 수량" right={number(selectedOrder.quantity) + "주"} />
          <Row left="체결 수량" right={balance?.observedFilled == null ? "확인 전" : number(balance.observedFilled) + "주"} />
          <Row left="미체결 수량" sub="취소된 수량 포함" right={balance?.observedFilled == null ? "확인 전" : number(selectedOrder.quantity - balance.observedFilled) + "주"} />
          {selectedOrder.side === "sell" && <Row left="비용 전 실현손익" right={balance?.observedFilled && selectedOrder.realizedGross != null ?
            number(selectedOrder.realizedGross) + (selectedOrder.market === "US" ? " USD" : selectedOrder.market === "KR" ? " KRW" : "") : "—"} />}
        </View> : (focus?.orderId || legacyId) ? <Text style={[s.note,s.flex]}>선택한 주문이 조회 범위에 없거나 식별 정보가 달라 연결을 확인할 수 없습니다.</Text> : null}
        <View style={page==="거래 일지"?undefined:s.flex}>
          <Text style={s.mode}>{balance?.status || "최근 계좌 잔고"}</Text>
          <Row left="잔고 조회" right={time(balance ? balance.asOf ?? undefined : data.asOf)} />
          <Row left="보유 수량" right={number(balance ? balance.quantity : ledger.holding?.quantity) + "주"} />
          <Row left="원화 평가액" right={money(balance ? balance.valueKrw : ledger.holding?.valueKrw)} />
          <Text style={s.note}>{balance?.detail || "잔고만으로 개별 주문의 체결이나 반영을 확정할 수 없습니다."}</Text>
        </View>
      </View>
      {focus?.symbol && <View style={s.chips}>
        <Button secondary onPress={() => open("시장·후보", focus)}>종목 분석</Button>
        {page !== "포트폴리오" && <Button secondary onPress={() => open("포트폴리오",focus)}>종목 성과</Button>}
        {page !== "보유 자산" && <Button secondary onPress={() => open("보유 자산", focus)}>보유 자산</Button>}
        {selectedOrder && page !== "거래 일지" && <Button secondary onPress={() => open("거래 일지", focus)}>주문·체결 보기</Button>}
        {graph && <Button secondary onPress={() => open("AX·보고서", focus)}>AX에 질문</Button>}
        {graph && <Button secondary onPress={() => open("AX·보고서", focus, true)}>보고서 미리보기</Button>}
      </View>}
      {graph && focus?.decisionRef && <DecisionTrace session={session} onExpired={logout} decision={focus.decisionRef} asOf={focus.asOf} />}
      {page === "거래 일지" && selectedOrder && data.journal?.filter(j => j.orderId === selectedOrder.id)
        .map(j => <Row key={j.id} left={j.event} sub={j.detail} right={time(j.asOf)} />)}
      {page === "거래 일지" && selectedOrder && owner &&
        <LineageBox key={selectedOrder.id} session={session} start={"order:" + selectedOrder.id} onExpired={() => logout()} inline />}
    </Box>
  );
  const latestOrder = data?.orders[0];
  const homeValue = data?.homeValue ?? { krw: data?.navKrw ?? null, basis: data?.navKrw == null ? null : "nav" };
  const shownOrders = data?.orders.filter(o=>page!=="거래 일지" || source==="전체" || orderSource(o)===source) ?? [];
  const tableOrders = (limit = 1000) => (
    <>
      {shownOrders.length ? (
        shownOrders.slice(0, limit).map((o) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={o.symbol + " 주문 상세"}
            accessibilityState={{selected:o===selectedOrder}}
            style={({pressed})=>[s.orderLine,(pressed||o===selectedOrder)&&s.activeNav]}
            key={o.id}
            onPress={() => viewOrder(o)}
          >
            <Row
              left={
                (o.name ? o.name+" · "+o.symbol : o.symbol) +
                " · " +
                (o.side.toLowerCase() === "buy" ? "매수" : "매도")
              }
              sub={
                (o.orderClass === "autonomous" ? "자율 · " : o.orderClass === "directed" ? "지시 · " : "") +
                (o.origin === "owner_chat" ? "AX 주문 " : o.origin === "signal" ? "시그널 주문 " :
                  o.source === "adopted" ? (o.strategyName || "채택 전략") + " 주문 " : o.source === "preopen" ? "장전 AI 주문 " : "주문 ") +
                number(o.quantity) +
                "주 · 체결 " +
                (o.receipt === true && execution(o).tone !== "warn" ? number(o.filled) : "—") +
                "주 · " + (o.tradingDate ?? time(o.updatedAt))
              }
              right={execution(o).status}
              accent={execution(o).tone === "mint"}
            />
          </Pressable>
        ))
      ) : (
        <Text style={s.note}>이 범위에 주문 기록이 없습니다.</Text>
      )}
    </>
  );
  const axis = data?.history || [];
  const firstValue = axis[0]?.valueKrw;
  const performance = axis.map((point) => ({
    ...point,
    valueKrw:
      point.returnPct ??
      (data?.mode === "fixture" && firstValue && point.valueKrw != null
        ? (point.valueKrw / firstValue - 1) * 100
        : null),
  }));
  const hasPerformance =
    performance.filter((point) => point.valueKrw != null).length >= 2;
  const powerAction = data?.mode === "paper" && owner ? {
    busy: busy || link !== "변경 구독",
    onCheck: () => { void mutate("/api/strategy/US/power", {}, "미국 후보의 KIS 매수 가능 수량을 조회합니다."); },
  } : undefined;
  const performancePanel = (tab:PerformanceView) => {
    if (!data) return null;
    const fallback=<View style={s.feature}>
      <Text style={s.peek}>최근 계좌 평가 · {time(data.asOf)}</Text>
      <Text style={s.big}>{money(homeValue.krw)}</Text>
      {homeValue.basis==="assets"&&<Text style={s.note}>순자산 미확인 · 원화 환산 보유 자산 합계</Text>}
      <Text style={s.note}>{hasPerformance?"계좌 수익률 이력":"계좌 평가액 이력"} · 선택한 기간의 성과는 확인할 수 없습니다.</Text>
      <Trend history={hasPerformance?performance:axis} returns={hasPerformance}/>
      {!!data.valuationNote&&<Text style={s.note}>{data.valuationNote}</Text>}
    </View>;
    if (!connected) return <View style={s.column}>
      <Text style={s.warn}>연결 복구 대기 · 마지막 수신 자료입니다.</Text>{fallback}
    </View>;
    return <PerformanceFrame key={[tab,frameVersion,lightCharts].join("/")} session={session} data={data}
      tab={tab} light={lightCharts} refresh={chartRefresh} fallback={fallback}
      selection={period.current}
      onExpired={logout} onNavigate={navigatePerformance}
      onRange={range=>{
        period.current=range;
        if (tab!=="home" && focus?.symbol && (focus.symbol!==range.symbol || focus.market!==range.market)) {
          setFocus(null); setLegacyId(undefined); setHistory([]);
        }
      }}/>
  };
  const home = data && page === "운용 데스크" && (
    <>
      <IndexStrip tape={data.tape}/>
      <UnifiedDesk data={data} session={session} focus={focus} onFocus={choose} onOpen={open} onExpired={logout}
        onRowOpen={(to,row,report) => open(to,row,report,row)}
        stackCards={stackCards} overview={performancePanel("home")}
        summary={<View style={[s.duo,stackCards&&s.stacked]}>
          <View style={stackCards?undefined:s.flex}>
            <Box title="보유 자산">
              <Row left="원화 현금" right={money(data.accountDetails?.cash?.KRW)}/>
              {[...data.holdings].sort((a,b)=>(b.valueKrw??-1)-(a.valueKrw??-1)).slice(0,5).map(h=>
                <Pressable key={h.market+h.symbol} accessibilityRole="button" accessibilityLabel={h.name+" 종목 성과"}
                  style={({pressed})=>pressed&&s.activeNav} onPress={()=>showHolding(h)}>
                  <Row left={h.name} sub={h.symbol+" · "+number(h.quantity)+"주"}
                    right={money(h.valueKrw)+"  ·  "+(h.weightPct==null?"—":number(h.weightPct)+"%")}/>
                </Pressable>)}
              <Text style={s.note}>{data.holdings.length?"원화 평가액순 · 최대 5종목":"조회된 보유 종목이 없습니다."}</Text>
              <Button secondary onPress={()=>change("보유 자산")}>{"전체 "+data.holdings.length+"종목 · 자산 구성"}</Button>
            </Box>
          </View>
          <View style={stackCards?undefined:s.flex}>
            <Box title="최근 주문">
              {tableOrders(4)}
              <Button secondary onPress={()=>change("거래 일지")}>거래 일지 전체 보기</Button>
            </Box>
          </View>
        </View>}
        compact={compact} list={list} onList={setList} />
      <Button secondary onPress={() => setExpanded(!expanded)}>{expanded ? "상세 내역 접기" : "자동운용 상세 · 계좌 요약 보기"}</Button>
      {expanded && <>
      <AutomationStatus status={data.automation}
        onEvaluation={data.canManageStrategy === true ? (market, day) => change("AI 판단 평가", {market, day}) : undefined}
        powerAction={powerAction} />
      {data.canManageStrategy === true && data.mode !== "live" && <DecisionTrace session={session} onExpired={logout} />}
      <View style={[s.duo, compact && s.stacked]}>
        <View style={[s.feature, s.flex]}>
          <Text style={s.peek}>원화 환산 평가액</Text>
          <Text style={s.big}>{homeValue.krw == null ? "자료 대기" : money(homeValue.krw)}</Text>
          {homeValue.basis === "assets" ? <Text style={s.noteLight}>계좌 순자산 자료가 없어 보유 자산 합계로 표시합니다.</Text> : null}
          {data.returnPct != null ? (
            <View style={s.inlineRow}>
              <Text style={data.returnPct < 0 ? s.loss : s.gain}>{pct(data.returnPct)}</Text>
              <Text style={s.noteLight}>기간 수익률</Text>
            </View>
          ) : (
            <Text style={s.noteLight}>기간 수익률 계산에는 연속된 증권사 순자산 기록과 기간별 순입출금 확인이 필요합니다.</Text>
          )}
          <Trend history={axis} />
        </View>
        <View style={[s.emphasis, s.flex]}>
          <Text style={s.sectionKicker}>최근 주문</Text>
          <Text style={s.featureTitle}>
            {latestOrder ? latestOrder.name || latestOrder.symbol : "주문 대기"}
          </Text>
          {latestOrder?.name ? <Text style={s.lightBody}>{latestOrder.symbol}</Text> : null}
          <Text style={s.lightBody}>
            {latestOrder
              ? (latestOrder.side.toLowerCase() === "buy" ? "매수 · " : "매도 · ") +
                execution(latestOrder).status + " · 체결 " +
                (latestOrder.receipt && execution(latestOrder).tone !== "warn" ? number(latestOrder.filled) : "—") +
                " / " +
                number(latestOrder.quantity) +
                "주"
              : "서버가 기록한 주문이 여기에 표시됩니다."}
          </Text>
          <Button
            onPress={() => latestOrder ? viewOrder(latestOrder) : change("거래 일지")}
          >
            주문 추적
          </Button>
        </View>
      </View>
      <View style={[s.duo, compact && s.stacked]}>
        <View style={s.flex}>
          <Box title="보유 자산">
            <AssetAllocation data={data} compact onStock={showStock}/>
            <Button secondary onPress={() => change("보유 자산")}>
              전체 보기
            </Button>
          </Box>
        </View>
        <View style={[s.flex, s.column]}>
          <Box title="운용 상태">
            {data.halted ? <Row left="비상 정지" sub="모든 신규 주문" right="정지 중" /> : null}
            <Row left="자율 주문" sub="AI가 정한 주문" right={data.running ? "허용" : "일시중지"} />
            <Row left="장전 후보" sub="국내·미국" right={data.candidates.length + "건"} />
            <Row left="최근 평가서" right={data.reports[0]?.title || "발행 대기"} />
            <Button secondary onPress={() => change("운영·계좌")}>
              계좌 관리
            </Button>
          </Box>
        </View>
      </View>
      </>}
    </>
  );
  return (
    <ApprovalGate ready={approvalReady}>
    <DeskViewport.Provider value={viewport}>
    <View style={s.frame} key={scope.current} onLayout={e => {
      const {width, height} = e.nativeEvent.layout;
      if (width > 0 && height > 0) setClient({width, height});
    }}>
      <View style={[s.rail, compact && s.narrowRail]}>
        <View style={[s.inlineRow,compact&&s.center]}>
          <Text style={s.logo}>↗</Text>
          {!compact && <Text style={s.brand}>KIS AI Trading</Text>}
        </View>
        <ScrollView style={s.navScroll} contentContainerStyle={s.navList}>
          {routes.map(({group,index,tabs:entries}) => {
            const item = entries[0].id, active = activeGroup?.group === group;
            return (
              <Pressable accessibilityRole="button" accessibilityLabel={group}
                accessibilityState={{selected:active}} key={group}
                onFocus={() => setFocusedMenu(item)}
                onBlur={() => setFocusedMenu(current => current === item ? null : current)}
                onPress={() => selectTab(item)}
                onAccessibilityTap={() => selectTab(item)}
                style={({pressed})=>[s.navButton,compact&&s.narrowNav,(active||pressed)&&s.activeNav,focusedMenu === item && s.focusedNav]}>
                <Text style={[s.navIcon,active&&s.activeNavText]}>{navGlyphs[index]}</Text>
                <Text style={[s.navText,compact&&s.railStatus,active && s.activeNavText]}>{compact?shortGroups[index]:group}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <View style={s.railFooter}>
          <View style={s.railTools}>
            {!compact && <Text style={s.railStatus}>{link}</Text>}
            <Pressable accessibilityRole="button" accessibilityLabel="계좌 상태 새로고침"
              disabled={refreshing} accessibilityState={{ busy: refreshing, disabled: refreshing }}
              onPress={refreshAccount} onAccessibilityTap={refreshing ? undefined : refreshAccount}>
              <Text style={s.refresh}>{refreshing ? "조회 중" : "새로고침"}</Text>
            </Pressable>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="로그아웃" style={s.logout}
            onPress={() => {
              void request(
                session.base,
                "/api/logout",
                session.token,
                {},
              ).catch(() => {});
              logout();
            }}
          >
            <Text style={s.railStatus}>로그아웃</Text>
          </Pressable>
          <ReleaseButton active={page === "공지사항"} available={!!update.offer && update.phase === "ready"}
            open={() => change("공지사항")} />
        </View>
      </View>
      <View style={s.content}>
        <View style={s.topbar}>
          <View style={[s.inlineRow,s.flex]}>
            <Text accessibilityRole="header" style={[s.heading,compact&&s.smallHeading]}>{activeGroup?.group ?? page}</Text>
            <Text style={[s.accountMode,data?.mode==="live"&&s.alertMode]}>{data ? modes[data.mode] : "계좌 확인 중"}</Text>
            <View style={s.flex}>
              <Text style={approvalReady && !data?.halted ? s.navText : s.error}>
                {!connected ? link + " · 승인 대기" : data?.automation?.workerDelayed ? "운용 지연 · 승인 대기" : data?.automation?.permission || "주문 상태 확인 중"}
              </Text>
              <Text style={s.stamp}>{connected ? data?.automation?.heartbeat || "최근 계좌 조회 " + time(data?.asOf) : "마지막 수신 " + time(receivedAt)}</Text>
            </View>
          </View>
          {(page==="포트폴리오"||page==="운용 데스크")&&<Pressable accessibilityRole="button"
            accessibilityLabel={"성과 차트 테마 · "+(lightCharts?"어둡게":"밝게")}
            style={s.themeButton} onPress={()=>setLightCharts(v=>!v)}>
            <Text style={s.railStatus}>{lightCharts?"☾":"☼"} 성과 차트 테마</Text>
          </Pressable>}
          {data && owner && !data.halted ? <View style={s.chips}>
            {data.running && <Button secondary disabled={!data.settingsVersion} onPress={() => review("pause")}>일시 정지</Button>}
            <Button secondary danger disabled={!data.settingsVersion} onPress={() => review("halt")}>비상 정지</Button>
          </View> : <Button secondary onPress={() => change("운영·계좌")}>운영·계좌</Button>}
        </View>
        {tabs.length > 1 && <View style={s.tabBar}>{tabs.map(tab => (
          <Pressable key={tab.id} accessibilityRole="tab" accessibilityState={{selected:tab.id===current}}
            accessibilityLabel={tab.title} style={({pressed})=>[s.tab,tab.id===current&&s.currentTab,pressed&&s.activeNav]}
            onPress={()=>selectTab(tab.id)}>
            <Text style={[s.navText,tab.id===current&&s.activeNavText]}>{tab.title}</Text>
          </Pressable>
        ))}</View>}
        {page!=="운용 데스크" && data?.tape && <View style={s.ticker}><TapeStrip tape={data.tape} /><Text style={s.stamp}>계좌 {time(data.asOf)}</Text></View>}
        <ScrollView
          ref={pageScroll} scrollEventThrottle={64}
          onScroll={e => { scrollY.current = Math.max(0,e.nativeEvent.contentOffset.y); }}
          onContentSizeChange={(_, height) => {
            const y = restoreY.current;
            if (y !== null && height > y) {
              pageScroll.current?.scrollTo({y, animated:false});
              restoreY.current = null;
            }
          }}
          contentContainerStyle={[s.main, compact && s.compactMain]}
          keyboardShouldPersistTaps="handled"
        >
          {(focus || legacyId) && page !== "운용 데스크" && page !== "운영 점검" && <View style={s.chips}>
              {history.length > 0 && <Pressable accessibilityRole="button"
                accessibilityLabel={history[history.length-1].page+" 돌아가기"} onPress={back}
                style={({pressed}) => [s.returnLink, pressed && s.activeNav]}>
                <Text style={s.returnIcon}>←</Text>
              </Pressable>}
              <Text style={s.mode}>{focus ? [market(focus.market),focus.day,focus.symbol,focus.origin].filter(Boolean).join(" · ") : legacyId}</Text>
              <Button secondary onPress={clearSelection}>선택 해제</Button>
          </View>}
          {notice ? (
            <Text accessibilityLiveRegion="polite" style={s.notice}>
              {notice}
            </Text>
          ) : null}
          {error ? (
            <View style={s.alert}>
              <Text accessibilityRole="alert" style={s.error}>
                {error}
              </Text>
              <Button secondary onPress={() => watcher.current?.refresh()}>
                상태 다시 조회
              </Button>
            </View>
          ) : null}
          {page === "공지사항" && <ReleaseNotices server={data?.release} update={update} busy={busy} />}
          {!data && page !== "공지사항" && (
            <View style={s.loading}>
              <ActivityIndicator color={theme.mint} />
              <Text style={s.noteLight}>계좌 상태를 확인하고 있습니다.</Text>
            </View>
          )}
          {data && (
            <>
              {!data.ready ? (
                <Text style={s.warn}>
                  계좌 연결 대기 · 운영·계좌에서 상태를 확인하세요.
                </Text>
              ) : null}
              {page === "운용 데스크" && home}
              {page === "운영 점검" && data.canManageStrategy === true && (
                <UnifiedDesk data={data} session={session} focus={focus} onFocus={choose} onOpen={open}
                  onExpired={logout} compact={compact} checksOnly powerAction={powerAction} />
              )}
              {page==="보유 자산" && ledgerPanel}
              {data.canManageStrategy === true && page === "AI 판단 평가" && (
                <EvaluationView key={[data.mode, evaluationFilter.market, evaluationFilter.day].join("/")}
                  tab={current==="statements"?"nav":current==="aiPerformance"?"cohorts":current==="evaluations"?"summary":"trace"}
                  session={session} mode={data.mode} onExpired={logout} initial={evaluationFilter} />
              )}
              {data.canManageStrategy === true && (page === "전략 만들기" || page === "전략 보관함") && (
                <StrategyLab session={session} mode={page === "전략 보관함" ? "library" : "make"} onExpired={logout} onOpen={() => change("전략 만들기")} onSignals={() => change("시그널")} openRequest={labOpen} />
              )}
              {data.canManageStrategy === true && page === "추천 전략" && (
                <RecommendedView session={session} onExpired={logout} onOpenStrategy={(id) => { setLabOpen({ id, n: Date.now() }); change("전략 만들기"); }} />
              )}
              {page === "구루 포트폴리오" && <GurusView session={session} onExpired={logout} />}
              {page === "공시 보드" && <DisclosuresView session={session} onExpired={logout} />}
              {data.canManageStrategy === true && data.mode !== "live" && page === "AI 운영" && <OntologyHealth session={session} onExpired={logout} />}
              {data.canManageStrategy === true && page === "AI 운영" && <AiOps session={session} onExpired={logout} />}
              {data.canManageStrategy === true && page === "관심종목" && (
                <Watchlist session={session} onExpired={logout} onChart={showChart} />
              )}
              {page === "이벤트 캘린더" && <CalendarView session={session} onExpired={logout} />}
              {data.canManageStrategy === true && page === "시그널" && (
                <SignalsView session={session} onExpired={logout} onChart={showChart} />
              )}
              {openedStrategy && data.canManageStrategy === true && (
                <View style={page === "전략 설정" ? undefined : {display: "none"}}>
                  <StrategySettings target={page === "전략 설정" ? focus?.market : undefined} session={session} onExpired={logout} active={page === "전략 설정"} fixture={data.mode === "fixture"} />
                </View>
              )}
              {page === "포트폴리오" && (
                <>
                  {performancePanel(current==="compare"?"compare":current==="profitCalendar"?"calendar":"overview")}
                  {ledgerPanel}
                  {current==="portfolio" && <>
                  <Box title="최근 계좌 평가">
                    <Row left="증권사 순자산" sub={time(data.asOf)} right={money(data.navKrw)}/>
                    {data.valuationNote && <Text style={s.note}>{data.valuationNote}</Text>}
                  </Box>
                  {data.accountDetails?.cash ||
                  data.accountDetails?.overseasSecuritiesKrw != null ? (
                    <Box title="확인된 계좌 잔액">
                      <Row
                        left="원화 현금"
                        right={money(data.accountDetails?.cash?.KRW)}
                      />
                      <Row
                        left="달러 현금"
                        right={
                          data.accountDetails?.cash?.USD == null
                            ? "—"
                            : number(data.accountDetails.cash.USD) + " USD"
                        }
                      />
                      <Row
                        left="해외 유가증권 원화 평가"
                        right={money(
                          data.accountDetails?.overseasSecuritiesKrw,
                        )}
                      />
                    </Box>
                  ) : null}
                  <Box title="보유 종목과 비중">
                    {data.holdings.length ? (
                      data.holdings.map((h) => (
                        <Pressable
                          key={h.market + h.symbol}
                          accessibilityRole="button"
                          onPress={() => showHolding(h)}
                        >
                          <Row
                            left={h.name}
                            sub={
                              market(h.market) +
                              " · " +
                              h.symbol +
                              " · " +
                              number(h.quantity) +
                              "주"
                            }
                            right={
                              h.weightPct == null
                                ? "—"
                                : number(h.weightPct) + "%"
                            }
                          />
                        </Pressable>
                      ))
                    ) : (
                      <Text style={s.note}>조회된 보유 종목이 없습니다.</Text>
                    )}
                    <Row left="현금 · 원화 환산" right={money(data.cashKrw)} />
                  </Box>
                  </>}
                </>
              )}
              {page === "보유 자산" && (
                <Box title="자산 구성">
                  <AssetAllocation data={data} onStock={showStock}/>
                  <Button secondary onPress={() => change("포트폴리오")}>계좌 성과 분석</Button>
                </Box>
              )}
              {page === "시장·후보" && (
                <>
                  <MarketView data={data} session={session} busy={busy || !approvalReady || !owner} onApprove={openApproval} onExpired={logout}
                    focus={focus} onFocus={choose} onOpen={open} />
                  {!focus?.symbol && <MarketQuotes tape={data.tape} />}
                  {!focus?.symbol && <MarketOverview session={session} onExpired={logout} />}
                </>
              )}
              {page === "거래 일지" && (
                <>
                  <View style={s.chips}>{orderSources.filter(label=>label==="전체"||source===label||data.orders.some(o=>orderSource(o)===label)).map(label=>
                    <Button key={label} selected={source===label} secondary={source!==label}
                      onPress={()=>{clearSelection();setSource(label);}}>{label}</Button>)}
                  </View>
                  <View style={[s.duo,stackCards&&s.stacked]}>
                    {stackCards&&ledgerPanel}
                    <View style={stackCards?undefined:s.flex}>
                      <Box title={"거래 일지 · "+shownOrders.length+"건"}>
                        {data.canManageStrategy === true && <Button secondary onPress={() => change("AI 판단 평가")}>AI 판단 평가 보기</Button>}
                        {tableOrders()}
                      </Box>
                    </View>
                    {!stackCards&&<View style={s.orderDetail}>{ledgerPanel || <Box title="주문 상세">
                      <Text style={s.note}>주문을 선택하면 접수, 체결, 잔고 반영과 근거 기록을 확인할 수 있습니다.</Text>
                    </Box>}</View>}
                  </View>
                </>
              )}
              {page === "AX·보고서" && (
                <>
                  {axTab==="graph"&&data.canManageStrategy===true&&data.mode!=="live" ? <GraphRead session={session} onExpired={logout}
                    draft={focus ? inquiry(focus) : undefined} preview={preview} onRelease={clearSelection}/> :
                    axTab!=="reports" ? <ChatView session={session} owner={data.canManageStrategy===true} onOpenReport={id=>{setOpenedChatReport(id);setAxTab("reports");}} /> : <>
                  {data.dailySchedule && (
                    <Box title="정기 발행 일정">
                      <Row left="자동 발행" right={data.scheduledReportsEnabled === false ? "중지" : "활성"} />
                      {data.canManageStrategy && <ReportSettings session={session} />}
                      {data.scheduledReportsEnabled !== false && data.dailySchedule.map((slot) => (
                        <Row key={slot.kind} left={slot.title} sub="한국 거래일 · KST" right={slot.time} />
                      ))}
                      {data.scheduledReportsEnabled !== false && data.reportDelays?.map((delay) => (
                        <Text key={delay.kind + delay.day} style={s.note}>
                          {delay.day} {data.dailySchedule?.find((slot) => slot.kind === delay.kind)?.title} · {delay.message}
                        </Text>
                      ))}
                    </Box>
                  )}
                  <Box title="평가서 보관함">
                    <Button
                      secondary
                      disabled={busy}
                      onPress={() =>
                        void mutate(
                          "/api/report",
                          {},
                          "평가서 발행을 요청했습니다.",
                        )
                      }
                    >
                      지금 평가서 생성
                    </Button>
                  </Box>
                  <ArchiveView session={session} initialId={openedChatReport}
                    refreshKey={`${archiveRevision}:${data.reports[0]?.id ?? ""}:${data.reports[0]?.analysisStatus ?? ""}:${data.reports[0]?.asOf ?? ""}`} />
                  </>}
                </>
              )}
              {page === "운영·계좌" && (
                <>
                  <OrderControls key={ticket}
                    data={data} session={session} initial={control}
                    {...controlReplies(nextControl, ticket, message => {
                      if (control) replaceControl();
                      setNotice(message);
                      watcher.current?.refresh();
                    }, failure)} />
                  <Box title="연결 상태">
                    <Row left="선택 환경" right={modes[data.mode]} />
                    <Row left="홈 서버" right={session.base} />
                    <Row left="화면 수신" right={link} />
                    <Row
                      left="자율 주문"
                      right={data.halted ? "비상 정지 중" : data.running ? "허용" : "일시중지"}
                    />
                    <Row
                      left="KIS API 키"
                      right={data.ready ? "등록됨" : "등록 대기"}
                    />
                    <Row left="최근 계좌 조회" right={time(data.asOf)} />
                    {([["trading-KR","국내 판단·주문 최근 상태"],["trading-US","미국 판단·주문 최근 상태"],["report-model","보고서 작업 최근 상태"]]).map(([key,label]) => {
                      const record = data.state?.find((item) => item.key === key);
                      return <Row key={key} left={label} sub={record ? time(record.updatedAt) : undefined} right={record?.value?.message || "기록 대기"} />;
                    })}
                  </Box>
                  <Box title="추가 일반 평가서 예약">
                    <Text style={s.note}>
                      한국 시간 기준으로 여러 시각을 쉼표로 구분하세요.
                    </Text>
                    <TextInput
                      accessibilityLabel="평가서 발행 시각"
                      value={times ?? data.reportTimes?.join(", ") ?? ""}
                      onChangeText={setTimes}
                      style={s.input}
                      placeholderTextColor={theme.muted} placeholder="예: 16:10"
                    />
                    <Button secondary disabled={busy} onPress={saveTimes}>
                      예약 시각 저장
                    </Button>
                    <Row left="AX로 만든 보고서 일정" sub="AX 대화에서 추가·삭제"
                      right={data.reportPlans?.map((p) => p.text).join(" / ") || "없음"} />
                  </Box>
                  {data.mode === "live" && owner && (
                    <Box title="실전 거래 권한">
                      <Row
                        left="오너 활성화"
                        right={data.liveEnabled ? "활성화됨" : "승인 대기"}
                      />
                      {!data.liveEnabled && (
                        <Button
                          secondary
                          disabled={busy || !approvalReady}
                          onPress={() => {
                            setVerification("");
                            setOwnerAction({ type: "enable" });
                          }}
                        >
                          실전 거래 활성화 검토
                        </Button>
                      )}
                    </Box>
                  )}
                </>
              )}
              {ownerAction && data.mode === "live" && owner && approvalReady && (
                <Box
                  title={
                    ownerAction.type === "enable"
                      ? "실전 거래 활성화 확인"
                      : "실전 주문 승인 확인"
                  }
                >
                  {ownerAction.type === "approve" ? (
                    <>
                      <Row
                        left={ownerAction.candidate.name}
                        right={ownerAction.candidate.symbol}
                      />
                      <Row
                        left="시장 · 거래일"
                        right={
                          market(ownerAction.candidate.market) +
                          " · " +
                          ownerAction.candidate.tradingDate
                        }
                      />
                      <Row
                        left={
                          ownerAction.candidate.side === "buy"
                            ? "매수 수량"
                            : "매도 수량"
                        }
                        right={number(ownerAction.candidate.quantity) + "주"}
                      />
                      <Row
                        left="지정가"
                        right={
                          number(ownerAction.candidate.price) +
                          " " +
                          (ownerAction.candidate.market === "US"
                            ? "USD"
                            : "KRW")
                        }
                      />
                      <Text style={s.note}>
                        이 조건을 승인하면 홈 서버가 실전 계좌에 주문할 수
                        있습니다.
                      </Text>
                    </>
                  ) : (
                    <Text style={s.note}>
                      이 계좌에서 승인한 후보의 실제 자금 매매를 허용합니다.
                    </Text>
                  )}
                  <TextInput
                    accessibilityLabel="오너 비밀번호 재확인"
                    secureTextEntry
                    value={verification}
                    onChangeText={setVerification}
                    placeholderTextColor={theme.muted} placeholder="오너 비밀번호 재확인"
                    style={s.input}
                  />
                  <View style={s.chips}>
                    <Button
                      disabled={busy || !verification}
                      onPress={verifyOwnerAction}
                    >
                      {ownerAction.type === "enable"
                        ? "실전 활성화 확인"
                        : "이 실전 주문 승인"}
                    </Button>
                    <Button
                      secondary
                      disabled={busy}
                      onPress={() => {
                        setVerification("");
                        setOwnerAction(null);
                      }}
                    >
                      취소
                    </Button>
                  </View>
                </Box>
              )}
            </>
          )}
        </ScrollView>
      </View>
      {data && <AxDock session={session} owner={data.canManageStrategy === true} hidden={page === "AX·보고서" || page === "공지사항"}
        context={() => ({ page: pageKey[page] ?? "home", title: page, ...(page === "시장·후보" && focus?.symbol ?
          {market:focus.market, symbol:focus.symbol, name:focus.name ?? focus.symbol} : {}) })}
        onNavigate={(to) => { if ((menus as readonly string[]).includes(to)) change(to as Page); }}
        onOpenReport={(id) => { selectTab("reports"); setOpenedChatReport(id); }} />}
    </View>
    </DeskViewport.Provider>
    </ApprovalGate>
  );
}
export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [login, setLogin] = useState({ base: defaultServerAddress, error: "" });
  const logout = React.useCallback((message = "") => {
    setLogin({ base: session?.base ?? defaultServerAddress, error: message });
    setSession(null);
  }, [session]);
  return session ? (
    <Dashboard session={session} logout={logout} />
  ) : (
    <Authentication initialBase={login.base} initialError={login.error} onSession={setSession} />
  );
}

const s = StyleSheet.create({
  loginBackground: { flex: 1, backgroundColor: theme.background },
  loginPage: {
    padding: 48,
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  loginText: { width: "100%", maxWidth: 540, marginBottom: 22 },
  brand: { color: theme.text, fontWeight: "700", fontSize: 16 },
  logo:{backgroundColor:theme.mint,color:theme.nav,fontWeight:"800",fontSize:23,width:32,height:32,lineHeight:30,textAlign:"center",borderRadius:9},
  center:{justifyContent:"center"},
  loginTitle: { fontSize: 39, fontWeight: "700", color: theme.text, marginTop: 10 },
  loginDescription: { fontSize: 15, color: theme.muted, marginTop: 8 },
  loginForm: {
    width: "100%",
    maxWidth: 540,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 10,
    padding: 24,
    backgroundColor: theme.panel,
    gap: 10,
  },
  label: { fontSize: 13, color: theme.text, fontWeight: "600" },
  input: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: theme.field,
    borderColor: theme.fieldBorder,
    borderWidth: 1,
    borderRadius: 5,
    minHeight: 40,
    color: theme.text,
    fontSize: 15,
  },
  longInput: { minHeight: 80, textAlignVertical: "top" },
  error: { color: theme.danger, fontSize: 14 },
  alert: {
    backgroundColor: theme.alert,
    padding: 14,
    borderRadius: 6,
    gap: 8,
    marginBottom: 12,
  },
  frame: { flex: 1, flexDirection: "row", backgroundColor: theme.background },
  rail: {
    width: 198,
    paddingHorizontal: 14,
    paddingVertical: 16,
    borderRightWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.nav,
  },
  narrowRail: { width: 94, paddingHorizontal: 8 },
  navScroll: { flex: 1, minHeight: 0 },
  navList: { gap: 4, paddingTop: 14 },
  navButton: { flexDirection:"row",alignItems:"center",gap:13, minHeight:44,paddingHorizontal:12,paddingVertical:9,borderRadius:9,borderWidth:1,borderColor:"transparent" },
  narrowNav:{flexDirection:"column",paddingVertical:5,paddingHorizontal:4,gap:2},
  navIcon:{fontFamily:"Segoe MDL2 Assets",fontSize:17,color:theme.muted},
  activeNav: { backgroundColor: theme.selected },
  focusedNav: { borderColor: theme.focus },
  navText: { color: theme.muted, fontSize: 14 },
  activeNavText: { color: theme.mint, fontWeight: "700" },
  railFooter: { marginTop: "auto", paddingTop: 8, gap: 3,borderTopWidth:1,borderColor:theme.border },
  logout:{paddingVertical:6,paddingHorizontal:4},
  railTools: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 5 },
  refresh: { color: theme.mint, fontSize: 12, fontWeight: "600", paddingVertical: 5 },
  railStatus: { color: theme.muted, fontSize: 12 },
  content: { flex: 1, minWidth: 0 },
  topbar: {
    minHeight:60,
    backgroundColor:theme.nav,
    paddingVertical: 7,
    paddingHorizontal: 22,
    borderBottomWidth: 1,
    borderColor: theme.border,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 10,
  },
  accountMode:{color:theme.mint,fontSize:12,fontWeight:"700",paddingHorizontal:9,paddingVertical:7,borderRadius:7,backgroundColor:theme.selected},
  alertMode:{backgroundColor:theme.alert,color:theme.danger},
  themeButton:{paddingHorizontal:6,paddingVertical:10},
  tabBar:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",paddingHorizontal:18,gap:9,borderBottomWidth:1,borderColor:theme.border,backgroundColor:theme.nav},
  tab:{paddingVertical:12,paddingHorizontal:12,minHeight:43,borderBottomWidth:2,borderColor:"transparent"},
  currentTab:{borderColor:theme.mint},
  ticker: {flexDirection: "row", alignItems:"center",paddingHorizontal:18,gap:10,backgroundColor:theme.nav},
  mode: { fontSize: 13, color: theme.mint, fontWeight: "700", flexShrink: 1, alignSelf:"center" },
  stamp: { fontSize: 12, color: theme.muted, flexShrink: 0 },
  main: { paddingHorizontal: 22, paddingTop: 18, paddingBottom:74, gap:16 },
  heading: { color: theme.text, fontSize: 22, fontWeight: "700" },
  smallHeading:{fontSize:19},
  returnLink: { width: 34, height: 34, justifyContent: "center", alignItems: "center", borderRadius: 6 },
  returnIcon: { fontSize: 22, color: theme.mint },
  duo: { flexDirection: "row", gap: 14 },
  orderDetail:{width:"43%",minWidth:332},
  orderLine:{paddingHorizontal:8,borderRadius:8},
  compactMain: { paddingHorizontal: 14 },
  stacked: { flexDirection: "column" },
  flex: { flex: 1, minWidth: 0 },
  feature: {
    backgroundColor: theme.panel,
    padding: 20,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: theme.border,
  },
  emphasis: {
    backgroundColor: theme.panel,
    padding: 20,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: theme.border,
    alignItems: "flex-start",
    gap: 15,
  },
  peek: { color: theme.muted, fontSize: 14 },
  big: { color: theme.text, fontSize: 34, fontWeight: "700", marginTop: 3 },
  gain: { color: theme.mint, fontSize: 18, fontWeight: "700", marginVertical: 5 },
  sectionKicker: { fontSize: 13, color: theme.muted },
  featureTitle: { fontSize: 27, color: theme.text, fontWeight: "700" },
  lightBody: { fontSize: 15, color: theme.muted },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderColor: theme.border,
  },
  rowLeft: { flex: 1, minWidth: 0 },
  rowTitle: { color: theme.text, fontSize: 15, fontWeight: "600" },
  rowSub: { color: theme.muted, fontSize: 12, marginTop: 3 },
  rowValue: {
    color: theme.text,
    fontSize: 14,
    fontWeight: "600",
    maxWidth: "55%",
    textAlign: "right",
  },
  positive: { color: theme.mint },
  note: { color: theme.muted, fontSize: 13, lineHeight: 20 },
  noteLight: { color: theme.muted, fontSize: 12 },
  inlineRow: { flexDirection: "row", alignItems: "center", gap: 16 },
  column: { gap: 14 },
  loss: { color: theme.down, fontSize: 18, fontWeight: "700", marginVertical: 5 },
  warn: {
    backgroundColor: theme.caution,
    padding: 10,
    color: theme.focus,
    borderRadius: 4,
  },
  notice: {
    padding: 12,
    color: theme.mint,
    backgroundColor: theme.selected,
    borderRadius: 4,
  },
  loading: { gap: 12, alignItems: "flex-start", padding: 20 },
  chips: { flexDirection: "row", gap: 8, flexWrap: "wrap", marginVertical: 3, alignItems:"center" },
  answer: { padding: 12, backgroundColor: theme.assistantMessage, borderRadius: 4, gap: 8 },
  answerText: { fontSize: 15, color: theme.text, lineHeight: 24 },
  plot: { height: 76, marginTop: 7, overflow: "hidden" },
  gridLine: {
    position: "absolute",
    height: 1,
    backgroundColor: theme.border,
    left: 0,
    right: 0,
  },
  plotLine: { position: "absolute", backgroundColor: theme.mint, height: 2 },
  spaceBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
    backgroundColor: theme.button,
    paddingHorizontal: 5,
    borderRadius: 3,
  },
});
