# 앱 전용 MCP 서버

우리 앱의 `/mcp`는 **밖에 있는 AI 도구(Claude Code, Claude Desktop, Codex 등)가 우리 앱의 데이터를 직접 조회하게 해 주는 출입구**다. AX 총괄 AI가 쓰는 조회 도구 32개를 같은 모습으로 밖에 열어 주고, 앱 데이터 지도(자료)와 교차 질문 풀이 순서(프롬프트)도 함께 준다. 주문이나 설정을 바꾸는 기능은 열지 않는다.

도구·자료·프롬프트는 모두 [앱 데이터 이해 계층](semantic-layer.md)(`src/semantic/`)에서 나온다. 외부 AI가 "이 주문은 왜 나갔어?"처럼 여러 표에 걸친 질문을 한 번의 조회로 풀고, 결과의 ref(`order:O-017` 같은 `종류:id`)를 이어 넘겨 다음 조회로 가게 하려는 것이다.

코드: `src/mcp.ts`(프로토콜과 인증), `src/mcp-schema.sql`(연결 토큰 표), `src/ax-registry.ts`(도구 등록부), `src/server.ts`의 `/mcp`와 `/api/mcp/clients`, 자료·프롬프트·안내문은 `src/semantic/`. 테스트: `test/mcp.test.ts`, `test/semantic.test.ts`. 기준: 2026-12-11 앱 데이터 이해 계층 반영.

## 1. 무엇을 위한 것인가

자주 헷갈리는 점부터 정리한다.

| 질문 | 답 |
|---|---|
| 앱 안의 AI(AX, 장전 판단, 보고서)가 MCP로 도구를 부르나? | 아니다. 앱 안의 AI는 OpenAI 함수 호출로 등록부의 도구를 **직접** 부른다. MCP를 거치지 않는다. |
| 그럼 MCP가 AI API 비용이나 속도를 줄이나? | 직접 줄이지는 않는다. 앱 안 AI 호출은 MCP와 상관없이 그대로다. |
| 무엇이 좋아지나? | ① 터미널의 Claude Code 같은 외부 AI에게 "지난주 주문과 시그널 성적 보고 전략 고쳐 줘"처럼 물을 때, 화면을 복사해 붙이지 않아도 외부 AI가 정확한 숫자를 직접 가져간다. ② 도구를 한 번만 만들면 앱 안 AX와 외부 AI가 같이 쓴다. 기능을 추가할 때 두 번 만들지 않는다. ③ 외부 AI가 무엇을 조회했는지 AI 기록에 남는다. |
| 외부 AI가 주문을 낼 수 있나? | 없다. 조회만 된다. 바꾸는 일은 앱에서 오너가 카드를 눌러야 한다. |

## 2. 전체 구조: 등록부 하나, 출입구 둘

```mermaid
flowchart LR
  subgraph 기능 모듈
    A1[주문·포트폴리오<br/>ax-tools.ts]
    A2[시그널·전략<br/>market-signals · adoption · recommend · schedule-strategy]
    A3[시장 자료<br/>market-overview · market-temperature · event-calendar · history]
    A4[보고서<br/>report-plans]
    A5[AI 운영<br/>tracing · ai-roles · knowledge · backup]
  end
  A1 & A2 & A3 & A4 & A5 -- registerTools / registerActions --> R[(AX 등록부<br/>ax-registry.ts<br/>조회 도구 32 · 작업 카드 14)]
  R -- 조회 도구 + 작업 카드 --> AX[AX 총괄 AI<br/>ax-supervisor.ts<br/>OpenAI 함수 호출]
  R -- 조회 도구만 --> M[MCP 서버<br/>/mcp · mcp.ts]
  SEM[앱 데이터 이해 계층<br/>src/semantic<br/>개체 목록 · 합성 조회 · 플레이북] -- 합성 조회 6 · ref 붙이기 --> R
  SEM -- 자료 · 프롬프트 · 안내문 --> M
  AX --> U1[앱 화면의 AX 패널<br/>오너가 카드 버튼으로 실행]
  M --> U2[외부 AI 클라이언트<br/>Claude Code · Claude Desktop · Codex]
  R -. 같은 서비스 함수 .-> S[(PostgreSQL<br/>주문 · 시세 · 시그널 · 보고서 · AI 기록)]
```

- 각 기능 모듈이 자기 조회 도구(`AxTool`)와 작업 카드(`AxAction`)를 등록부에 올린다. 도구는 화면 API와 **같은 서비스 함수**를 부르므로 화면, AX, 외부 AI가 같은 숫자를 본다.
- 출입구 1, **AX 총괄 AI**: 조회 도구와 작업 카드를 모두 쓴다. 카드는 초안만 만들고, 실행은 오너가 버튼을 눌러야 한다.
- 출입구 2, **MCP 서버**: 조회 도구만 내보낸다(`mcpTools()`). 각 도구에 `readOnlyHint: true`, `destructiveHint: false` 표시를 붙인다.

