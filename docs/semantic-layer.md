# 앱 데이터 이해 계층

[문서 목차](README.md) · [주문 경위 조회 비용](ax-benchmark.md) · [판단 근거와 조회 화면](ax/evidence/README.md) · [외부 도구의 권한 범위](ax/evidence/mcp.md)

v0.6.0의 [금융 온톨로지와 판단 추적](ontology.md)은 오너 전용이다. 아래 공용 참조와 외부 MCP에는 새 비공개 자료를 추가하지 않는다.

화면, 앱 안의 AI(AX 총괄·보고서), 외부 AI(MCP)가 **같은 방법으로** 앱 데이터를 읽게 하는 층입니다. 코드는 `src/semantic/`에 있습니다.
설계 배경과 다른 안과의 비교는 [설계 기록](design-notes/2026-12-11-semantic-layer-mcp.md)에 있습니다.

## 왜 만들었나

앱의 기록은 70개 넘는 표에 나뉘어 있습니다. "이 주문은 왜 나갔어?"에 답하려면 시그널 → 전략 → 매매 의도 → 후보 → 제안 → 주문 → 매매 일지 → 시그널 결과를 차례로 이어야 합니다.
전에는 AI가 이 연결을 몰라서 도구를 여러 번 부르며 id를 맞춰 봐야 했고, 화면은 화면대로 따로 쿼리를 짰습니다. 외부 AI는 표 구조를 알 길이 없었습니다.

이 층은 연결을 **한 곳에 적고**, 자주 묻는 교차 질문을 **한 번의 조회**로 만듭니다. MCP를 모든 흐름의 관문으로 바꾸지는 않았습니다.
앱 안의 AI는 지금처럼 함수를 직접 부르고, MCP는 같은 층을 바깥에 내보내는 얇은 출입구로 남습니다.

```mermaid
flowchart LR
  subgraph 쓰는 곳
    W[웹·Windows 화면]
    AX[AX 총괄·보고서 AI]
    EXT[외부 AI · MCP]
  end
  subgraph 이해 계층 src/semantic
    C[개체 목록<br/>entities.ts]
    V[합성 조회<br/>views.ts]
    SH[결과 정리<br/>shape.ts]
    PB[플레이북<br/>playbooks.ts]
  end
  W -->|/api/semantic/*| V
  AX -->|도구 직접 호출| V
  AX --> SH
  EXT -->|/mcp tools·resources·prompts| V
  EXT --> C
  EXT --> PB
  V --> DB[(PostgreSQL)]
  C -. 스키마 일치 테스트 .-> DB
```

## 구성

| 파일 | 하는 일 |
|---|---|
| `refs.ts` | ref(참조) 형식 `종류:id`. 종목만 `stock:시장:코드`(예: `stock:KR:005930`). 알림의 `subject`, 지식 저장소의 문서 id와 같은 형식입니다. |
| `entities.ts` | 개체 13종(종목, 시그널, 전략, 매매 의도, 주문 후보, 제안, 주문, 매매 일지, 보고서, 뉴스, 공시, AX 대화, 알림)의 표·키·시각의 뜻·단위·연결·읽는 도구. |
| `views.ts` | 합성 조회 6개(아래). 모두 읽기 전용이고, 결과 줄마다 ref가 붙습니다. |
| `shape.ts` | 기존 조회 도구 9개(주문, 후보, 제안, 보고서, 알림, 매매 의도, 내 전략, 포트폴리오 등)의 결과 줄에 `ref`와 `links`를 **더합니다**. 값은 바꾸지 않습니다. |
| `playbooks.ts` | 교차 질문 6가지의 풀이 순서. MCP 프롬프트와 AX 추천 질문으로 나가고, MCP 서버 안내문도 여기서 개체 목록으로 만듭니다. |
| `tools.ts` | 합성 조회를 AX 도구 등록부에 올립니다. 등록부를 쓰는 AX와 MCP가 함께 받습니다. |

