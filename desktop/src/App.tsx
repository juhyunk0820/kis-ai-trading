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
  Answer,
  Candidate,
  LinkState,
  Session,
  Snapshot,
} from "./connection";
import { defaultServerAddress, HttpError, request, serverAddress, signIn, watch } from "./connection";

const ink = "#142d3a",
  navy = "#10212d",
  panel = "#182f3e",
  mint = "#8de5c9",
  white = "#f0f6f6",
  muted = "#b8cbd0";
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
const quality: Record<string, string> = {
  realtime: "실시간 구독",
  stream: "실시간 구독",
  snapshot: "최근 조회",
  poll: "최근 조회",
  delayed: "지연 시세",
  close: "종가",
  fixture: "합성값",
  synthetic: "합성값",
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
  unknown: "전송 결과 확인 중",
  pending: "대기",
  planned: "판단 저장",
};
const market = (key: string) =>
  ({ KR: "국내", US: "미국", KRX: "국내", NASDAQ: "미국" })[key] || key;
const menus = ["운용 홈", "포트폴리오", "시장·후보", "AX·보고서"] as const;
type Page = (typeof menus)[number] | "거래 일지" | "운영·계좌";
function Button({
  children,
  onPress,
  secondary = false,
  disabled = false,
}: {
  children: string;
  onPress: () => void;
  secondary?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.btn,
        secondary && s.btnSecondary,
        disabled && s.disabled,
        pressed && s.pressed,
      ]}
    >
      <Text style={[s.btnText, secondary && s.btnSecondaryText]}>
        {children}
      </Text>
    </Pressable>
  );
}
function Box({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <View style={s.box}>
      <Text accessibilityRole="header" style={s.h3}>
        {title}
      </Text>
      {children}
    </View>
  );
}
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
  const [page, setPage] = useState<Page>("운용 홈"),
    [data, setData] = useState<Snapshot | null>(null),
    [link, setLink] = useState<LinkState>("연결 중"),
    [error, setError] = useState("");
  const [marketFilter, setMarketFilter] = useState("전체"),
    [selected, setSelected] = useState(""),
    [question, setQuestion] = useState(""),
    [answer, setAnswer] = useState<Answer | null>(null),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(""),
    [reportId, setReportId] = useState("");
  const [axError, setAxError] = useState("");
  const [ownerAction, setOwnerAction] = useState<
      { type: "approve"; candidate: Candidate } | { type: "enable" } | null
    >(null),
    [verification, setVerification] = useState(""),
    [times, setTimes] = useState<string | null>(null),
    [notice, setNotice] = useState("");
  const watcher = useRef<ReturnType<typeof watch> | null>(null);
  const { width } = useWindowDimensions();
  const compact = width < 900;
  useEffect(() => {
    let alive = true;
    watcher.current = watch(
      session,
      (snapshot) => {
        if (alive) {
          setData(snapshot);
          setError("");
        }
      },
      setLink,
      (e) => {
        if (!alive) return;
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
  function change(to: Page) {
    setPage(to);
    setSelected("");
    setConfirm("");
    setOwnerAction(null);
    setVerification("");
    setNotice("");
    setError("");
  }
  function failure(e: unknown) {
    if (e instanceof HttpError && e.status === 401) logout(e.message);
    else setError(e instanceof Error ? e.message : "요청 실패");
  }
  async function control() {
    if (!confirm || busy) return;
    setBusy(true);
    try {
      await request(session.base, "/api/control", session.token, {
        action: confirm,
      });
      setConfirm("");
      watcher.current?.refresh();
    } catch (e) {
      failure(e);
    } finally {
      setBusy(false);
    }
  }
  async function mutate(path: string, payload: unknown, message: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(session.base, path, session.token, payload);
      setNotice(message);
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
    setOwnerAction({ type: "approve", candidate: { ...candidate } });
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
      { candidateId: candidate.id, password: verification },
      candidate.symbol + " 주문 조건을 승인했습니다.",
    );
  }
  async function ask() {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    setAxError("");
    setAnswer(null);
    try {
      setAnswer(
        await request<Answer>(session.base, "/api/ax", session.token, {
          question: q,
        }),
      );
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) logout(e.message);
      else setAxError(e instanceof Error ? e.message : "답변 조회 실패");
    } finally {
      setBusy(false);
    }
  }
  const selectedOrder = data?.orders.find((x) => x.id === selected),
    selectedReport = data?.reports.find((x) => x.id === reportId);
  const selectedHolding = data?.holdings.find((x) => x.symbol === selected);
  const latestOrder = data?.orders[0];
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
                "주문 " +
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
      <View style={[s.duo, compact && s.stacked]}>
        <View style={[s.feature, s.flex]}>
          <Text style={s.peek}>원화 환산 평가액</Text>
          <Text style={s.big}>{money(data.navKrw)}</Text>
          <Text style={s.gain}>
            {pct(data.returnPct)} <Text style={s.noteLight}>기간 수익률</Text>
          </Text>
          <Trend history={axis} />
        </View>
        <View style={[s.emphasis, s.flex]}>
          <Text style={s.sectionKicker}>최근 주문</Text>
          <Text style={s.featureTitle}>
            {latestOrder?.symbol || "주문 대기"}
          </Text>
          <Text style={s.lightBody}>
            {latestOrder
              ? (orderStates[latestOrder.status] || latestOrder.status) +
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
            체결 내역 보기
          </Button>
        </View>
      </View>
      <View style={[s.duo, compact && s.stacked]}>
        <View style={s.flex}>
          <Box title="최근 매매 일지">
            {tableOrders(4)}
            <Button secondary onPress={() => change("거래 일지")}>
              거래 일지 전체 보기
            </Button>
          </Box>
        </View>
        <View style={s.flex}>
          <Box title="계좌 구성">
            <Row
              left="보유 종목"
              right={number(data.holdings.length) + "종목"}
            />
            <Row left="현금 · 원화 환산" right={money(data.cashKrw)} />
            <Button secondary onPress={() => change("포트폴리오")}>
              보유 자산 열기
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
        <View style={s.navList}>
          {menus.map((item) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: page === item }}
              key={item}
              onPress={() => change(item)}
              style={[s.navButton, page === item && s.activeNav]}
            >
              <Text style={[s.navText, page === item && s.activeNavText]}>
                {item}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={s.railFooter}>
          <Button secondary onPress={() => change("운영·계좌")}>
            운영·계좌
          </Button>
          <Text style={s.railStatus}>{link}</Text>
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
        </View>
      </View>
      <View style={s.content}>
        <View style={s.topbar}>
          <Text style={s.mode}>{data ? modes[data.mode] : "계좌 확인 중"}</Text>
          <Text style={s.stamp}>{time(data?.asOf)}</Text>
        </View>
        <ScrollView
          contentContainerStyle={s.main}
          keyboardShouldPersistTaps="handled"
        >
          <Text accessibilityRole="header" style={s.heading}>
            {page === "운용 홈" ? "운용 데스크" : page}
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
          {!data ? (
            <View style={s.loading}>
              <ActivityIndicator color={mint} />
              <Text style={s.noteLight}>계좌 상태를 확인하고 있습니다.</Text>
            </View>
          ) : (
            <>
              {!data.ready ? (
                <Text style={s.warn}>
                  계좌 연결 대기 · 운영·계좌에서 상태를 확인하세요.
                </Text>
              ) : null}
              {page === "운용 홈" && home}
              {page === "포트폴리오" && (
                <>
                  <View style={s.feature}>
                    <Text style={s.peek}>전체 평가액</Text>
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
              {page === "시장·후보" && (
                <>
                  <Box title="시장 시세">
                    {data.quotes.length ? (
                      data.quotes.map((q) => (
                        <Row
                          key={q.symbol}
                          left={q.name || q.symbol}
                          sub={
                            (quality[q.quality] || q.quality) +
                            " · " +
                            time(q.asOf)
                          }
                          right={number(q.price) + " " + q.currency}
                        />
                      ))
                    ) : (
                      <Text style={s.note}>
                        시장별 시세 수신을 기다리고 있습니다.
                      </Text>
                    )}
                  </Box>
                  <Box title="장전 후보">
                    <View style={s.chips}>
                      {["전체", "KR", "US"].map((x) => (
                        <Button
                          secondary={x !== marketFilter}
                          key={x}
                          onPress={() => setMarketFilter(x)}
                        >
                          {market(x)}
                        </Button>
                      ))}
                    </View>
                    {data.candidates.filter(
                      (c) =>
                        marketFilter === "전체" || c.market === marketFilter,
                    ).length ? (
                      data.candidates
                        .filter(
                          (c) =>
                            marketFilter === "전체" ||
                            c.market === marketFilter,
                        )
                        .map((c) => (
                          <View key={c.id || c.market + c.symbol}>
                            <Row
                              left={c.name || c.symbol}
                              sub={c.reason}
                              right={market(c.market)}
                            />
                            {data.mode === "live" &&
                              data.liveEnabled &&
                              c.id &&
                              ["buy", "sell"].includes(c.side) &&
                              c.price != null &&
                              c.price > 0 &&
                              Number.isInteger(c.quantity) &&
                              c.quantity > 0 && (
                                <Button
                                  secondary
                                  disabled={busy}
                                  onPress={() => openApproval(c)}
                                >
                                  실전 주문 조건 검토
                                </Button>
                              )}
                          </View>
                        ))
                    ) : (
                      <Text style={s.note}>선택한 시장의 후보가 없습니다.</Text>
                    )}
                  </Box>
                </>
              )}
              {page === "거래 일지" && (
                <>
                  <Box title="주문 기록">{tableOrders()}</Box>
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
                </>
              )}
              {page === "AX·보고서" && (
                <>
                  <Box title="계좌에 질문">
                    <TextInput
                      accessibilityLabel="계좌 질문"
                      style={[s.input, s.longInput]}
                      placeholder="예: 지금 보유 비중과 미체결 주문을 알려줘"
                      placeholderTextColor="#667b7e"
                      multiline
                      maxLength={1600}
                      value={question}
                      onChangeText={setQuestion}
                    />
                    <Button
                      disabled={busy || !question.trim()}
                      onPress={() => void ask()}
                    >
                      {busy ? "답변을 준비하는 중" : "질문 보내기"}
                    </Button>
                    {axError ? <Text style={s.error}>{axError}</Text> : null}
                    {answer && (
                      <View style={s.answer}>
                        <Text selectable style={s.answerText}>
                          {answer.answer}
                        </Text>
                        {answer.sources.map((item, i) => (
                          <Text selectable key={item.id + i} style={s.note}>
                            근거 · {item.label} · {item.id}
                          </Text>
                        ))}
                      </View>
                    )}
                  </Box>
                  {data.dailySchedule && (
                    <Box title="정기 발행 일정">
                      {data.dailySchedule.map((slot) => (
                        <Row key={slot.kind} left={slot.title} sub="한국 거래일 · KST" right={slot.time} />
                      ))}
                      {data.reportDelays?.map((delay) => (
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
                    {data.reports.length ? (
                      data.reports.map((r) => (
                        <Pressable
                          key={r.id}
                          accessibilityRole="button"
                          onPress={() => setReportId(r.id)}
                        >
                          <Row left={r.title} sub={time(r.scheduledFor ?? r.asOf) + (r.analysisStatus === "pending" ? " · AI 해설 대기" : "")} right="열기" />
                        </Pressable>
                      ))
                    ) : (
                      <Text style={s.note}>아직 저장된 평가서가 없습니다.</Text>
                    )}
                    {selectedReport && (
                      <Text style={s.answerText} selectable>
                        {selectedReport.body}
                      </Text>
                    )}
                  </Box>
                </>
              )}
              {page === "운영·계좌" && (
                <>
                  <Box title="연결 상태">
                    <Row left="선택 환경" right={modes[data.mode]} />
                    <Row left="홈 서버" right={session.base} />
                    <Row left="화면 수신" right={link} />
                    <Row
                      left="신규 주문 허용 설정"
                      right={data.running ? "허용" : "일시중지"}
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
                      placeholder="예: 16:10"
                    />
                    <Button secondary disabled={busy} onPress={saveTimes}>
                      예약 시각 저장
                    </Button>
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
                  <Box title="신규 주문 제어">
                    <Text style={s.note}>
                      중지를 요청해도 접수된 주문은 체결 상태를 계속 대조합니다.
                    </Text>
                    {confirm ? (
                      <>
                        <Text style={s.rowTitle}>
                          {modes[data.mode]}에서 신규 주문을{" "}
                          {confirm === "pause" ? "중지" : "재개"}할까요?
                        </Text>
                        <View style={s.chips}>
                          <Button
                            onPress={() => void control()}
                            disabled={busy}
                          >
                            요청 확인
                          </Button>
                          <Button
                            secondary
                            onPress={() => setConfirm("")}
                            disabled={busy}
                          >
                            취소
                          </Button>
                        </View>
                      </>
                    ) : (
                      <Button
                        secondary
                        onPress={() =>
                          setConfirm(data.running ? "pause" : "resume")
                        }
                      >
                        {data.running ? "신규 주문 중지" : "신규 주문 재개"}
                      </Button>
                    )}
                  </Box>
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
                    placeholder="오너 비밀번호 재확인"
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
  loginBackground: { flex: 1, backgroundColor: navy },
  loginPage: {
    padding: 48,
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  loginText: { width: "100%", maxWidth: 540, marginBottom: 22 },
  brand: { color: mint, fontWeight: "700", fontSize: 16 },
  loginTitle: { fontSize: 39, fontWeight: "700", color: white, marginTop: 10 },
  loginDescription: { fontSize: 15, color: muted, marginTop: 8 },
  loginForm: {
    width: "100%",
    maxWidth: 540,
    borderRadius: 10,
    padding: 24,
    backgroundColor: "#f3f6f5",
    gap: 10,
  },
  label: { fontSize: 13, color: ink, fontWeight: "600" },
  input: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: "#fff",
    borderColor: "#9eb1ae",
    borderWidth: 1,
    borderRadius: 5,
    minHeight: 40,
    color: ink,
    fontSize: 15,
  },
  longInput: { minHeight: 80, textAlignVertical: "top" },
  btn: {
    alignSelf: "flex-start",
    backgroundColor: "#91ddc2",
    paddingHorizontal: 14,
    paddingVertical: 9,
    minHeight: 36,
    borderWidth: 1,
    borderColor: "#72bca6",
    borderRadius: 5,
    justifyContent: "center",
  },
  btnSecondary: { backgroundColor: "#f0f6f3", borderColor: "#9cb8b0" },
  btnText: { fontSize: 14, color: "#123e36", fontWeight: "700" },
  btnSecondaryText: { color: "#1e5046" },
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.5 },
  error: { color: "#8e3224", fontSize: 14 },
  alert: {
    backgroundColor: "#fff1df",
    padding: 14,
    borderRadius: 6,
    gap: 8,
    marginBottom: 12,
  },
  frame: { flex: 1, flexDirection: "row", backgroundColor: navy },
  rail: {
    width: 175,
    paddingHorizontal: 14,
    paddingVertical: 24,
    borderRightWidth: 1,
    borderColor: "#304451",
    backgroundColor: "#0c1c27",
  },
  narrowRail: { width: 133, paddingHorizontal: 9 },
  navList: { gap: 4, marginTop: 27 },
  navButton: { paddingHorizontal: 12, paddingVertical: 12, borderRadius: 5 },
  activeNav: { backgroundColor: "#21473f" },
  navText: { color: muted, fontSize: 14 },
  activeNavText: { color: mint, fontWeight: "700" },
  railFooter: { marginTop: "auto", paddingTop: 14, gap: 8 },
  railStatus: { color: muted, fontSize: 12 },
  content: { flex: 1, minWidth: 0 },
  topbar: {
    paddingVertical: 10,
    paddingHorizontal: 22,
    borderBottomWidth: 1,
    borderColor: "#314652",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  mode: { fontSize: 13, color: mint, fontWeight: "700" },
  stamp: { fontSize: 12, color: muted },
  main: { paddingHorizontal: 22, paddingVertical: 16, gap: 14 },
  heading: { color: white, fontSize: 31, fontWeight: "700", marginBottom: 3 },
  duo: { flexDirection: "row", gap: 14 },
  stacked: { flexDirection: "column" },
  flex: { flex: 1, minWidth: 0 },
  feature: {
    backgroundColor: "#1a3741",
    padding: 20,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: "#35545a",
  },
  emphasis: {
    backgroundColor: panel,
    padding: 20,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: "#364b59",
    alignItems: "flex-start",
    gap: 15,
  },
  peek: { color: "#c1d7d3", fontSize: 14 },
  big: { color: white, fontSize: 34, fontWeight: "700", marginTop: 3 },
  gain: { color: mint, fontSize: 18, fontWeight: "700", marginVertical: 5 },
  sectionKicker: { fontSize: 13, color: "#b8d4d8" },
  featureTitle: { fontSize: 27, color: white, fontWeight: "700" },
  lightBody: { fontSize: 15, color: muted },
  box: { padding: 17, backgroundColor: "#f4f7f5", borderRadius: 7, gap: 7 },
  h3: { color: ink, fontSize: 18, fontWeight: "700", marginBottom: 5 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderColor: "#d4ded9",
  },
  rowLeft: { flex: 1, minWidth: 0 },
  rowTitle: { color: ink, fontSize: 15, fontWeight: "600" },
  rowSub: { color: "#51656a", fontSize: 12, marginTop: 3 },
  rowValue: {
    color: ink,
    fontSize: 14,
    fontWeight: "600",
    maxWidth: "55%",
    textAlign: "right",
  },
  positive: { color: "#13634d" },
  note: { color: "#52686b", fontSize: 13, lineHeight: 20 },
  noteLight: { color: muted, fontSize: 12 },
  warn: {
    backgroundColor: "#f8eacc",
    padding: 10,
    color: "#654709",
    borderRadius: 4,
  },
  notice: {
    padding: 12,
    color: "#124a37",
    backgroundColor: "#c9eddf",
    borderRadius: 4,
  },
  loading: { gap: 12, alignItems: "flex-start", padding: 20 },
  chips: { flexDirection: "row", gap: 8, flexWrap: "wrap", marginVertical: 5 },
  answer: { padding: 12, backgroundColor: "#e6efe9", borderRadius: 4, gap: 8 },
  answerText: { fontSize: 15, color: ink, lineHeight: 24 },
  plot: { height: 76, marginTop: 7, overflow: "hidden" },
  gridLine: {
    position: "absolute",
    height: 1,
    backgroundColor: "#3a555c",
    left: 0,
    right: 0,
  },
  plotLine: { position: "absolute", backgroundColor: mint, height: 2 },
  spaceBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
    backgroundColor: "#e5edeb",
    paddingHorizontal: 5,
    borderRadius: 3,
  },
});
