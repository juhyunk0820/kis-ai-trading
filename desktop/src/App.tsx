import React, { useEffect, useRef, useState } from "react";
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
  Session,
  Snapshot,
} from "./connection";
import { defaultServerAddress, HttpError, request, serverAddress, signIn, watch } from "./connection";

import { Button, Box } from "./controls";
import { MarketView } from "./MarketView";
import { MarketQuotes, TapeStrip } from "./MarketTape";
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
import { NavGroup } from "./NavGroup";
import { groupOpen, toggleGroup, visitGroup, type NavFold } from "./ui-motion";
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
const orderStates: Record<string, string> = {
  intent: "의도 기록",
  submitted: "접수",
  accepted: "접수",
  working: "진행 중",
  partial: "부분체결",
  partially_filled: "부분체결",
  filled: "전량 체결",
  cancelled: "취소",
  canceled: "취소",
  rejected: "거절",
  unknown: "최종 상태 확인 필요",
  pending: "대기",
  planned: "판단 저장",
  sending: "전송 중",
  open: "접수",
  uncertain: "전송 결과 확인 중",
};
const market = (key: string) =>
  ({ KR: "국내", US: "미국", KRX: "국내", NASDAQ: "미국" })[key] || key;
const menus = [
  "운용 데스크", "시그널", "포트폴리오", "보유 자산", "시장·후보", "관심종목", "이벤트 캘린더", "공시 보드", "구루 포트폴리오",
  "추천 전략", "전략 만들기", "전략 보관함", "전략 설정", "거래 일지", "AI 판단 평가", "AX·보고서", "운영·계좌", "AI 운영", "공지사항",
] as const;
type Page = (typeof menus)[number];
// Page ids the server understands in the AX panel's screen context (same names as the web pages).
const pageKey: Partial<Record<Page, string>> = {
  "AI 판단 평가": "evaluations",
  "운용 데스크": "home", "시그널": "signals", "추천 전략": "recommended", "전략 만들기": "lab", "전략 보관함": "library", "전략 설정": "strategy",
  "시장·후보": "markets", "포트폴리오": "portfolio", "보유 자산": "assets", "거래 일지": "journal", "AX·보고서": "ax", "운영·계좌": "account",
  "구루 포트폴리오": "gurus", "공시 보드": "disclosures", "관심종목": "watchlist", "이벤트 캘린더": "calendar", "AI 운영": "aiops",
};
// Renewal IA: pages are grouped under the six top-level menus.
const ownerPages = new Set<Page>(["시그널", "추천 전략", "전략 만들기", "전략 보관함", "전략 설정", "관심종목", "AI 운영", "AI 판단 평가"]);
const menuGroups: ReadonlyArray<readonly [string, readonly Page[]]> = [
  ["홈", ["운용 데스크"]],
  ["시그널", ["시그널"]],
  ["전략", ["추천 전략", "전략 만들기", "전략 보관함", "전략 설정"]],
  ["시장", ["시장·후보", "관심종목", "이벤트 캘린더", "공시 보드", "구루 포트폴리오"]],
  ["내 투자", ["포트폴리오", "보유 자산", "거래 일지", "AI 판단 평가", "AX·보고서"]],
  ["설정", ["운영·계좌", "AI 운영"]],
];
const groupOfPage = (page: Page) => menuGroups.find(([, items]) => items.includes(page))?.[0];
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
  const historyPoints = history.filter(
    (x) => typeof x.valueKrw === "number" && Number.isFinite(x.valueKrw),
  );
  const values = historyPoints.map((x) => x.valueKrw as number);
  if (values.length < 2)
    return (
      <Text style={s.note}>
        비교할 평가 기록이 두 건 이상 쌓이면 추이를 표시합니다.
      </Text>
    );
  const min = values.reduce((a, b) => Math.min(a, b)),
    max = values.reduce((a, b) => Math.max(a, b)),
    height = 76;
  const ys = values.map((v) =>
    max === min
      ? height / 2
      : height - 4 - ((v - min) / (max - min)) * (height - 8),
  );
  const stride = Math.max(1, Math.ceil((values.length - 1) / 150));
  const indexes = values
    .map((_, i) => i)
    .filter((i) => i % stride === 0 || i === values.length - 1);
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
              x0 = (prior * width) / (values.length - 1),
              x1 = (i * width) / (values.length - 1),
              y0 = ys[prior],
              y1 = ys[i];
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
        <Text style={s.note}>{time(historyPoints[0].at).split(" KST")[0]}</Text>
        <Text style={s.note}>{plotValue(values[values.length - 1])}</Text>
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
  const [selected, setSelected] = useState(""),
    [busy, setBusy] = useState(false),
    [archiveRevision, setArchiveRevision] = useState(0);
  const [axTab,setAxTab] = useState<"chat"|"reports"|"graph">("chat");
  const [openedChatReport,setOpenedChatReport] = useState("");
  const [openedStrategy, setOpenedStrategy] = useState(false);
  const [evaluationFilter, setEvaluationFilter] = useState<EvaluationFilter>({});
  const [focusedMenu, setFocusedMenu] = useState<Page | null>(null);
  const [labOpen, setLabOpen] = useState<{ id: string; n: number } | null>(null);
  const [navFold, setNavFold] = useState<NavFold>({ pinned: new Set(), folded: new Set() });
  const pageScroll = useRef<ScrollView>(null);
  useEffect(() => { pageScroll.current?.scrollTo({ y: 0, animated: false }); }, [page]);
  const [ownerAction, setOwnerAction] = useState<
      { type: "approve"; candidate: Candidate; expectedVersion?: string } | { type: "enable" } | null
    >(null),
    [verification, setVerification] = useState(""),
    [times, setTimes] = useState<string | null>(null),
    [notice, setNotice] = useState("");
  const watcher = useRef<ReturnType<typeof watch> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const update = useDesktopUpdate();
  const { width } = useWindowDimensions();
  const compact = width < 1180;
  useEffect(() => {
    let alive = true;
    watcher.current = watch(
      session,
      (snapshot) => {
        if (alive) {
          setData(snapshot);
          setRefreshing(false);
          setError("");
        }
      },
      setLink,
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
      listener.remove();
      watcher.current?.close();
      watcher.current = null;
    };
  }, [session, logout]);
  function refreshAccount() {
    if (!watcher.current || refreshing) return;
    setRefreshing(true);
    void watcher.current.refresh();
  }
  function change(to: Page, filter?: EvaluationFilter) {
    if (to === "AI 판단 평가") setEvaluationFilter(filter ?? {});
    if (to === "공지사항") void update.check();
    if (to === "전략 설정") setOpenedStrategy(true);
    setPage(to);
    setNavFold((fold) => visitGroup(fold, groupOfPage(to)));
    setSelected("");
    setOwnerAction(null);
    setVerification("");
    setNotice("");
    setError("");
  }
  function failure(e: unknown) {
    if (e instanceof HttpError && e.status === 401) logout(e.message);
    else setError(e instanceof Error ? e.message : "요청 실패");
  }
  async function mutate(path: string, payload: unknown, message: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await request<{started?: boolean} | undefined>(session.base, path, session.token, payload);
      if (path === "/api/report") setArchiveRevision((v) => v + 1);
      setNotice(path === "/api/strategy/US/power" && !response?.started ?
        "이미 조회 중이거나 KIS 연결 대기 중입니다. 1분 후 다시 시도하세요." : message);
      watcher.current?.refresh();
    } catch (e) {
      failure(e);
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
    setVerification("");
    setOwnerAction({ type: "approve", candidate: { ...candidate }, expectedVersion: data?.settingsVersion });
    setNotice("");
    setError("");
  }
  function verifyOwnerAction() {
    if (!ownerAction || !verification || data?.mode !== "live") return;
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
      !current ||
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
  const selectedOrder = data?.orders.find((x) => x.id === selected);
  const selectedHolding = data?.holdings.find((x) => x.symbol === selected);
  const latestOrder = data?.orders[0];
  const homeValue = data?.homeValue ?? { krw: data?.navKrw ?? null, basis: data?.navKrw == null ? null : "nav" };
  const tableOrders = (limit = 1000) => (
    <>
      {data?.orders.length ? (
        data.orders.slice(0, limit).map((o) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={o.symbol + " 주문 상세"}
            key={o.id}
            onPress={() => {
              setPage("거래 일지");
              setSelected(o.id);
            }}
          >
            <Row
              left={
                o.symbol +
                " · " +
                (o.side.toLowerCase() === "buy" ? "매수" : "매도")
              }
              sub={
                (o.orderClass === "autonomous" ? "자율 · " : o.orderClass === "directed" ? "지시 · " : "") +
                (o.origin === "owner_chat" ? "AX 주문 " : o.origin === "signal" ? "시그널 주문 " :
                  o.source === "adopted" ? (o.strategyName || "채택 전략") + " 주문 " : o.source === "preopen" ? "장전 AI 주문 " : "주문 ") +
                number(o.quantity) +
                "주 · 체결 " +
                number(o.filled) +
                "주"
              }
              right={orderStates[o.status] || o.status}
              accent
            />
          </Pressable>
        ))
      ) : (
        <Text style={s.note}>이 계좌의 주문 기록이 없습니다.</Text>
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
  const home = data && (
    <>
      <AutomationStatus status={data.automation}
        onEvaluation={data.canManageStrategy === true ? (market, day) => change("AI 판단 평가", {market, day}) : undefined}
        powerAction={data.mode === "paper" && data.canManageStrategy === true ? {
          busy,
          onCheck: () => { void mutate("/api/strategy/US/power", {}, "미국 후보의 KIS 매수 가능 수량을 조회합니다."); },
        } : undefined} />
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
                (orderStates[latestOrder.status] || latestOrder.status) +
                " · 체결 " +
                number(latestOrder.filled) +
                " / " +
                number(latestOrder.quantity) +
                "주"
              : "서버가 기록한 주문이 여기에 표시됩니다."}
          </Text>
          <Button
            onPress={() => {
              change("거래 일지");
              if (latestOrder) setSelected(latestOrder.id);
            }}
          >
            주문 추적
          </Button>
        </View>
      </View>
      <View style={[s.duo, compact && s.stacked]}>
        <View style={s.flex}>
          <Box title="보유 자산">
            <AssetAllocation data={data} compact />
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
          <Box title="최근 매매 일지">
            {tableOrders(4)}
            <Button secondary onPress={() => change("거래 일지")}>
              거래 일지 전체 보기
            </Button>
          </Box>
        </View>
      </View>
    </>
  );
  return (
    <View style={s.frame}>
      <View style={[s.rail, compact && s.narrowRail]}>
        <Text style={s.brand}>운용 데스크</Text>
        <ScrollView style={s.navScroll} contentContainerStyle={s.navList}>
          {menuGroups.map(([group, items]) => {
            const shown = items.filter((item) => !ownerPages.has(item) || data?.canManageStrategy === true);
            const current = groupOfPage(page);
            return shown.length === 0 ? null : (
              <NavGroup
                key={group}
                title={group}
                open={groupOpen(navFold, group, current)}
                here={current === group}
                pinned={navFold.pinned.has(group)}
                onToggle={() => setNavFold((fold) => toggleGroup(fold, group, current))}
              >
                {(visible) => shown.map((item) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={item}
                    accessibilityState={{ selected: page === item }}
                    key={item}
                    focusable={visible}
                    onFocus={() => setFocusedMenu(item)}
                    onBlur={() => setFocusedMenu(current => current === item ? null : current)}
                    onPress={() => change(item)}
                    onAccessibilityTap={() => change(item)}
                    style={[s.navButton, page === item && s.activeNav, focusedMenu === item && s.focusedNav]}
                  >
                    <Text style={[s.navText, page === item && s.activeNavText]}>
                      {item}
                    </Text>
                  </Pressable>
                ))}
              </NavGroup>
            );
          })}
        </ScrollView>
        <View style={s.railFooter}>
          <View style={s.railTools}>
            <Text style={s.railStatus}>{link}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="계좌 상태 새로고침"
              disabled={refreshing} accessibilityState={{ busy: refreshing, disabled: refreshing }}
              onPress={refreshAccount} onAccessibilityTap={refreshing ? undefined : refreshAccount}>
              <Text style={s.refresh}>{refreshing ? "조회 중" : "새로고침"}</Text>
            </Pressable>
          </View>
          <Button
            secondary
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
            로그아웃
          </Button>
          <ReleaseButton active={page === "공지사항"} available={!!update.offer && update.phase === "ready"}
            open={() => change("공지사항")} />
        </View>
      </View>
      <View style={s.content}>
        <View style={s.topbar}>
          <Text style={s.mode}>{data ? modes[data.mode] : "계좌 확인 중"}</Text>
          {data ? <TapeStrip tape={data.tape} /> : <View style={s.flex} />}
          <Text style={s.stamp}>{time(data?.asOf)}</Text>
        </View>
        <ScrollView
          ref={pageScroll}
          contentContainerStyle={[s.main, compact && s.compactMain]}
          keyboardShouldPersistTaps="handled"
        >
          {page === "시장·후보" && data && <MarketQuotes tape={data.tape} />}
          <Text accessibilityRole="header" style={s.heading}>
            {page}
          </Text>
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
              {data.canManageStrategy === true && page === "AI 판단 평가" && (
                <EvaluationView key={[data.mode, evaluationFilter.market, evaluationFilter.day].join("/")}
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
                <Watchlist session={session} onExpired={logout} onChart={() => change("시장·후보")} />
              )}
              {page === "이벤트 캘린더" && <CalendarView session={session} onExpired={logout} />}
              {data.canManageStrategy === true && page === "시그널" && (
                <SignalsView session={session} onExpired={logout} onChart={() => change("시장·후보")} />
              )}
              {openedStrategy && data.canManageStrategy === true && (
                <View style={page === "전략 설정" ? undefined : {display: "none"}}>
                  <StrategySettings session={session} onExpired={logout} active={page === "전략 설정"} fixture={data.mode === "fixture"} />
                </View>
              )}
              {page === "포트폴리오" && (
                <>
                  <View style={s.feature}>
                    <Text style={s.peek}>증권사 순자산</Text>
                    <Text style={s.big}>{money(data.navKrw)}</Text>
                    <Text style={s.gain}>{pct(data.returnPct)}</Text>
                    <Text style={s.noteLight}>
                      {hasPerformance
                        ? "기간 수익률 추이"
                        : "원화 환산 평가액 추이"}
                    </Text>
                    <Trend
                      history={hasPerformance ? performance : axis}
                      returns={hasPerformance}
                    />
                    {data.valuationNote && (
                      <Text style={s.noteLight}>{data.valuationNote}</Text>
                    )}
                  </View>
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
                          onPress={() => setSelected(h.symbol)}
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
                  {selectedHolding && (
                    <Box title={selectedHolding.name}>
                      <Row
                        left="평가 금액"
                        right={money(selectedHolding.valueKrw)}
                      />
                      <Row
                        left="수량"
                        right={number(selectedHolding.quantity) + "주"}
                      />
                    </Box>
                  )}
                </>
              )}
              {page === "보유 자산" && (
                <Box title="자산 구성">
                  <AssetAllocation data={data} />
                  <Button secondary onPress={() => change("포트폴리오")}>포트폴리오 열기</Button>
                </Box>
              )}
              {page === "시장·후보" && (
                <>
                  <MarketView data={data} session={session} busy={busy} onApprove={openApproval} onExpired={logout} />
                  <MarketOverview session={session} onExpired={logout} />
                </>
              )}
              {page === "거래 일지" && (
                <>
                  <Box title="주문 기록">
                    {data.canManageStrategy === true && <Button secondary onPress={() => change("AI 판단 평가")}>AI 판단 평가 보기</Button>}
                    {tableOrders()}
                  </Box>
                  {selectedOrder && (
                    <Box title={selectedOrder.symbol + " · 주문 상세"}>
                      {selectedOrder.side === "sell" && (
                        <Row
                          left="비용 전 실현손익"
                          right={
                            selectedOrder.realizedGross == null
                              ? "—"
                              : number(selectedOrder.realizedGross) +
                                " " +
                                (selectedOrder.market === "US" ? "USD" : "KRW")
                          }
                        />
                      )}
                      <Row left="서버 주문 번호" right={selectedOrder.id} />
                      <Row
                        left="주문 가격"
                        right={number(selectedOrder.price)}
                      />
                      <Row
                        left="체결 수량"
                        right={number(selectedOrder.filled) + "주"}
                      />
                      <Row
                        left="남은 수량"
                        right={
                          number(
                            selectedOrder.quantity - selectedOrder.filled,
                          ) + "주"
                        }
                      />
                      {data.journal
                        ?.filter((j) => j.orderId === selectedOrder.id)
                        .map((j) => (
                          <Row
                            key={j.id}
                            left={j.event}
                            sub={j.detail}
                            right={time(j.asOf)}
                          />
                        ))}
                    </Box>
                  )}
                  {selectedOrder && data.canManageStrategy && (
                    <Box title="경위">
                      <LineageBox session={session} start={"order:" + selectedOrder.id} onExpired={() => logout()} inline />
                    </Box>
                  )}
                </>
              )}
              {page === "AX·보고서" && (
                <>
                  <View style={s.chips}>
                    <Button secondary={axTab!=="chat"} selected={axTab==="chat"} onPress={()=>setAxTab("chat")}>대화</Button>
                    <Button secondary={axTab!=="reports"} selected={axTab==="reports"} onPress={()=>{setOpenedChatReport("");setAxTab("reports");}}>보고서</Button>
                    {data.canManageStrategy===true&&data.mode!=="live"&&<Button secondary={axTab!=="graph"} selected={axTab==="graph"} onPress={()=>setAxTab("graph")}>근거 추적 · 미리보기</Button>}
                  </View>
                  {axTab==="graph"&&data.canManageStrategy===true&&data.mode!=="live" ? <GraphRead session={session} onExpired={logout}/> :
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
                  {data.mode === "live" && (
                    <Box title="실전 거래 권한">
                      <Row
                        left="오너 활성화"
                        right={data.liveEnabled ? "활성화됨" : "승인 대기"}
                      />
                      {!data.liveEnabled && (
                        <Button
                          secondary
                          disabled={busy}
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
                  <OrderControls data={data} session={session}
                    onDone={(message) => { setNotice(message); watcher.current?.refresh(); }} onFailure={failure} />
                </>
              )}
              {ownerAction && data.mode === "live" && (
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
        context={() => ({ page: pageKey[page] ?? "home", title: page })}
        onNavigate={(to) => { if ((menus as readonly string[]).includes(to)) change(to as Page); }}
        onOpenReport={(id) => { setOpenedChatReport(id); setAxTab("reports"); change("AX·보고서"); }} />}
    </View>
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
  brand: { color: theme.mint, fontWeight: "700", fontSize: 16 },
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
    width: 175,
    paddingHorizontal: 14,
    paddingVertical: 24,
    borderRightWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.nav,
  },
  narrowRail: { width: 133, paddingHorizontal: 9 },
  navScroll: { flex: 1, minHeight: 0 },
  navList: { gap: 6, paddingTop: 20 },
  navButton: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 5, borderWidth: 1, borderColor: "transparent" },
  activeNav: { backgroundColor: theme.selected },
  focusedNav: { borderColor: theme.focus },
  navText: { color: theme.muted, fontSize: 14 },
  activeNavText: { color: theme.mint, fontWeight: "700" },
  railFooter: { marginTop: "auto", paddingTop: 14, gap: 8 },
  railTools: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 5 },
  refresh: { color: theme.mint, fontSize: 12, fontWeight: "600", paddingVertical: 5 },
  railStatus: { color: theme.muted, fontSize: 12 },
  content: { flex: 1, minWidth: 0 },
  topbar: {
    paddingVertical: 10,
    paddingHorizontal: 22,
    borderBottomWidth: 1,
    borderColor: theme.border,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 6,
  },
  mode: { fontSize: 13, color: theme.mint, fontWeight: "700", flexShrink: 0 },
  stamp: { fontSize: 12, color: theme.muted, flexShrink: 0 },
  main: { paddingHorizontal: 22, paddingVertical: 16, gap: 14 },
  heading: { color: theme.text, fontSize: 31, fontWeight: "700", marginBottom: 3 },
  duo: { flexDirection: "row", gap: 14 },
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
  inlineRow: { flexDirection: "row", alignItems: "center", gap: 6 },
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
  chips: { flexDirection: "row", gap: 8, flexWrap: "wrap", marginVertical: 5 },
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
