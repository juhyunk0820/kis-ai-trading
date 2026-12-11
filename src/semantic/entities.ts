// 앱 데이터 이해 계층: 개체 목록(catalog). AI와 화면이 "이 앱에 무엇이 있고 서로 어떻게 이어지는지"를 한 곳에서 읽는다.
// 표 이름·열·단위·시각의 뜻·다른 개체로 가는 연결을 적는다. 숫자를 만들어 내지 않는다: 설명과 연결만 둔다.
// test/semantic.test.ts가 src/*.sql을 읽어 여기 적은 표와 열이 실제로 있는지 확인한다(스키마가 바뀌면 테스트가 먼저 알려 준다).
import type { RefKind } from './refs.ts';

export type EntityLink = {
  to: RefKind;
  /** `table.column`: the column that holds the other entity's id. It may sit in this entity's table or in the other one. */
  via: string;
  about: string;
};
export type Entity = {
  kind: RefKind;
  label: string;
  table: string;
  /** Primary key columns. */
  key: string[];
  about: string;
  /** The column that says when this thing happened, and what that moment means. */
  time: { column: string; meaning: string };
  /** Columns worth knowing, with meaning and unit. Not every column. */
  fields: Record<string, string>;
  links: EntityLink[];
  /** Read tools that return this entity. */
  tools: string[];
};

