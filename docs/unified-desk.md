# 통합 운용 화면과 코드 안내

[메뉴별 사용 안내](ui/README.md) · [서버와 화면의 연결](architecture/README.md)

[사용법](operation-guide.md) · [버전과 공지](versioning.md) · [업데이트·복구](releases.md) · [변경 이력](../CHANGELOG.md)

## 기간과 대상을 고르는 순서

웹과 Windows의 8개 메뉴에서 기존 20개 화면을 세분화하고 성과 분석과 바로가기를 더했다. 모의 오너는 28개 목적지를 쓸 수 있다. 합성 계좌에는 일별 명세 탭이 없으며, 권한과 계좌 모드에 따라 표시 범위가 달라진다. 웹은 화면 전체, Windows는 운용 데스크의 성과 차트와 성과 분석·종목 비교·손익 캘린더에서 밝은 테마를 선택할 수 있다.

1. **자산·성과 → 성과 분석**에서 전체 계좌 또는 종목을 고른다. 기본은 최근 1주이며 일주일 미만이면 전체 기록을 연다. 날짜 단추를 누르면 시작일과 종료일을 직접 입력할 수 있다. 기록보다 긴 기간 단추는 비활성화한다. 기간은 시작일 최종 잔고 직후부터 종료일 최종 잔고까지다. 당일은 진행 중으로 표시한다.
2. **조회 평가액**은 원화와 달러 예수금, 주식 평가액을 해당 시점의 환율로 합친 금액이다. 양쪽 금액이 있으면 평가액 변동을 제공한다. 변동액에 자금 이동과 환율 변동도 포함된다. 자산 구성 비중은 선택한 기간 마지막 날의 전체 조회 평가액을 기준으로 한다.
3. **계좌 순손익**은 명세상 기말 순자산에서 기초 순자산과 기간 순입금을 뺀다. 비용을 포함한 순자산에서 비용을 두 번 빼지 않는다. 수익률은 매일 기말 순자산에서 기말 순입금을 차감한 금액을 기초 순자산으로 나누고, 이 배수를 연결한 값에서 1을 뺀다. 일별 명세가 끊기거나 장중 자금 이동을 분리하지 못하면 보류한다. 모의 오너는 **AI 판단 → 일별 명세**에서 증권사 명세를 대조해 입력할 수 있다.
4. **종목의 비용 전 손익**은 기말 평가액과 매도 대금의 합에서 기초 평가액과 매수 대금을 뺀 금액이다. 그 값을 기초 평가액과 매수 대금의 합으로 나누어 수익률을 구한다. 수수료·세금·현금배당을 제외한다. 국내는 수량·누적 체결·거래소와 조회 시각 등을 대조한다. 미국은 보유 기간에 당시 환율을 적용하되 체결 시각·거래 환율이 불분명한 거래 구간은 보류한다. 손익이 보류돼도 **확인 구간 보기**가 있으면 가장 최근에 대사가 끝난 연속 구간을 별도로 열 수 있다.
5. **종목 비교**의 표와 차트에서 같은 기간을 확인한다. 그래프를 가리키거나 초점을 주고 좌우 방향키를 누르면 날짜별 값이 보인다. 지수는 각 평가 시각까지 마감한 현지 시장의 최근 종가를 사용한다. 해당 거래일 종가가 없으면 비워 둔다. **손익 캘린더**의 월별 집계는 전월 말 평가가 필요하며 날짜별 상세에서 정확한 원화 금액을 확인할 수 있다.

### 코드와 검증 경계