### 합성 조회

| 도구 | 답하는 질문 | 잇는 표 |
|---|---|---|
| `order_lineage` | 이 주문은 어떤 경위로 나갔나(또는 왜 안 나갔나) | signals, signal_decisions, strategies, strategy_intents, candidates, order_proposals, live_approvals, orders, journal, app_events, signal_outcomes |
| `symbol_360` | 이 종목에 대해 앱이 가진 것 전부 | instruments, quotes, valuations, watchlist, daily_prices, signals, strategy_intents, candidates, orders, disclosures, app_events |
| `strategy_360` | 이 전략은 어떻게 하고 있나 | strategies, strategy_versions, backtest_runs, strategy_allocations, strategy_scorecards, strategy_reviews, signals, strategy_intents, orders, signal_outcomes |
| `decision_replay` | 그때 알던 자료로 보면 판단이 타당했나 | 판단 시각 이전의 daily_prices, disclosures, research(AI 허용분), reports, app_events, 성적표 ↔ 이후 일봉·시그널 결과·주문 |
| `entity_get` | ref 한 건과 그 앞뒤 연결 | 개체 목록의 연결을 그대로 따라감 |
| `schema_describe` | 어떤 개체가 있고 어떻게 이어지나 | 개체 목록 |

`order_lineage`는 주문·후보·제안·의도·시그널 어느 ref로 시작해도 같은 경위를 돌려줍니다. 시그널 없이 만들어진 후보는 "장전 AI 판단" 또는 "AX 대화 지시"로 보입니다.
`decision_replay`는 판단 시각 **이전** 기록만 `knownThen`에 넣고, 그 뒤에 생긴 것은 `learnedLater`로 따로 둡니다. 지식 저장소의 `known_at` 규칙과 같은 생각입니다(미래 정보가 섞이지 않게).

경계는 이렇게 정합니다.

- 일봉: 시그널과 시그널에서 나온 후보·주문은 그 시그널이 본 종가 봉(`bar_day`)까지, 장전 후보와 대화 주문은 판단한 날 전날 봉까지.
- 공시: 접수일과 앱이 처음 받은 시각(`fetched_at`)이 모두 판단 전이어야 합니다.
- 뉴스: 그 시장 뉴스와 공통(WORLD) 뉴스 중 기사 시각(`as_of`)과 받은 시각(`received_at`)이 모두 판단 전인 것. `model_allowed=false` 자료는 빠집니다.
- 성적표: 그 판단의 전략 버전 것 중 판단 전에 계산된(`computed_at`) 것만. 그날 성적표가 판단 뒤에 다시 계산돼 덮어써졌거나 버전을 알 수 없으면 없다고 답합니다.

`entity_get`과 `kis://entity/{ref}`도 `model_allowed=false` 자료는 찾지 못한 것으로 답합니다. `symbol_360`의 "자동매매 제외" 깃발은 주문 관문과 같은 공시 위험 규칙(block 90일, caution 30일)과 종목 마스터 깃발로 정합니다.

### 플레이북

| 이름(MCP 프롬프트) | 하는 일 |
|---|---|
| `order_trace` 주문 경위 추적 | 최근 주문 또는 주어진 ref의 경위를 시간 순서로 설명 |
| `symbol_check` 종목 점검 | 한 종목의 보유·관심·시그널·의도·주문·공시·알림 점검, 자동매매 제외 공시 먼저 경고 |
| `strategy_review` 전략 성과 리뷰 | 백테스트 등급과 실제 시그널 결과를 나란히 비교 |
| `decision_replay` 과거 판단 재현 | 그때 알던 것과 나중에 안 것을 나눠 평가 |
| `daily_ops` 하루 운영 점검 | 운용 상태 → 경고 알림·대기 제안 → 주문 |
| `anomaly_explain` 이상 징후 설명 | 경고 알림 하나의 원인을 대상 기록을 따라가며 설명 |

## 쓰는 곳