## 3. 한 번의 호출이 지나가는 길

```mermaid
sequenceDiagram
  autonumber
  participant C as 외부 AI 클라이언트
  participant T as Tailscale Serve<br/>(tailnet 전용 HTTPS)
  participant S as server.ts
  participant M as mcp.ts
  participant R as 등록부 runTool
  participant D as PostgreSQL
  C->>T: POST /mcp (Bearer kismcp_…, JSON-RPC)
  T->>S: 127.0.0.1:18776
  S->>S: Origin 검사 (없거나 같은 출처만)
  S->>M: mcpHttp
  M->>D: 토큰 sha256으로 mcp_clients 조회 (끊은 연결 제외)
  M->>M: 분당 120회 · 본문 64KB · JSON 검사
  M->>M: JSON-RPC 해석 (initialize / tools/list / tools/call …)
  M->>R: tools/call → runTool(name, args)
  R->>R: 입력 스키마 검사 (모르는 필드 거절)
  R->>D: 화면과 같은 서비스 함수로 조회
  D-->>R: 결과
  R-->>M: 결과 JSON
  M->>D: ai_traces · ai_spans에 mcp 기록, 호출 수·마지막 사용 시각 갱신
  M-->>C: 200 결과 JSON 텍스트 (200KB 넘으면 잘라서)
```

메서드별 동작:

| 메서드 | 동작 |
|---|---|
| `initialize` | 클라이언트가 보낸 프로토콜 버전이 지원 목록(2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26)에 있으면 그대로, 없으면 최신으로 답한다. 서버 이름과 사용 안내문(개체 목록에서 만든 앱 데이터 지도와 합성 도구 안내)을 준다. 하루 한 번 앱 알림 "외부 AI 연결: <이름>"을 남긴다. |
| `tools/list` | 조회 도구 32개의 이름, 설명, 입력 스키마 |
| `tools/call` | 도구 실행. 도구가 `{error}`만 돌려주면 `isError: true` |
| `resources/list` | 앱 데이터 지도 `kis://schema/entities`와 개체 종류별 `kis://schema/entities/<종류>` 13개 |
| `resources/templates/list` | `kis://entity/{ref}` (기록 한 건과 앞뒤 연결) |
| `resources/read` | 위 자료를 JSON으로. 없는 자료(ref는 맞지만 기록이 없거나 AI에게 보여 줄 수 없는 자료 포함)는 -32002, 잘못된 ref나 잘못된 % 인코딩은 -32602. 읽기도 트레이스 `mcp`로 남는다. 도구 `entity_get`은 같은 경우 오류 대신 `{found:false}`를 돌려준다. |
| `prompts/list`, `prompts/get` | 플레이북 6개(주문 경위 추적, 종목 점검, 전략 성과 리뷰, 과거 판단 재현, 하루 운영 점검, 이상 징후 설명). 필수 입력이 빠지면 -32602 |
| `ping` | 빈 응답 |
| 알림(id 없는 메시지) | 202, 본문 없음 |
| 그 밖 | JSON-RPC 오류 -32601 |

전송은 Streamable HTTP 중 가장 단순한 형태다. POST 한 번에 JSON-RPC 한 건, 응답은 `application/json`이고 SSE 스트림과 세션이 없다. 공식 SDK 없이 200줄 정도로 직접 구현했다. 조회만 하는 서버라서 SDK가 주는 세션·스트림 기능이 필요 없고, 의존성을 늘리지 않기 위해서다.

## 4. 연결을 만들고 끊는 흐름

```mermaid
flowchart TD
  O[오너: 설정 › AI 운영 › 외부 AI 연결] -->|이름 입력 · 만들기| K[서버: kismcp_ 토큰 생성<br/>DB에는 sha256만 저장<br/>activity에 mcp.client.create]
  K -->|토큰은 이때 한 번만 보임| P[화면에 claude mcp add 명령 표시]
  P --> CL[오너 PC의 AI 도구에 등록<br/>claude mcp add --transport http kis https://tailnet주소:9444/mcp<br/>--header 'Authorization: Bearer 토큰']
  CL --> USE[외부 AI가 도구 조회]
  USE --> LOG[AI 운영 › 기록 탭에 mcp 트레이스<br/>연결 목록에 호출 수 · 마지막 사용]
  O -->|끊기| RV[revoked_at 기록 → 다음 요청부터 401]
```

- 연결은 최대 10개, 토큰은 다시 볼 수 없다. 잃어버리면 끊고 새로 만든다.
- 연결마다 이름이 있어서 기록에서 어떤 도구가 무엇을 조회했는지 구분된다.

## 5. 내보내는 조회 도구 32개