- [조회 경로](../src/server.ts)의 `GET /api/performance`는 한 읽기 전용 트랜잭션에서 [일별 최종 잔고·명세·주문·지수](../src/period-performance.ts)를 읽는다. [대사](../src/period-performance-data.ts)는 시장과 종목 코드로 연결하고 미확인 사유를 함께 반환한다. 주문번호와 명세 원문은 전송하지 않는다.
- [기간 계산](../web/performance-model.js)과 [표·그래프](../web/performance.js)를 두 클라이언트에서 공용으로 사용한다. [Windows WebView2](../desktop/src/PerformanceFrame.tsx)는 동일 서버의 전용 화면으로만 세션을 전달한다. [메시지 검증](../desktop/src/performance-bridge.ts)은 화면 이동·기간·상태 알림과 유효한 화면의 제한된 세로 스크롤 신호를 처리한다. [휠 이동 처리](../desktop/src/performance-scroll.ts)와 [프레임](../desktop/src/PerformanceFrame.tsx)이 내부 차트에서 외부 본문으로 이동을 넘긴다. 이 경로에는 주문 및 전략 변경 기능이 없다.
- [DB와 체결 경계 테스트](../test/period-performance.test.ts), [기간 계산 테스트](../test/performance-model.test.ts), [Windows 연결 테스트](../desktop/test/integrated-navigation.test.mjs)를 함께 실행한다. 합성 명세로 비용·입출금을 검증한 결과와 실제 모의계좌에서 확인된 기간을 나눠 기록한다.

## 주문 하나를 확인하는 순서

1. **운용 데스크**에서 계좌 환경과 시장을 고른다. 화면 상단의 자율 주문 허용은 설정값이다. 실제 판단·접수·체결은 현지 거래일과 시장별 단계를 확인한다.
2. **출처와 종목**을 확인한다. 예를 들어 같은 날 같은 종목에 장전 AI와 AX 지시가 모두 있으면 두 행을 따로 본다. 매수 10주가 접수되고 6주가 체결됐다면 접수 10주, 누적 체결 6주다. 2주 뒤 6주가 관측돼도 합계는 6주다.
3. **종목 분석**에서 최근 시세·호가·차트와 함께 판단 당시 정보를 비교한다. 원본이 있으면 판단 근거에서 당시 기록을 연다. 과거 기준 시각을 고정한 상태에서는 후속 결과를 최신으로 열어 비교한다. 차트의 봉 시각과 주문 상태가 갱신된 시각에는 각각 다른 의미가 있다.
4. **주문·체결**에서 선택한 주문의 원본과 일지를 확인한다. 보유 자산은 잔고를 조회한 시점의 전체 수량이다. 예를 들어 최근 잔고가 200주여도 그 안에 이번 6주가 포함됐는지는 잔고 하나로 증명할 수 없다. 거래소가 다르거나 중복된 잔고는 수량을 미확인으로 둔다.
5. **AX에 질문** 또는 **보고서 미리보기**를 연다. 오너가 모의 환경에서 선택한 시장·거래일과 참조 하나를 읽기 전용 양식에 전달한다. 질문을 고쳐 전송하기 전에는 자료 조회 초안만 보인다. GPT와 의미 검색 옵션은 기본으로 꺼져 있다. 미리보기는 보관함에 발행하지 않는다.
6. **운영 관리 → 운영 점검**에서 마감 후 열린 주문, 전송 미확정, 작업 지연, 자료 누락을 확인한다. 장애가 의심될 때는 동일 주문의 경위와 증권사 기록을 먼저 대조한다. 자율 주문 일시 정지와 전체 신규 주문 비상 정지는 영향 범위가 다르며 각각 확인이 필요하다.

## 화면 이동과 Windows 차트

일반 메뉴와 탭에서는 사이드바와 탭으로 이동한다. 종목과 주문을 따라 화면을 옮겼을 때만 선택 정보 옆의 화살표로 돌아간다. 돌아가면 원래 선택과 목록 위치가 복원된다. Windows 차트는 상세를 다시 열 때 일봉부터 시작한다.

[App.tsx](../desktop/src/App.tsx)에서 측정한 창 내부 크기를 [DeskViewport.ts](../desktop/src/DeskViewport.ts)로 공유한다. [viewport.ts](../desktop/src/viewport.ts)는 창 외부 폭과 내부 폭을 비교해 표준 배율을 추정한다. [StockChart.tsx](../desktop/src/StockChart.tsx)는 표시 영역이 정해진 후 같은 서버의 차트 화면을 열고, 해당 주소에서 준비 신호를 받으면 종목과 세션을 전달한다. 응답이 없으면 한 번 다시 열고 15초 후 대체 차트를 표시한다.

## 서버에서 두 화면까지