- **AX 총괄 AI**는 여러 기록을 한 번에 읽는 합성 조회와 `ref`를 이용합니다. 질문 예시는 입력란에 문장을 넣고 오너가 전송합니다. 실제 도구 목록은 오너 대화, 조회 전용, 보고서, 외부 MCP의 권한에 따라 달라집니다.
- **외부 AI(MCP).** 도구에 더해 자료(resources)와 프롬프트(prompts)를 받습니다. 자세한 것은 [MCP 문서](mcp.md).
- **화면(웹·Windows 같은 내용, 오너 전용).**
  - 주문·후보 상세 아래에 **경위**(시간 순서 줄기)와 **그때 자료로 보기**(판단 재현) 전환.
  - AX 답변 속 ref 글자(예: `order:O-017`)는 버튼이 되어 그 기록을 엽니다. 웹은 상세 창으로, Windows는 그 답변 아래에 펼칩니다.
  - AX 알림의 **왜?** 버튼: 대상이 주문·후보·의도·시그널·전략·종목이면 경위나 한눈에 보기를 엽니다.
  - 운영 관리 › AI 운영 › **데이터 지도**에서 개체·관계와 합성 조회, 플레이북을 확인합니다.
- **화면용 API**(오너 로그인): `GET /api/semantic/catalog`, `/playbooks`, `/lineage?ref=`, `/entity?ref=`, `/replay?ref=`, `/symbol?market=&symbol=`, `/strategy?id=`. 잘못된 ref는 400과 문장으로 답합니다.

## 지키는 규칙

- **읽기만.** 이 층은 아무것도 바꾸지 않습니다. 주문·설정 변경은 지금처럼 오너가 누르는 카드로만 일어납니다.
- **오너 전용.** 합성 조회는 기록 전체를 잇기 때문에 오너 세션과 MCP 연결 토큰에서만 열립니다. 데모 세션은 `schema_describe`(구조 설명)만 씁니다.
- **스키마와 함께 움직인다.** `test/semantic.test.ts`가 `src/*.sql`을 읽어 개체 목록의 표·열·연결 열이 실제로 있는지, 적어 둔 도구가 등록돼 있는지, 플레이북 순서에 나온 도구가 있는지, 등록부에 이름·설명이 겹치는 도구가 없는지 확인합니다. 표를 바꾸면 이 테스트가 먼저 알려 줍니다.
- **안내문은 한 곳에서.** MCP 서버 안내문은 개체 목록으로 만들므로 코드와 따로 놀지 않습니다.

## 평가

`eval/semantic-questions.json`에 여러 표에 걸친 질문 30개(주문 경위 7, 종목 5, 전략 5, 판단 재현 4, 운영 4, 이상 징후 3, 구조 2)와 질문마다 기대하는 도구가 있습니다.
v0.5.0의 `ops/eval-semantic.mjs`는 고정된 합성 자료와 응답만으로 이전 방식과 개선 방식을 함께 채점합니다. `--baseline`은 이전 경로의 상세 행을 선택합니다. 키·네트워크·운영 데이터 없이 실행하며 실제 모델의 품질이나 비용을 측정한 결과와 구분합니다.

실제 모델끼리 비교하려면 모의 환경의 AI 운영 화면에서 합성 자료 범위, 모델, 금액을 확인한 뒤 회차별로 승인합니다. [홈 서버 운영](../ops/README.md)에서 실행 조건을 확인할 수 있습니다.

## 새 개체를 더할 때

1. `refs.ts`의 `refKinds`에 종류를 더합니다.
2. `entities.ts`에 표·키·시각·열·연결·읽는 도구를 적습니다. 연결의 `via`는 `표.열`이고, 그 열은 두 개체 중 한쪽 표에 있어야 합니다.
3. 필요하면 `shape.ts`에 그 개체를 돌려주는 도구의 규칙을 더합니다.
4. `node --test test/semantic.test.ts`로 스키마 일치를 확인합니다.
