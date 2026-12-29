# KIS AI Trading Desk

**국내·미국 주식의 장전 판단부터 한국투자증권(KIS) 모의 주문, 체결 확인, 사후 평가까지 자동화한 개인 운용 시스템입니다.**

“이 종목을 왜 샀고, 몇 주가 실제로 체결됐을까?” 이 질문에 답하려면 장전의 기사와 공시, AI의 판단문, 서버의 주문 기록, 증권사의 체결 내역을 대조해야 합니다. 이 자료들을 하나의 주문에서 따라갈 수 있도록 연결하고, **AX 대화와 보고서가 같은 근거를 재사용**하도록 설계했습니다.

[공개 데모](https://juhkang-lab.tail85afb5.ts.net/projects/kis-ai-trading) · [Notion 프로젝트 사례](https://juhyunkang-portfolio.notion.site/422595a00da98110be3ec4ec1bce4aff) · [문서 목차](docs/README.md) · [화면 안내](docs/ui/README.md) · [검증 현황](docs/review/README.md) · [변경 이력](CHANGELOG.md) · [Windows 다운로드](https://github.com/juhyunk0820/kis-ai-trading/releases/tag/desktop-latest)

[① 데이터와 매매](#1-데이터와-매매) · [② 금융 온톨로지](#2-금융-온톨로지) · [③ AX와 GraphRAG](#3-ax와-graphrag) · [④ LLMOps](#4-llmops) · [검증 결과](#무엇을-측정했나)

## 1. 데이터와 매매

**데이터를 어떻게 모아 매매 판단에 쓰는가?** 홈 서버의 Docker에서 실행하는 Node.js 작업자가 출처별로 자료를 수집하고 PostgreSQL에 저장합니다. 시장·종목·거래일을 맞추고, 공시와 기사에는 언제 공개됐고 앱이 언제 알았는지 기록합니다.

```mermaid
flowchart TD
  K["KIS · 시세와 계좌"] --> P[("PostgreSQL · 원천별 기록")]
  D["DART·SEC · 공시와 재무"] --> P
  N["뉴스와 경제 발표"] --> P
  P -->|후보·구매력·허용 자료| M["장전 AI 판단"]
  P --> X["원천 자료와 판본"]
  M -->|매수·매도 제안| G["한도·위험·수량 검사"]
  M -->|보류| H["사유 기록"]
  G -->|통과| O["KIS 주문과 체결 대조"]
  G -->|제한| H
  O --> R["판단 추적 · AX 조회 · 보고서"]
  H --> R
  X --> R
  classDef focus fill:#d9f7ec,stroke:#167967,color:#103c34
  classDef source fill:#eaf2ff,stroke:#5876a6,color:#1d395d
  class K,D,N source
  class M,R focus
```

서버가 거래대금·재무·추세 등으로 후보를 좁히면 AI가 후보와 계좌 상황, 허용된 자료를 읽고 방향·수량·이유를 제안합니다. 정규장에 서버가 주문 가능 수량과 위임 조건을 다시 검사하고, 통과한 주문은 전송 전에 기록합니다. SEC 13F는 기관의 과거 보유 내역을 분석하는 별도 자료입니다.

[수집원별 사용처](docs/data/README.md) · [장전 선별과 판단](docs/trading/preopen.md) · [주문 경로와 승인](docs/order-classes.md) · [서버 실행 구조](docs/architecture/README.md)

## 2. 금융 온톨로지

**같은 종목을 다룬 기록 중 무엇이 실제로 연결돼 있는가?** 금융 온톨로지는 ‘기업이 종목을 발행한다’, ‘하나의 주문에 여러 체결이 생긴다’처럼 데이터의 의미와 관계를 정의합니다. PostgreSQL에서 발행사와 상장 종목을 구분하고, 모델 요청 기록과 주문 식별자를 따라 지식 그래프를 구성합니다.

```mermaid
flowchart LR
  C["발행사"] -->|발행| S["상장 종목"]
  S -->|판단 대상| D["장전 판단"]
  S -.->|종목 언급| N["기사 1판"]
  D -->|요청에서 확인| N
  N --> A["원천 기사"]
  B["나중에 받은 정정판"] --> A
  D -->|후보 ID| O["주문"]
  O -->|주문번호| F["누적 체결"]
  classDef focus fill:#d9f7ec,stroke:#167967,color:#103c34
  class D,N focus
```

예를 들어 장전 판단 뒤에 기사가 정정됐다면 최신 기사로 과거 판단을 설명할 수 없습니다. **종목이 언급된 자료**, **실제로 AI에 전달한 판본**, **판단문에 적힌 이유**를 구분합니다. 전달 기록만으로 특정 기사가 매수를 유발했다고 단정하지 않습니다.

[개체와 관계 설계](docs/ontology.md) · [정정 기사 대조 사례](docs/ax/evidence/graphrag.md) · [주문과 체결 연결](docs/trading/execution.md)

## 3. AX와 GraphRAG

**사람이 화면을 옮겨 다니며 하던 대조 작업을 어떻게 줄였는가?** 오너가 주문 하나를 선택해 질문하면 AX는 등록된 도구로 주문 경위와 체결 기록을 함께 조회할 수 있습니다. 판단 당시의 자료까지 확인하려면 **근거 추적**에서 GraphRAG를 선택합니다.

```mermaid
flowchart TD
  U["웹·Windows · 오너 요청"] --> Q["AX 대화"]
  U --> E["근거 추적 · GraphRAG"]
  U --> C["주문·변경 요청"]
  Q -->|AI가 도구 선택| T["공통 조회 도구"]
  X["외부 AI · 자체 MCP"] ---|조회만 허용| T
  T -->|앱 내부| A["AX 답변과 출처"]
  E --> G["시점·관계·판본 대조"]
  V["선택적 의미 검색"] -.-> G
  G --> B["근거 조회 · 보고서 미리보기"]
  C --> W["승인 카드"]
  W -->|오너 승인| H["서버 재검사 후 실행"]
  classDef focus fill:#d9f7ec,stroke:#167967,color:#103c34
  class T,G focus
  classDef owner fill:#fff3dd,stroke:#ab762c,color:#6b4415
  class W,H owner
```

| 요청 예시 | 서버와 AI가 하는 일 | 사용자에게 보이는 결과 |
| --- | --- | --- |
| “이 주문은 왜 나갔어?” | AX가 주문 참조값으로 전략·후보·주문·체결을 묶어 읽고 설명합니다. | 답변, 출처, 근거 보기 |
| “당시 읽은 기사와 이후 결과를 구분해 줘.” | GraphRAG가 판본과 전달 기록을 대조합니다. 선택적으로 pgvector로 관련 자료를 찾거나 GPT로 확정된 근거의 순서를 정리합니다. | 판단 당시 근거, 사후 사실, 확인할 수 없는 부분 |
| “세 종목을 5주씩 매수하고 평가서도 만들어 줘.” | 종목별 주문과 평가서를 나눠 승인받습니다. 후속 체결은 같은 평가서의 주문 구역에 반영합니다. | 선택 가능한 승인 카드와 보관함의 평가서 |

앱과 자체 MCP(Model Context Protocol) 서버는 조회 도구 **32개**를 공유합니다. 앱 오너 대화에는 조건에 따라 2개를 더 제공합니다. 변경 작업은 앱의 승인 카드 14종으로 처리합니다. 외부 MCP는 조회만 허용합니다. 장전 자율 주문은 사전에 정한 위임 규칙을 따릅니다.

[AX 대화 처리](docs/ax/chat/README.md) · [근거 추적과 미리보기](docs/ax/evidence/README.md) · [주문과 평가서 연동](docs/ax/chat/orders.md) · [자체 MCP 서버](docs/mcp.md)

## 4. LLMOps

**모델을 바꾸면 답변의 근거와 비용은 어떻게 달라지는가?** 장전 판단·AX 대화·보고서의 호출을 업무별로 추적합니다. 모델 이름과 함께 지시문·출력 형식·도구 이름으로 만든 버전을 기록해 어떤 조건에서 결과가 나왔는지 확인합니다.

```mermaid
flowchart TD
  A["운영 중인 AI 업무"] --> T["모델·지시문 버전 기록"]
  T --> O["도구·비용·오류 추적"]
  S["동일한 질문과 자료"] --> B["현재 모델"]
  S --> C["후보 모델"]
  B --> V["근거·실패·지연·비용 비교"]
  C --> V
  O -.->|운영 이력 참고| J["적용 조건 확인과 오너 검토"]
  V --> J
  J -->|보류| K["현재 모델 유지"]
  J -->|승인| N["업무별 모델 변경"]
  N -->|장애 시| R["오너가 복구 여부 결정"]
  classDef focus fill:#d9f7ec,stroke:#167967,color:#103c34
  classDef owner fill:#fff3dd,stroke:#ab762c,color:#6b4415
  class O,V focus
  class J,R owner
```

AX 조회와 포트폴리오 평가서는 같은 입력으로 후보 모델을 비교한 뒤 업무별로 적용할 수 있습니다. 장전 판단 실험은 과거 자료를 격리해 재생하며 주문을 전송하지 않습니다. **운영 관리 → AI 운영**에서 호출별 기록과 비용, 비교 결과를 확인하고 오너가 적용·복구를 결정합니다.

[호출 기록과 지식 저장소](docs/llmops.md) · [역할별 모델 설정](docs/ax/operations/README.md) · [비교·예산·복구 조건](docs/ax/operations/quality.md)

## 운용 화면에서 한 주문 따라가기

![합성 계좌 운용 데스크의 시장별 진행 단계와 부분 체결](docs/screenshots/v1.0.8-home.png)

*웹과 React Native Windows 앱은 같은 서버 기록을 조회합니다. 위 화면은 합성 계좌 예시이며 Lab 공개 요약에서는 계좌 금액과 수량을 제외합니다.*

**[주문 상세](docs/ui/README.md#부분-체결-화면-읽기)에서 서버 허용 10주, 접수 10주, 누적 체결 6주를 확인할 수 있습니다.** AI의 최초 제안 수량은 이 화면에서 미확인입니다. 남은 4주의 최종 상태는 이후 증권사 기록과 대조해야 합니다.

| 확인하려는 내용 | 화면에서 확인하는 방법 |
| --- | --- |
| 후보가 있는데 왜 매수하지 않았나? | 운용 데스크에서 미선정·AI 보류·구매력 부족·[서버 매수 제한](docs/trading/ai-gate.md)을 구분합니다. |
| 판단이 좋았나? 계좌에도 이익이 났나? | [판단 이후 지수 대비 성과](docs/performance/assessment.md)와 [비용·입출금을 반영한 계좌 성과](docs/performance/account.md)를 따로 봅니다. |
| 과거 평가를 재현할 수 있나? | [Airflow](docs/performance/airflow.md)로 고정한 자료를 다시 평가하고 결과를 대조합니다. |

## 무엇을 측정했나

| 검증 질문 | 기록된 결과 | 해석할 때 주의할 점 |
| --- | --- | --- |
| 주문 경위를 더 적은 조회로 설명할 수 있나? | [합성 3문항](docs/ax-benchmark.md)의 호출 합계 **12회 → 3회** | 내부 SQL은 12회 → 31회로 늘었고 조회 시간도 길어졌습니다. |
| GraphRAG가 답변에 필요한 인용을 보강했나? | [질문 3건과 보고서 1건](docs/design-notes/v0.7.0/validation.md)에서 필수 인용 완비 **2건 → 3건** | 고정 응답 시험은 양쪽 27/30으로 같았습니다. 실험 비용이 늘어 기본 전환을 보류했습니다. |

[버전·표본별 측정표와 한계](docs/review/benchmarks.md) · [제품 검증과 남은 과제](docs/review/README.md)

## 시작하기

처음에는 [개발용 합성 계좌로 실행](ops/README.md)하세요. **모의 환경은 KIS 모의 서버에 주문을 전송할 수 있습니다.** 실전 계좌 전환은 별도 검증과 승인이 필요합니다.

[소스 검사](docs/review/README.md#소스에서-시작하기) · [Windows 설치와 복구](docs/operations/windows.md) · [데이터 수집](docs/data/README.md) · [전략과 매매](docs/trading/README.md) · [자산과 성과](docs/performance/README.md) · [AX와 보고서](docs/ax/README.md) · [서비스 운영](docs/operations/README.md)

<!-- release:start -->
## v1.0.8 / FIX · DATA · UI · IMPROVE · DOCS / 2026-12-29

### 주문 상태와 재무 자료 확인 개선

주문 중지와 대조 범위를 명확히 하고 수집 자료와 Windows 업데이트 상태를 더 정확하게 표시합니다.

- [FIX] 13F 공시와 상세를 함께 저장하고, 보유 수량 증감과 평가 비중을 구별합니다.
- [DATA] 전년도 자료가 빠지면 연속 흑자와 전년 대비 성장을 가산하지 않습니다.
- [UI] 직접 채택한 주문의 정지 범위, 접수 대조 대상과 미국 구매력 확인 경로를 안내합니다.
- [IMPROVE] AI 운영에서 모델 비교로 바로 이동하고 외부 조회 범위와 검색 비용 조건을 확인합니다.
- [FIX] Windows 설치 중 다시 로그인하면 진행 상태를 복원하고 동시 설치와 복구 오류를 구분합니다.
- [DOCS] 기능별 사용법과 검증 범위를 메뉴별로 연결했습니다.
<!-- release:end -->

[버전별 주요 변화](docs/README.md#버전별-변화) · [전체 공지](CHANGELOG.md) · [버전 관리](docs/versioning.md)

## 출처와 라이선스

- [TradingView Lightweight Charts](https://www.tradingview.com/lightweight-charts/) · Apache-2.0
- [SBHNews](https://www.sbhnews.com/data-use) 공개 경제 기사 · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). 보고서의 분석은 기사와 계좌 자료로 재구성한 해설입니다.
