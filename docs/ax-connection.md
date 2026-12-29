# AX 연결 기반: 이벤트 기록, 도구·카드 등록부, 주문 출처

[문서 목차](README.md) · [앱과 MCP의 조회 권한](mcp.md) · [대화와 조회 분기](ax/chat/README.md) · [주문 승인과 복합 작업](ax/chat/orders.md) · [보고서 발행](ax/reports/README.md)

시그널·전략·자동매매·AX를 잇는 연결 구조의 코드 쪽 설명입니다. 설계 전체(그림, 연결 지점, 규칙, 작업 분담)는 AX 설계 문서의 "시그널·전략·자동매매 연결 구조" 절에 있습니다. 주문 분류(자율·지시·제안)와 위임 한도는 [order-classes.md](order-classes.md)를 보세요.

## 원칙

- 돈이 움직이는 길은 서버 주문 관문 하나(`src/execution.ts` → `src/mandate.ts`)만 지납니다.
- AX(총괄 AI, 알림 패널)는 **이벤트 기록**과 **등록된 도구·카드**로만 기능을 봅니다. 새 기능은 이 둘에 붙이기만 하면 AX에 연결되고, 총괄 AI 쪽 코드는 바뀌지 않습니다.
- 도구와 카드는 화면(API)과 같은 서비스 함수를 부릅니다. 로직을 두 벌 만들지 않습니다.

## 이벤트 기록 (`app_events`)

| 열 | 뜻 |
|---|---|
| `kind` | `영역.동작` (예: `order.sent`, `strategy.demoted`, `data.backfill.progress`). 스키마 변경 없이 새 종류를 쓸 수 있고, `src/events.ts`의 `eventKinds`에 한 줄 설명을 더합니다. |
| `severity` | `info` · `notice`(오너가 볼 것) · `warning`(확인 필요) · `critical`(즉시 확인) |
| `market` | `KR` · `US` · 없음 |
| `subject` | 무엇에 관한 일인지 `종류:id` (예: `order:O-…`, `strategy:12`, `candidate:…`). 패널이 해당 화면으로 연결합니다. |
| `title`, `body` | 사람이 읽는 한 줄과 설명 |
| `data` | 기계가 읽는 값 |
| `dedupe` | 같은 키는 한 번만 기록 (반복 실행되는 작업용) |

**트리거가 자동으로 쓰는 것** (`src/event-schema.sql`): 주문 상태 변화(`order.sent/partial/filled/rejected/not_sent/uncertain/cancelled`, 자율·지시와 출처 포함), 제안(`proposal.created/accepted/dismissed`), 운용 제어(`control.halted/unhalted/paused/resumed/autonomous_live/live`), 위임 한도(`mandate.changed`), 시그널 생성(`signal.created`), 전략 상태(`strategy.paused/started`), 보고서(`report.published`), 주간 리뷰 수정안(`review.proposed`). 어느 경로로 바뀌어도 빠지지 않고, 기록이 실패해도 본 작업은 막지 않습니다(경고만 남김).

**직접 쓰는 것**: 그 밖의 일은 `recordEvent`로 남깁니다. 바뀌는 데이터와 같은 트랜잭션의 클라이언트를 넘기면 함께 커밋됩니다.

```ts
import { recordEvent } from './events.ts';
await recordEvent({ kind: 'strategy.demoted', severity: 'warning', market: 'KR', subject: 'strategy:' + id,
  title: '[추천 전략] ' + name + ' 강등', body: '추천 뒤 20거래일 성과가 기준 미달', data: { strategy: id } }, c);
await recordEvent({ kind: 'data.backfill.progress', market: 'KR', title: '국내 일봉 40%', dedupe: 'backfill:KR:40', data: { pct: 40 } });
```

읽기: `GET /api/events?after=<id>&before=<id>&kind=order&kind=proposal&limit=50&min=notice` (오너 전용, 최신순). `after`는 마지막으로 받은 id 이후만(폴링), `before`는 이전 페이지입니다. `kind`는 앞부분 일치(`order`는 `order.*`)입니다. AX 답변 근거에도 최근 15건이 들어갑니다.

