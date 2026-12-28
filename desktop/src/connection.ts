export type Market = string;
export type {AssetAllocation, AssetGroup, AssetItem} from "../../src/asset-allocation-types";
export type Holding = {
  symbol: string;
  name: string;
  market: Market;
  quantity: number;
  valueKrw: number | null;
  weightPct: number | null;
};
/** 자율 = AI·규칙이 정한 주문, 지시 = 오너가 정하거나 확인한 주문 (docs/order-classes.md). */
export type OrderClass = "autonomous" | "directed";
export type Proposal = { status: "pending" | "accepted" | "dismissed"; code: string; reason: string; createdAt: string };
export type Mandate = {
  version: number;
  markets: string[];
  orderMax: { KR: number | null; US: number | null };
  dailyBuyMax: { KR: number | null; US: number | null };
  maxWeightPct: number | null;
  dailyLossPct: number | null;
  updatedAt: string;
};
export type Order = {
  /** Instrument name, when the server knows it. */
  name?: string | null;
  origin?: string | null;
  /** origin 'strategy' 주문의 출처: 장전 AI 판단(preopen) 또는 채택 전략(adopted). */
  source?: "preopen" | "adopted" | null;
  strategyName?: string | null;
  orderClass?: OrderClass;
  id: string;
  symbol: string;
  side: string;
  quantity: number;
  filled: number;
  market?: string;
  realizedGross?: number | null;
  status: string;
  price: number | null;
};
export type Quote = {
  market: Market;
  sourceTime?: string | null;
  symbol: string;
  name: string;
  price: number | null;
  currency: string;
  quality: string;
  asOf: string;
};
export type Candidate = {
  id: string;
  symbol: string;
  name: string;
  market: Market;
  reason: string;
  side: string;
  quantity: number;
  price: number | null;
  tradingDate: string;
  strategyVersion?: number | null;
  feedbackNote?: string | null;
  aiGate?: "reduced" | "stopped" | null;
  origin?: string | null;
  source?: "preopen" | "adopted" | null;
  strategyName?: string | null;
  orderClass?: OrderClass;
  proposal?: Proposal | null;
};
export type Report = {
  id: string; title: string; body?: string; asOf: string;
  scheduledFor?: string | null; analysisStatus?: "ready" | "pending";
};
export type Snapshot = {
  release?: import("./release-info").ReleaseInfo;
  assetAllocation?: import("../../src/asset-allocation-types").AssetAllocation;
  automation?: import("./AutomationStatus").AutomationView;
  mode: "fixture" | "paper" | "live";
  asOf: string;
  navKrw: number | null;
  /** Home value card: net asset value, or the won total of the asset table when the broker gave none. */
  homeValue?: { krw: number | null; basis: "nav" | "assets" | null };
  returnPct: number | null;
  cashKrw: number | null;
  accountDetails?: {
    cash?: { KRW?: number | null; USD?: number | null };
    overseasSecuritiesKrw?: number | null;
  };
  holdings: Holding[];
  orders: Order[];
  quotes: Quote[];
  tape?: MarketTape;
  candidates: Candidate[];
  reportTimes?: string[];
  /** 대화로 만든 요일별 보고서 일정 (AX 카드로 추가·삭제). */
  reportPlans?: { id: string; text: string }[];
  scheduledReportsEnabled?: boolean;
  canManageStrategy?: boolean;
  dailySchedule?: {kind: string; time: string; title: string}[];
  reportDelays?: {kind: string; day: string; message: string}[];
  state?: {key: string; value: {message?: string}; updatedAt: string}[];
  liveEnabled?: boolean;
  halted?: boolean;
  settingsVersion?: string;
  autonomousLive?: boolean;
  mandate?: Mandate;
  reports: Report[];
  journal?: {
    id: string;
    orderId?: string;
    asOf: string;
    event: string;
    detail: string;
  }[];
  valuationNote?: string;
  history: { at: string; valueKrw: number | null; returnPct?: number | null }[];
  running: boolean;
  ready: boolean;
};
export type Session = { base: string; token: string };
export type Answer = {
  blocks?: import("./archive-types").ArchiveBlock[];
  answer: string;
  sources: { id: string; label: string }[];
};
export const defaultServerAddress = "http://127.0.0.1:18776";