```mermaid
flowchart TD
  W["서버 워커 · 시장 시간표"] --> P["1차 후보와 장전 판단"]
  P --> E["제출 직전 검사와 주문"]
  E --> K["KIS 모의계좌"]
  K --> R["주문 상태 대사와 잔고 조회"]
  P --> DB[("PostgreSQL")]
  E --> DB
  R --> DB
  DB --> S["스냅샷 · 상태와 최신 수량"]
  DB --> D["오너 전용 판단 원본 · 기준 시점별 결과"]
  S --> M["공통 메뉴 · 선택 · 주문 대조 · 점검 목록"]
  D --> M
  M --> A["웹과 Windows 운용 데스크"]
  A --> B["종목 분석 · 주문 · 자산"]
  A --> C["운영 점검"]
  B --> X["AX 조회와 미발행 보고서 초안"]
  C --> B
```

| 관점 | 구현 파일 | 코드가 하는 일 |
| --- | --- | --- |
| 서버의 운용 주기 | [worker.ts](../src/worker.ts), [strategy.ts](../src/strategy.ts), [execution.ts](../src/execution.ts) | 서버에서 시장 시간을 보고 계획을 세운다. 미국 모의는 장전 GPT 판단 전에 종목별 구매력을 조회한다. 국내는 판단 뒤 확인한다. 두 시장 모두 제출 직전 재검사하며 `tradeSession`과 `reconcile`이 제출과 대사를 나눠 처리한다. 창을 닫아도 서버의 실행 주기는 유지된다. |
| 화면에 전달하는 데이터 | [server.ts](../src/server.ts), [snapshot.ts](../src/snapshot.ts), [automation-status.ts](../src/automation-status.ts), [automation-progress.ts](../src/automation-progress.ts) | `/api/stream`으로 변경을 알린다. 클라이언트는 `/api/snapshot`을 다시 읽고 30초 주기로 추가 확인한다. 주문과 후보는 시장·거래일·거래소·종목·방향·수량·가격을 대조한다. 화면은 주문 번호와 증권사 접수 근거 유무를 받는다. |
| 공통 규칙 | [desk-core.js](../web/desk-core.js), [desk-model.js](../web/desk-model.js) | `groups`와 `ownerIds`가 탐색 순서와 표시 권한을 정한다. `selectFocus`는 허용한 필드만 보존한다. `deskRows`가 장전 판단·후보·주문을 대조한다. `execution`이 접수와 체결 수량의 모순을 검사하고 `orderBalance`가 잔고 시각과 주문 관측 시각을 비교한다. `checkItems`는 후속 확인이 필요한 기록을 정렬한다. |
| 웹 | [app.js](../web/app.js), [desk.js](../web/desk.js), [desk.css](../web/desk.css), [market.js](../web/market.js), [price-chart.js](../web/price-chart.js) | `navigate`가 기존 화면과 신규 그룹을 연결한다. `unified.draw`가 데스크와 분석·일지·점검 영역을 갱신한다. 종목이나 봉을 바꾸면 이전 차트와 늦은 응답을 버린다. 작은 창에서는 목록과 상세를 번갈아 본다. |
| Windows | [App.tsx](../desktop/src/App.tsx), [desk-navigation.ts](../desktop/src/desk-navigation.ts), [UnifiedDesk.tsx](../desktop/src/UnifiedDesk.tsx), [desk-state.ts](../desktop/src/desk-state.ts), [MarketView.tsx](../desktop/src/MarketView.tsx) | 같은 공통 규칙을 React Native 화면에서 사용한다. `selectedLedger`는 선택한 주문과 종목을 재대조한다. 넓은 창은 목록 옆에 상세를 배치하고 좁은 창은 선택 행 아래에서 보여준다. |
| 판단 근거 | [ontology-api.ts](../src/ontology-api.ts), [ontology-plan.ts](../src/ontology-plan.ts), [ontology-lineage.ts](../src/ontology-lineage.ts), [ontology.js](../web/ontology.js) | `/api/semantic/decisions`의 거래일·판단 참조로 `/api/semantic/decision`을 조회한다. 과거 결과는 `outcomeAsOf`로 고정한다. 확인되지 않은 원본, 미선정, 명시적 보류를 구분한다. |
| AX | [graph-target.ts](../src/graph-target.ts), [graph-anchor.ts](../src/graph-anchor.ts), [graph.js](../web/graph.js), [GraphRead.tsx](../desktop/src/GraphRead.tsx) | `inquiry`가 주문, 판단, 후보 중 한 참조만 전달한다. 서버가 조회 주체와 시각에 비춰 다시 확인한다. 일반 대화에서 생성한 주문 카드와 읽기 전용 근거 조회는 처리 경로가 다르다. |
| 연결과 제어 | [connection.ts](../desktop/src/connection.ts), [ApprovalGate.tsx](../desktop/src/ApprovalGate.tsx), [OrderControls.tsx](../desktop/src/OrderControls.tsx), [order-control.ts](../src/order-control.ts) | 구독 인증 뒤 시작한 계좌 조회가 성공해야 승인할 수 있다. 연결 끊김이나 60초간 재확인 실패, 서버 작업 지연은 승인과 재개를 보류한다. 정지 요청은 계속 시도할 수 있다. 응답이 불확실하면 서버 상태를 다시 확인한다. 서버도 권한과 설정 버전을 확인한다. |
| 버전 | [version.mjs](../ops/version.mjs), [releases.json](../web/releases.json), [ReleaseNotices.tsx](../desktop/src/ReleaseNotices.tsx) | 태그가 붙은 공지 한 건으로 버전을 계산하고 패키지·Windows 버전·문서가 일치하는지 CI에서 검사한다. 웹은 서버 버전, Windows는 설치 버전과 서버 버전을 구별한다. |