## 도구·카드 등록부 (`src/ax-registry.ts`)

각 기능 모듈이 자기 도구와 카드를 등록합니다. 이름은 `영역_동작` snake_case입니다(모델 도구 이름에 점을 쓸 수 없습니다).

```ts
import { registerTools, registerActions, AxActionError, type AxTool, type AxAction } from './ax-registry.ts';

const dataCoverage: AxTool<{ market?: 'KR' | 'US' }> = {
  name: 'data_coverage',
  description: '시장별 일봉 수집 범위와 과거 채우기 진행률을 돌려줍니다. 추천 전략이 "데이터 수집 중"인 이유를 답할 때 씁니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'] } }, additionalProperties: false },
  ownerOnly: true,
  run: async (input, ctx) => coverage(input.market),          // 화면 API와 같은 함수
};

const strategyAdopt: AxAction<{ strategy_id: number; mode: 'auto' | 'alert' }> = {
  name: 'strategy_adopt',
  description: '전략을 채택해 자동매매에 씁니다.',
  input: { type: 'object', properties: { strategy_id: { type: 'integer', minimum: 1 }, mode: { type: 'string', enum: ['auto', 'alert'] } },
    required: ['strategy_id', 'mode'], additionalProperties: false },
  moneyMoving: false,                    // 주문·제안 승인 또는 자율 주문 권한 확대처럼 실전 비밀번호를 요구하는 작업이면 true
  draft: async (input, ctx) => ({ title: '…', description: '무엇이 바뀌고 무엇은 그대로인지', confirmLabel: '승인 · 채택' }),  // 아무것도 바꾸지 않음
  execute: async (input, ctx) => { /* 버튼을 누른 뒤 실행 */ return '채택했습니다.'; },  // 예상된 거절은 throw new AxActionError('…')
};

registerTools(dataCoverage);
registerActions(strategyAdopt);
```

- 입력 형식은 JSON Schema의 작은 부분집합입니다: `string`(enum, maxLength, pattern), `integer`/`number`(minimum, maximum), `boolean`, 문자열 `array`. 정의에 없는 입력은 거절됩니다.
- 조회 도구는 아무것도 바꾸지 않습니다. 바꾸는 일은 모두 카드로 만들고, 오너가 카드 버튼을 눌러야 `execute`가 실행됩니다. "승인해" 같은 문장은 버튼을 대신하지 않습니다.
- 카드는 `draftActionCard(turn, name, input)`(`src/chat-actions.ts`)로 대화 메시지에 저장되고, 기존 카드와 같은 화면·승인 경로(`POST /api/chat-actions/:id/confirm`)를 씁니다. `moneyMoving` 카드는 실전 계좌에서 카드 안에 오너 비밀번호를 받습니다.
- 지금 등록된 것(`src/ax-tools.ts`): 도구 `events_recent`, `orders_recent`, `proposals_pending`, `controls_get`, `portfolio_latest`; 카드 `proposal_accept`, `proposal_dismiss`. 모델이 도구를 골라 부르는 총괄 AI는 다음 단계에서 이 등록부를 그대로 씁니다(`toolSpecs`, `runTool`).

## 주문 출처 (`candidates.source`, `candidates.strategy_id`)

`origin = 'strategy'`(자율 주문)는 두 출처를 함께 뜻하므로 따로 기록합니다.

| source | 뜻 | strategy_id |
|---|---|---|
| `preopen` | 장전 AI 판단 | 없음 |
| `adopted` | 채택한 전략의 매매 의도에서 온 주문 (실행 라우터가 씀) | 채택 전략 |

주문 일지·후보 화면(웹, Windows)과 이벤트, AX 도구에 "장전 AI" 또는 전략 이름이 출처로 표시됩니다. 기존 `origin='strategy'` 후보는 서버 시작 때 `preopen`으로 채워집니다.

## 오른쪽 아래 AX 패널