export function serverAddress(value: string): string {
  const address =
    /^(https?):\/\/(\[[\da-f:]+\]|[\da-z.-]+)(?::(\d{1,5}))?\/?$/i.exec(
      value.trim(),
    );
  if (!address)
    throw new Error("도메인과 포트를 포함한 홈 서버 주소를 입력하세요.");
  const [, scheme, host, port] = address;
  if (port && (Number(port) < 1 || Number(port) > 65535))
    throw new Error("포트 번호를 확인하세요.");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(
    host.toLowerCase(),
  );
  if (scheme.toLowerCase() !== "https" && !local) {
    throw new Error("원격 서버에는 HTTPS 주소가 필요합니다.");
  }
  return (
    scheme.toLowerCase() + "://" + host.toLowerCase() + (port ? ":" + port : "")
  );
}
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export async function request<T>(
  base: string,
  path: string,
  token?: string,
  payload?: unknown,
  method?: "PUT" | "DELETE",
): Promise<T> {
  const abort = new AbortController();
  const timeout = setTimeout(
    () => abort.abort(),
    path.startsWith("/api/ai/quality/grants/") && path.endsWith("/run") ? 3700000 :
    path.startsWith("/api/evaluations?") ? 95000 :
    payload!==undefined && (path==="/api/ai/quality/graph"||path==="/api/ai/quality/preview") ? 90000 :
    path === "/api/ax" || path.endsWith("/confirm") || path.endsWith("/commentary") || path === "/api/report" || /^\/api\/strategy\/(KR|US)\/test$/.test(path) ? 90000 : path.endsWith("/sources") ? 25000 : 15000,
  );
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(base + path, {
      method: method ?? (payload === undefined ? "GET" : "POST"),
      headers,
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      signal: abort.signal,
    });
    if (!res.ok) {
      let errorText = "서버가 요청을 처리하지 못했습니다. 상태 코드 " + res.status;
      if (path === "/api/demo-session" && (res.status === 403 || res.status === 404))
        errorText = "검증용 합성 계좌는 개발 샘플 서버에서 열 수 있습니다.";
      else if (res.status === 401 && path === "/api/session")
        errorText = "홈 서버 주소와 해당 환경에 등록한 오너 비밀번호를 확인하세요.";
      else if (res.status === 401)
        errorText = "오너 세션이 만료되었거나 유효하지 않습니다. 다시 로그인하세요.";
      else if (res.status === 403)
        errorText = "서버에서 이 요청을 허용하지 않았습니다. 접속 주소와 권한을 확인하세요.";
      else if (res.status === 429)
        errorText = "호출 제한에 도달했습니다. 잠시 후 다시 시도하세요.";
      if ((path.startsWith("/api/evaluation/nav") || path.startsWith("/api/evaluation/cohorts") || path.startsWith("/api/ai/quality/") || path === "/api/ai-roles" || path.startsWith("/api/strategy/") || path.startsWith("/api/strategies") || path.startsWith("/api/backtests") || path.startsWith("/api/chat-actions/") || path.startsWith("/api/threads") || path === "/api/ax") && res.status !== 401) {
        const details = await res.json().catch(() => null) as {error?: unknown} | null;
        if (typeof details?.error === "string" && details.error.trim()) errorText = details.error;
      }
      throw new HttpError(res.status, errorText);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new Error(
      abort.signal.aborted
        ? "응답 시간이 초과됐습니다. 서버 상태를 확인하세요."
        : "홈 서버에 연결할 수 없습니다. 서버 주소와 사설망 연결을 확인하세요.",
    );
  } finally {
    clearTimeout(timeout);
  }
}
export async function signIn(
  address: string,
  password: string,
  demo: boolean,
): Promise<Session> {
  const base = serverAddress(address);
  const response = await request<{ token: string }>(
    base,
    demo ? "/api/demo-session" : "/api/session",
    undefined,
    demo ? {} : { password },
  );
  if (!response?.token) throw new Error("세션 응답이 올바르지 않습니다.");
  return { base, token: response.token };
}
export type LinkState = "연결 중" | "변경 구독" | "재접속 중";
export function watch(
  session: Session,
  update: (s: Snapshot) => void,
  state: (s: LinkState) => void,
  fail: (e: Error) => void,
): { refresh: () => void; close: () => void } {
  let active = true,
    fetching = false,
    requested = false,
    retries = 0;
  let ws: WebSocket | undefined,
    retry: ReturnType<typeof setTimeout> | undefined;
  async function refresh() {
    if (fetching) {
      requested = true;
      return;
    }
    fetching = true;
    try {
      do {
        requested = false;
        const data = await request<Snapshot>(
          session.base,
          "/api/snapshot",
          session.token,
        );
        if (active) update(data);
      } while (active && requested);
    } catch (e) {
      if (active)
        fail(e instanceof Error ? e : new Error("계좌 조회에 실패했습니다."));
    } finally {
      fetching = false;
    }
  }
  function reconnect() {
    if (!active) return;
    state("재접속 중");
    retry = setTimeout(
      connect,
      Math.min(30000, 1000 * 2 ** Math.min(retries++, 5)),
    );
  }
  function connect() {
    if (!active) return;
    try {
      ws = new WebSocket(session.base.replace(/^http/, "ws") + "/api/stream");
    } catch {
      reconnect();
      return;
    }
    ws.onopen = () => {
      if (!active) return;
      retries = 0;
      ws?.send(JSON.stringify({ token: session.token }));
      state("변경 구독");
      void refresh();
    };
    ws.onmessage = (event) => {
      if (!active || typeof event.data !== "string") return;
      try {
        if (JSON.parse(event.data)?.type === "changed") void refresh();
      } catch {
        /* Ignore incomplete stream messages. */
      }
    };
    ws.onclose = reconnect;
    ws.onerror = () => {
      ws?.close();
    };
  }
  state("연결 중");
  void refresh();
  connect();
  const checkpoint = setInterval(() => {
    if (active) void refresh();
  }, 30000);
  return {
    refresh,
    close: () => {
      active = false;
      if (retry !== undefined) clearTimeout(retry);
      clearInterval(checkpoint);
      ws?.close();
    },
  };
}

export type TapeItem = {
  market: string; symbol: string; kind: "index" | "stock"; name: string; held: boolean;
  price: number | null; currency: string | null; changePct: number | null; asOf: string | null; live: boolean;
  quality?: string | null; sourceTime?: string | null; sourceDay?: string | null; receivedAt?: string | null;
  statusLabel?: string;
};
export type CloseGroup = {day: string | null; rows: {market: string; symbol: string; kind: "index" | "stock"; name: string; day: string; close: number; changePct: number | null}[]};
export type MarketTape = {items: TapeItem[]; closes: {KR: CloseGroup; US: CloseGroup}; source: string; feedStatus?: string | null};