## 확인 범위와 한계

- 데스크의 주문 범위는 최신 200건, 후보는 최신 100건이다. 필터를 써도 서버에서 더 오래된 내역을 가져오지 않는다. 과거의 특정 거래일은 판단 추적 및 평가 화면에서 확인한다. 연결이 끊기면 원문 철회나 최종 체결도 즉시 알 수 없다.
- KIS 주문 시각·마지막 관측 시각만 있는 경우 체결 시각 표시를 만들지 않는다. 원본이나 개별 체결의 잔고 반영 근거가 없으면 확인이 필요하다고 표시한다. 미확인 자료를 수익률이나 미체결 0주로 바꾸지 않는다.
- 확인 대상은 모의 운용 UI다. 실전 활성화, AI 전략·매매 한도 변경, 추가 모델 승인, 장기 수익성 판정은 포함하지 않는다. 실제 장중 검증과 시장별 20거래일 실측은 별개다.

## 회귀 검증

루트에서 `npm run typecheck`, `npm test`, `npm run release:check`를 실행한다. Windows는 `npm --prefix desktop run typecheck`, `npm --prefix desktop test`, `npm --prefix desktop run build:windows`로 검사한다. DB 의존 테스트에는 [격리된 저장소 검증](../ops/verify-store.mjs)이 필요하다. [웹 세션 시험](../ops/test-browser-session.py)은 지정된 로컬 합성 환경 전용이다.

| 동작 | 통과 기준 |
| --- | --- |
| 국내에서 미국으로 전환하고 이전 응답을 뒤늦게 수신 | 미국 현지 거래일과 선택이 유지된다. |
| 같은 종목의 장전 AI 주문과 AX 지시를 함께 표시 | 각각 고유 주문 번호로 열리고 자율 체결 집계에 지시 주문이 섞이지 않는다. |
| 10주 중 6주 체결 후 잔량 취소 | 누적 체결 6주가 보존된다. 잔고 데이터가 부족하면 대조 필요가 보인다. |
| 목록을 펼친 뒤 종목 분석과 주문 상세에서 돌아오기 | 선택한 종목이 목록에 남고 다른 주문으로 바뀌지 않는다. |
| 연결 해제, 구독 복원, 새 스냅샷 순차 수신 | 새 상태 수신 전에는 승인을 보류한다. 환경이나 권한이 바뀌면 선택과 승인 입력이 사라진다. |
| 보고서 미리보기와 AX에 질문 열기 | 조회 범위와 초안이 보인다. 사용자가 제출하기 전에 모델·임베딩·주문 호출이 없다. |