웹(`web/dock.js`, `web/dock.css`)과 Windows 앱(`desktop/src/AxDock.tsx`)은 모든 화면의 오른쪽 아래에 AX 버튼을 둡니다. AX·보고서 화면에서는 버튼을 숨깁니다.

- 대화 탭은 AX 화면과 같은 대화방을 씁니다. 웹은 대화방 요소를 패널로 옮기고 "전체 화면"을 누르면 AX 화면으로 되돌립니다.
- 패널에서 보낸 질문에는 지금 보는 화면(`context`: page, title, market, symbol, name)이 붙습니다. 서버는 `screenContext`로 값을 검사하고, "이거/이 종목/얘"로 시작하는 질문은 고른 종목 이름으로 바꿔 읽습니다(`withScreenSymbol`). 근거 목록에는 "지금 보는 화면"이 붙습니다.
- 알림 탭은 `GET /api/events`를 20초마다 읽습니다. info보다 높은 새 이벤트 수를 버튼 배지로 보여 주고, 주문·보고서·시그널·전략 이벤트는 해당 화면을 엽니다.

## 총괄 AI 도구 호출 (`src/ax-supervisor.ts`)

오너가 AX 대화에서 묻는 말 가운데 문장 명령(`parseChatCommand`)으로 바로 처리되지 않는 것은 총괄 AI가 답합니다. 총괄 AI는 등록부의 도구를 씁니다.

- 조회 도구(`AxTool`)는 바로 실행하고, 결과에 근거 id `T-1`, `T-2`…를 붙여 모델에 돌려줍니다. 답변의 근거 목록에 "도구 · 이름"으로 나옵니다.
- 작업 카드(`AxAction`)는 `card_<이름>` 도구로 보입니다. 부르면 카드 초안만 저장하고, 실행은 오너가 카드 버튼을 눌러야 합니다. 한 대화 차례에 카드는 하나입니다. 모델에는 오너가 분명히 요청했을 때만 카드를 만들라고 지시합니다.
- 카드가 초안 때 고정해야 하는 값(설정 버전, 조회한 지정가 등)은 `AxCard.pin`에 담고, 실행 때 `input.pin`으로 받습니다. 그 사이 설정이 바뀌었으면 실행하지 않습니다.
- 요청은 저장하지 않는 방식(`store: false`)이라 차례마다 이전 도구 호출과 결과를 함께 보냅니다(`askModelWithTools`, 최대 5차례 뒤에는 도구 없이 답하게 함).

지금 등록된 것:

| 종류 | 이름 | 모듈 |
| --- | --- | --- |
| 조회 | `events_recent`, `orders_recent`, `proposals_pending`, `controls_get`, `portfolio_latest`, `reports_recent`, `report_read`, `candidates_recent` | `src/ax-tools.ts` |
| 조회 | `data_coverage` | `src/history.ts` |
| 조회 | `market_signals`, `signal_scorecard` | `src/market-signals.ts` |
| 조회 | `recommended_strategies` | `src/recommend.ts` |
| 조회 | `strategy_intents` | `src/adoption.ts` |
| 조회 | `market_temperature` | `src/market-temperature.ts` |
| 조회 | `watchlist_status` | `src/watchlist.ts` |
| 조회 | `calendar_events` | `src/event-calendar.ts` |
| 조회 | `reports_schedule` | `src/report-plans.ts` |
| 조회 | `ai_roles_status` | `src/ai-roles.ts` |
| 조회 | `sector_ranking` | `src/market-overview.ts` |
| 조회 | `strategies_mine` | `src/schedule-strategy.ts` |
| 조회 | `ai_traces_recent`, `ai_usage_daily`, `ai_prompt_versions` | `src/tracing.ts` |
| 조회 | `knowledge_search`, `knowledge_status` | `src/knowledge.ts` |
| 조회 | `storage_status` | `src/backup.ts` |
| 오너 대화 전용 | `decision_history`, `evaluations_review` | `src/ontology-ax.ts`, `src/evaluation-ax.ts` |
| 카드 | `proposal_accept`, `proposal_dismiss`, `mandate_set` | `src/ax-tools.ts` |
| 카드 | `order_place`, `controls_change` | `src/chat-actions.ts` |
| 카드 | `strategy_adopt` | `src/adoption.ts` |
| 카드 | `watchlist_change` | `src/watchlist.ts` |
| 카드 | `report_schedule_add`, `report_schedule_remove`, `report_publish` | `src/report-plans.ts` |
| 카드 | `ai_role_model_set` | `src/ai-roles.ts` |
| 카드 | `strategy_schedule_start`, `strategy_stop` | `src/schedule-strategy.ts` |
| 카드 | `ai_price_set` | `src/tracing.ts` |