export const entities: Entity[] = [
  {
    kind: 'stock', label: '종목', table: 'instruments', key: ['market', 'symbol'],
    about: '거래할 수 있는 종목. ref는 stock:시장:코드(예: stock:KR:005930). 시세는 quotes, 일봉은 daily_prices, 보유는 valuations.holdings에 있다.',
    time: { column: 'scanned_at', meaning: '종목 목록을 마지막으로 확인한 시각' },
    fields: { market: 'KR(국내) 또는 US(미국)', symbol: '종목 코드', name: '종목명', exchange: '거래소 코드' },
    links: [
      { to: 'signal', via: 'signals.symbol', about: '이 종목에 난 시그널' },
      { to: 'candidate', via: 'candidates.symbol', about: '이 종목의 주문 후보' },
      { to: 'order', via: 'orders.symbol', about: '이 종목 주문' },
      { to: 'disclosure', via: 'disclosures.symbol', about: '이 종목 공시(국내)' },
    ],
    tools: ['symbol_360', 'portfolio_latest', 'watchlist_status'],
  },
  {
    kind: 'signal', label: '시그널', table: 'signals', key: ['id'],
    about: '채택한 전략이 종가 기준으로 낸 매수·매도 신호. 오너 채택(signal_decisions) 또는 자동 라우팅을 거쳐 후보가 된다. 1·5·20일 뒤 결과는 signal_outcomes.',
    time: { column: 'created_at', meaning: '시그널이 만들어진 시각(장 마감 뒤). bar_day는 판단에 쓴 일봉 날짜' },
    fields: { strategy_id: '시그널을 낸 전략', version: '전략 버전', side: 'buy 또는 sell', reference_price: '기준가(통화 단위: KR 원, US 달러)',
      status: 'open|adopted|rejected|expired', trading_date: '주문할 거래일', expires_at: '만료 시각' },
    links: [
      { to: 'strategy', via: 'signals.strategy_id', about: '시그널을 낸 전략' },
      { to: 'intent', via: 'strategy_intents.signal_id', about: '이 시그널로 만든 매매 의도' },
      { to: 'candidate', via: 'candidates.signal_id', about: '이 시그널에서 나온 주문 후보' },
    ],
    tools: ['order_lineage', 'strategy_360', 'entity_get'],
  },
  {
    kind: 'strategy', label: '전략', table: 'strategies', key: ['id'],
    about: '오너가 만든 매매 규칙. 버전(strategy_versions)마다 규칙이 있고, 백테스트(backtest_runs) 등급, 채택 예산(strategy_allocations), 성적표(strategy_scorecards)가 붙는다.',
    time: { column: 'created_at', meaning: '전략을 만든 시각' },
    fields: { name: '전략 이름', market: 'KR 또는 US', status: 'draft|verified|signal|paused|archived', paused_reason: '멈춘 이유', signal_symbols: '시그널을 볼 종목 목록' },
    links: [
      { to: 'signal', via: 'signals.strategy_id', about: '이 전략의 시그널' },
      { to: 'intent', via: 'strategy_intents.strategy_id', about: '이 전략의 매매 의도' },
      { to: 'candidate', via: 'candidates.strategy_id', about: '이 전략에서 나온 후보' },
    ],
    tools: ['strategy_360', 'strategies_mine', 'strategy_intents'],
  },
  {
    kind: 'intent', label: '매매 의도', table: 'strategy_intents', key: ['id'],
    about: '채택한 전략의 시그널이 주문 경로로 넘어가기 전 상태. 자동(auto)이면 후보로, 알림(alert)이나 예산 초과면 제안으로 간다.',
    time: { column: 'created_at', meaning: '의도가 만들어진 시각. routed_at은 후보·제안으로 넘긴 시각' },
    fields: { mode: 'auto|alert', status: 'new|routed|proposed|held|expired|cancelled', weight_pct: '전략 예산 중 비중(%)', quantity: '정기 매수 수량(주)', note: '보류·취소 이유' },
    links: [
      { to: 'signal', via: 'strategy_intents.signal_id', about: '의도를 만든 시그널' },
      { to: 'strategy', via: 'strategy_intents.strategy_id', about: '의도의 전략' },
      { to: 'candidate', via: 'strategy_intents.candidate_id', about: '의도에서 만든 후보(id는 INT-의도번호)' },
    ],
    tools: ['strategy_intents', 'order_lineage'],
  },
  {
    kind: 'candidate', label: '주문 후보', table: 'candidates', key: ['id'],
    about: '주문 직전 단계. 장전 AI(source preopen), 채택 전략(adopted), AX 대화(origin owner_chat)에서 만든다. 위임 한도를 넘으면 제안이 되고, 통과하면 주문이 된다.',
    time: { column: 'created_at', meaning: '후보를 만든 시각 = 그 판단을 내린 시각' },
    fields: { side: 'buy 또는 sell', quantity: '수량(주)', price: '지정가(KR 원, US 달러)', reason: '후보를 만든 이유', evidence: '근거 id 목록',
      source: 'preopen|adopted', origin: 'strategy|owner_chat|signal', ai_gate: '장전 AI 판단 게이트 결과', feedback_note: '지난 성과 피드백 메모' },
    links: [
      { to: 'signal', via: 'candidates.signal_id', about: '후보를 만든 시그널' },
      { to: 'strategy', via: 'candidates.strategy_id', about: '후보를 만든 전략' },
      { to: 'proposal', via: 'order_proposals.candidate_id', about: '한도를 넘어 제안이 된 경우' },
      { to: 'order', via: 'orders.candidate_id', about: '후보로 낸 주문' },
    ],
    tools: ['candidates_recent', 'order_lineage', 'decision_replay'],
  },
  {
    kind: 'proposal', label: '제안', table: 'order_proposals', key: ['candidate_id'],
    about: '자동으로 보내지 않고 오너 확인을 기다리는 후보. ref id는 후보 id와 같다(proposal:후보id).',
    time: { column: 'created_at', meaning: '제안이 된 시각. decided_at은 오너가 받아들이거나 넘긴 시각' },
    fields: { code: 'market|order|daily|weight|loss|alert|budget (제안이 된 이유 종류)', reason: '설명', status: 'pending|accepted|dismissed' },
    links: [{ to: 'candidate', via: 'order_proposals.candidate_id', about: '제안의 후보' }],
    tools: ['proposals_pending', 'order_lineage'],
  },
  {
    kind: 'order', label: '주문', table: 'orders', key: ['id'],
    about: '증권사로 보낸(또는 보내려 한) 주문. 체결·거절 흐름은 journal과 app_events(order.*)에 남는다.',
    time: { column: 'created_at', meaning: '주문을 만든 시각. updated_at은 마지막 상태 변화' },
    fields: { status: 'open|partial|filled|rejected|not_sent|uncertain|cancelled', quantity: '주문 수량(주)', filled: '체결 수량(주)',
      price: '지정가(KR 원, US 달러)', filled_amount: '체결 금액(주문 통화)', owner_approved_at: '실전 계좌 오너 승인 시각' },
    links: [
      { to: 'candidate', via: 'orders.candidate_id', about: '주문의 후보' },
      { to: 'journal', via: 'journal.order_id', about: '주문의 매매 일지' },
    ],
    tools: ['orders_recent', 'order_lineage'],
  },
  {
    kind: 'journal', label: '매매 일지', table: 'journal', key: ['id'],
    about: '주문마다 접수·체결·거절 같은 일을 한 줄씩 남긴 기록.',
    time: { column: 'occurred_at', meaning: '그 일이 일어난 시각' },
    fields: { event: '일 이름(접수, 체결 등)', detail: '설명' },
    links: [{ to: 'order', via: 'journal.order_id', about: '일지의 주문' }],
    tools: ['order_lineage', 'knowledge_search'],
  },
  {
    kind: 'report', label: '보고서', table: 'reports', key: ['id'],
    about: 'AI가 쓴 운용·시장 보고서(즉시·예약·주간). 본문은 report_read로 읽는다.',
    time: { column: 'as_of', meaning: '보고서가 기준으로 삼은 시각' },
    fields: { title: '제목', kind: '보고서 종류', analysis_status: 'AI 분석 상태' },
    links: [],
    tools: ['reports_recent', 'report_read', 'knowledge_search'],
  },
  {
    kind: 'news', label: '뉴스·자료', table: 'research', key: ['id'],
    about: '시장 자료와 뉴스 요약. model_allowed=false인 자료는 AI 판단에 쓰지 않는다.',
    time: { column: 'as_of', meaning: '자료가 나온 시각' },
    fields: { title: '제목', summary: '요약', source_url: '원문 주소', model_allowed: 'AI가 써도 되는지' },
    links: [],
    tools: ['knowledge_search'],
  },
  {
    kind: 'disclosure', label: '공시', table: 'disclosures', key: ['receipt_no'],
    about: 'DART 공시(국내). severity block이면 그 종목 자동매매를 막고, caution이면 주의로 표시한다.',
    time: { column: 'received_date', meaning: '공시 접수일(날짜만)' },
    fields: { report_name: '공시 제목', category: '분류', severity: 'block|caution|없음' },
    links: [{ to: 'stock', via: 'disclosures.symbol', about: '공시한 종목' }],
    tools: ['symbol_360', 'knowledge_search'],
  },
  {
    kind: 'chat', label: 'AX 대화', table: 'chat_messages', key: ['id'],
    about: '오너와 AX 총괄 AI의 지난 대화 한 턴(질문과 답).',
    time: { column: 'as_of', meaning: '답한 시각' },
    fields: { question: '오너 질문', answer: 'AI 답', sources: '답에 쓴 근거' },
    links: [],
    tools: ['knowledge_search'],
  },
  {
    kind: 'event', label: '알림', table: 'app_events', key: ['id'],
    about: '앱 안에서 일어난 일(주문 체결, 제안, 전략 정지, 데이터 수집 등). subject가 관련 개체의 ref다(order:…, candidate:…, strategy:…, stock:KR:…).',
    time: { column: 'at', meaning: '일이 일어난 시각' },
    fields: { kind: '일 종류(order.filled 등)', severity: 'info|notice|warning|critical', subject: '관련 개체 ref', title: '제목', body: '설명' },
    links: [],
    tools: ['events_recent', 'order_lineage'],
  },
];

export const entity = (kind: string) => entities.find((e) => e.kind === kind);

/** A short text map of the app's data for instructions and prompts (one line per entity). */
export function catalogText() {
  return entities.map((e) => `- ${e.kind}(${e.label}): ${e.about}` +
    (e.links.length ? ` 연결: ${[...new Set(e.links.map((l) => l.to))].join(', ')}.` : '')).join('\n');
}