| 영역 | 도구 |
|---|---|
| 교차 조회(합성) | `order_lineage` 주문 경위, `symbol_360` 종목 한눈에, `strategy_360` 전략 한눈에, `decision_replay` 그때 자료로 판단 재현, `entity_get` ref 한 건과 연결, `schema_describe` 앱 데이터 지도 |
| 계좌·주문 | `portfolio_latest` 계좌 평가, `orders_recent` 최근 주문, `candidates_recent` AI 후보, `proposals_pending` 대기 중인 제안, `controls_get` 일시중지·위임 한도 |
| 시그널·전략 | `market_signals` 오늘 신호, `signal_scorecard` 신호 성적표, `recommended_strategies` 추천 전략, `strategies_mine` 내 전략, `strategy_intents` 전략 실행 의도, `watchlist_status` 관심종목 |
| 시장 자료 | `market_temperature` 시장 온도계, `sector_ranking` 업종 흐름, `calendar_events` 이벤트 캘린더, `data_coverage` 자료 보유 범위 |
| 보고서 | `reports_recent` 최근 보고서, `report_read` 보고서 본문, `reports_schedule` 발행 일정 |
| 기록·알림 | `events_recent` 앱 알림과 이벤트 |
| AI 운영 | `ai_traces_recent` AI 호출 기록, `ai_usage_daily` 일별 사용량, `ai_prompt_versions` 프롬프트 버전, `ai_roles_status` 담당 AI 모델, `knowledge_search` 지식 검색(시점 필터), `knowledge_status` 지식 저장소 상태, `storage_status` 디스크·백업 |

내보내지 않는 작업 카드 14종: 주문(`order_place`), 운용 제어(`controls_change`), 위임 한도(`mandate_set`), 제안 수락·무시, 전략 채택·정기 매수 시작·중지, 관심종목 변경, 보고서 일정·발행, 담당 AI 모델, AI 단가 등록.

도구 목록은 등록부에서 만들어지므로, 모듈이 새 조회 도구를 등록하면 MCP에도 자동으로 나타난다. 주문·후보·제안·보고서·알림·의도·전략·보유 종목을 돌려주는 도구 9개의 결과 줄에는 `ref`가 붙고, 이어진 기록이 있으면 `links`도 붙는다(이어진 기록이 없는 줄에는 `links`가 없다. 원래 값은 그대로).

외부 AI에게 처음 시킬 말로는 "kis://schema/entities 자료를 먼저 읽어" 또는 프롬프트 `order_trace`가 좋다.

## 6. 안전 장치

| 위험 | 막는 방법 |
|---|---|
| 아무나 접속 | Tailscale Serve로 tailnet 안의 내 기기에서만 닿는다. 공개 인터넷에 열지 않는다. |
| 토큰 유출 | DB에는 sha256만 저장, 상수 시간 비교, 연결별 즉시 끊기 |
| 브라우저 악용 | `Origin`이 있으면 같은 출처만 통과(다른 사이트의 페이지가 요청을 보내지 못함) |
| 과도한 호출 | 연결별 분당 120회(429), 요청 본문 64KB, 결과 200KB에서 자름 |
| 돈이 움직이는 일 | 카드를 내보내지 않음. 주문·설정 변경 경로가 MCP에 없다. |
| 무엇을 봤는지 모름 | 호출을 트레이스 `mcp`로 기록(기록 저장이 실패해도 호출 결과는 돌려주므로 빠짐없는 감사 기록은 아님), 하루 한 번 연결 알림 |

## 7. 설계와 달라진 점, 남은 일

- 설계(docs/design-notes/2026-12-11-llmops.md)에는 "조회 + 카드 초안" 권한이 있었다. 구현은 **조회만** 열었다. 외부 AI가 카드 초안을 만들고 앱에서 오너가 실행하는 방식은 필요해지면 `scope`를 넓혀 추가한다.
- 설계는 공식 TypeScript SDK를 쓰려 했지만, 도구 호출만 하는 서버라 직접 구현으로 바꿨다.
- claude.ai 웹 커넥터, ChatGPT, OpenAI 호스티드 MCP는 공개 HTTPS 주소와 OAuth가 필요해서 지금은 연결되지 않는다. 공개하려면 Tailscale Funnel이나 Cloudflare Tunnel과 OAuth 인증을 따로 설계해야 한다.
- 보고서 본문을 자료로 따로 내보내지는 않는다. `kis://entity/report:<id>`가 앞부분(600자)을, 도구 `report_read`가 본문을 최대 6,000자까지 준다. 더 긴 보고서는 잘린 채로 온다.
- 테이블 관계를 외부·앱 안 AI가 함께 이해하게 하는 다음 설계(엔티티 카탈로그, ref, 복합 조회, 플레이북을 resources·prompts로 노출)는 [앱 데이터 이해 계층과 MCP 확장 설계](design-notes/2026-12-11-semantic-layer-mcp.md)에 있고, 2026-12-11 구현했다([앱 데이터 이해 계층](semantic-layer.md)). 앱 안의 AI는 MCP를 거치지 않고 같은 층을 직접 부른다.