등록부는 [의미 계층](semantic-layer.md)의 합성 조회 결과에 참조와 연결을 추가한다. [외부 AI 연결](ax/evidence/mcp.md)은 오너 대화 전용 도구와 모든 변경 카드를 제외한다. 실전 계좌에서 `moneyMoving`으로 분류한 작업은 카드 안에서 오너 비밀번호를 확인한다.

## 담당 AI 등록부 (`src/ai-roles.ts`)

[담당 AI 등록부](../src/ai-roles.ts)는 총괄 AI, 장전 판단 AI, 보고서 AI, 주간 리뷰 AI, 전략 연구 AI, 지식 저장소를 구분합니다. `taskRoles`에 없는 작업은 기타로 기록합니다. 지식 저장소의 임베딩 모델은 고정입니다.

- AX 패널의 담당 AI 또는 대화의 `ai_role_model_set` 카드에서 역할 모델을 바꿉니다. 총괄·보고서 역할을 저장하면 연관된 업무별 모델 지정이 해제됩니다. `POST /api/ai-roles`는 해당 역할에 대해 화면에서 읽은 `revision`을 대조합니다. [모델 배정과 복구](ax/operations/quality.md)를 참고하세요.
- 모든 호출은 `ai_calls`에 역할, 작업, 모델, 걸린 시간, 성공 여부, 오류, 토큰 수로 남습니다. 담당 AI 탭과 `ai_roles_status` 도구가 이것으로 역할별 마지막 호출과 오늘 호출 수를 보여 줍니다.
- 연결 방식은 `model.ts`의 `setModelRouting` 하나입니다. 호출부 코드는 바꾸지 않았고, 등록부가 없으면(테스트·스크립트) 키의 모델을 그대로 쓰고 기록하지 않습니다.
- 다른 제공자(예: Claude)는 다음 단계에서 이 등록부에 제공자 항목을 더해 붙입니다.

## 보고서 일정과 발행 (`src/report-plans.ts`)

보고서는 모두 `reports` 한 테이블과 보관함 한 목록에 쌓입니다. 일정은 세 갈래입니다.

- 한국 거래일에 장전 시장 보고서를 08:30, 매매 결과 보고서와 전체 포트폴리오 평가서를 18:00 KST에 발행합니다. 마감 일지는 각 시장의 장 마감 후에 작성합니다.
- 운영 관리 → 운영·계좌 → 추가 일반 평가서 예약에서 관리하는 시각(`settings.report_times`, 매일).
- AX 대화로 만든 요일별 일정(`report_schedules`: 시각, 요일 ISO 1~7(비우면 평일), 범위 portfolio·KR·US, 이름). 발행 id는 `R-SCH-<일정 id>-<날짜>`이고 보관함에서는 "추가 예약 평가서"로 분류됩니다. 공휴일은 따로 거르지 않습니다.

총괄 AI는 `reports_schedule` 도구로 전체 일정을 보고, `report_schedule_add`, `report_schedule_remove`, `report_publish`(지금 한 번 발행) 카드로 바꿉니다. 정기 보고서 발행이 꺼져 있으면 일정이 있어도 발행하지 않습니다.

보고서 AI(대화 차례가 없는 답변)도 등록된 조회 도구를 씁니다. 카드 도구는 받지 않습니다.
