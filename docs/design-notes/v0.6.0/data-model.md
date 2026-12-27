# 금융 온톨로지의 개체와 관계

[설계 개요](README.md) · [기능 연결](integration.md) · [검증 계획](verification.md)

**읽는 법** · 표의 영어 이름은 물리적 DB 적용 전 논리명이다. 기존 원장이 소유한 금액·수량·거래 상태는 원장에 남긴다. 아래 관계도는 필요한 연결을 나타낸다. 실제 외래 키, 복합 키, 엄격한 조회로 확인하는 관계는 표에서 구분한다.

## 1. 무엇을 같은 개체로 보는가

1. 현재의 [공통 참조 13종](../../../src/semantic/refs.ts)을 유지한다. `stock:KR:005930`은 현재 코드 조회다. 과거 판단에는 당시의 `listing_id`와 당시 코드·거래소를 함께 고정한다. 미래의 코드 변경이 과거를 바꾸지 않는다.
2. 환경과 계좌 DB의 분리를 유지한다. 아래 키는 **한 DB 안에서만** 유일하다. 외부 캐시·배치·내보내기에는 서버가 결정한 `scope_id`를 키 앞에 붙인다. 배포 환경·fixture/paper/live·계좌 연결 세대를 구분하는 무작위 내부 식별자다. 계좌 번호나 사용자 입력값을 키로 쓰지 않는다. 계좌 교체 시 새 범위를 만들고 자동 병합하지 않는다.
3. 조회 시 DB 연결과 세션의 범위를 먼저 대조한다. `issuer`, `listing`, `edition`, `plan`, `decision`, `power`, `check`, `observation`은 신규 조회용 참조 제안이다. 종류는 영문 소문자, 값은 80자 이내의 내부 ID로 제한한다. 예를 들어 `decision:plan-US-2026-12-28:S1`은 정규화된 내부 참조다. v0.5.0 파서는 신규 종류를 아직 받지 않는다. 평가 ID `US/2026-12-28/S1`은 별도의 대응 필드다.
4. 시각은 `timestamptz`로 기록하고 거래일은 시장별 현지 `date`로 유지한다. 금액·가격·환율은 십진수와 통화·단위·기준 시각을 묶고 수량은 주 단위를 붙인다. `null`은 미확인, `0`은 확인한 0이다. 추정치는 확인값과 열을 나눈다.

## 2. 발행사와 종목, 자료 판

~~~mermaid
erDiagram
    ISSUER ||--o{ ISSUER_KEY : identified_by
    ISSUER ||--o{ ISSUANCE : issues
    LISTING ||--o{ ISSUANCE : issued_by
    LISTING ||--o{ LISTING_CODE : traded_as
    LISTING ||--o{ LISTING_ALIAS : named
    LISTING ||--o{ MEMBERSHIP : classified
    SECTOR ||--o{ MEMBERSHIP : includes
    DOCUMENT ||--|{ EDITION : versioned
    EDITION ||--o{ MENTION : mentions
    LISTING ||--o{ MENTION : appears_in
    EDITION ||--o{ DERIVATION : derived
    EDITION ||--o{ DERIVATION : original
~~~

| 논리 개체 | 식별자와 관계 | 출처 및 규칙 |
|---|---|---|
| `issuer` · `issuer_key` | 발행사 UUID. 발행사 1개에 `(provider, external_id)` 여러 개 | 국내 [dart_corps](../../../src/financial-schema.sql)의 corp_code, 미국 [SEC 조회](../../../src/financials.ts)의 CIK가 실제 확인된 경우만 기록. 미확인 기업은 이름이 같아도 합치지 않는다. |
| `listing` · `issuance` | 종목 UUID, `(listing_id, issuer_id, valid_from, known_from)` | 보통주와 우선주는 별개. 한 시점에 확인된 발행사 0~1개. 발행사 정보가 없어도 종목은 조회할 수 있다. |
| `listing_code` · `listing_alias` | `listing_id, market, exchange, symbol` 또는 `locale, normalized_text, original_text`와 기간·출처 | [instruments](../../../src/schema.sql)의 `(market,symbol)`은 현재값이다. 이전 코드 재사용 시 동일 기간 내 중복 확정 금지. 점과 하이픈 치환은 해당 공급자 조회에만 적용. 중의적 별칭은 복수 후보로 반환한다. |
| `sector` · `membership` | `(scheme, division, code)` 및 종목·분류·효력 기간 | [instrument_meta와 sector_codes](../../../src/instrument-schema.sql)를 시작점으로 사용. 다른 나라의 분류표를 임의 통합하지 않는다. 업종 미확인은 별도 집계한다. |
| 지수와 일봉 판 · 기존 | `price_revisions(market,kind,symbol,day,revision)` | [종가 이력](../../../src/history-schema.sql)의 `kind=stock/index`를 유지한다. 미국 DOW 주식과 DOW 지수가 섞이지 않아야 한다. `daily_prices`의 최신값만으로 과거 판을 만들지 않는다. |
| `document` · `edition` | `document_id`는 출처·원자료 식별자별 하나. `edition_id`는 특정 판의 UUID. `UNIQUE(document_id, revision)` | 저장 항목은 원천 ID, 직전 판, 공개·수정·수신·확인 시각, 지문, 이용 조건, 위치다. 재수집은 원천 판 키와 지문으로 중복을 거른다. 내용이 이전 값으로 되돌아온 정정판은 판 순서를 유지한다. |
| `mention` | `(edition_id,listing_id,relation,locator,known_from)` | 직접 공시·원문 명시·추정 연관을 구분한다. 위치는 해당 판의 문단·문자 범위 또는 필드 경로. 매칭 방식·규칙 버전·확인 상태를 남긴다. 발행사만 언급되면 종목을 전부 연결하지 않고 별도 `edition_issuer`로 연결한다. |
| `derivation` | `(derived_edition,source_edition,locator)` | 기사 → 보고서 → 대화처럼 출처가 이어진다. 직접 출처가 확인된 경우만 기록한다. 자기 참조·순환을 차단하고 여러 경로의 같은 원문을 한 번 집계한다. |
| `private_excerpt` | `(edition_id, locator, purpose)`, 보존 근거·만료·삭제 시각 | 허용된 발췌문만 오너 전용 저장. 전문 복제 금지. 비허용 자료는 허용된 출처·지문만 남기고 내용과 임베딩을 반환하지 않는다. |

**시간에 따라 바뀌는 관계**에는 업무상 유효 기간 `[valid_from, valid_to)`과 앱이 그 연결을 알던 기간 `[known_from, known_to)`을 함께 둔다. 끝이 없으면 열린 구간이다. 거래일에 유효하고 기준시각에 알고 있던 관계만 사용한다. 나중에 정정할 때는 이전 지식 구간을 닫고 새 행으로 남긴다. 12월 30일 처음 확인한 업종이 12월 1일부터 유효하더라도 12월 28일 당시 근거로 쓰지 않는다. 출처나 최초 확인 시점이 없으면 현재 참고용으로만 표시한다.

### 어떤 자료를 어느 판에 연결할까

| 원천 | 원자료의 경계 | 과거 조회 규칙 |
|---|---|---|
| `research` | SBH는 동일 `source_url`을 판 묶음으로 삼되 없으면 ID 단독. 다른 공급자는 확인된 원자료 ID 사용 | `as_of`, `received_at`, 존재하는 `source_updated_at` 모두 컷오프 이내에서 해당 판을 선택한다. 현재 권한을 다시 검사하고 철회된 경우 다른 판으로 우회하지 않는다. |
| `disclosures` | 접수 번호별로 수집한 판. 새 접수 번호의 정정은 명시적인 정정 관계가 있을 때만 잇는다. | 기존 캐시는 제목·위험 등급이 덮일 수 있다. 이전 판을 보존하지 못했다면 접수번호·접수일·초기 수신 시각까지만 인정한다. |
| `financial_snapshots` | 보고 주체, 회계 기간, 보고서 식별자·공시 판, 연결·별도 구분, 항목·단위 | 결산일이 공개일을 대체할 수 없다. 현재 캐시만 남은 경우 소급하지 않는다. 확인된 수치·통화·항목만 해당 판과 연결한다. |
| `reports`, `chat_messages` | 보고서 ID 또는 접근 가능한 대화 ID와 완료 판 | 분석 기준 시각과 작성 완료 시각을 분리한다. 완료 시각을 모르면 엄격 재현에서 제외한다. `ax_searchable_chat`의 기존 제외 범위를 유지한다. |
| `journal` | 일지 ID 및 이벤트 키 | 사건 시각과 앱이 관측한 시각을 나눈다. 사후 복원한 일지를 당시 입력으로 소급하지 않는다. |
| `kb_docs`, `kb_chunks` | [재생성 가능한 검색 색인](../../../src/kb-schema.sql) | 청크 ID를 인용의 영구 키로 쓰지 않는다. `doc_id`에 판과 지문이 일치할 때만 검색 결과를 연결한다. |

## 3. 어디서 판단이 갈리고 어디서 다시 합쳐지는가

~~~mermaid
erDiagram
    PLAN ||--o| CAPTURE : preserved
    CAPTURE ||--o{ DECISION : records
    LISTING o|--o{ DECISION : concerns
    PLAN ||--o{ REQUEST_ITEM : transmitted
    DECISION ||--o{ EVIDENCE : relates
    ARTIFACT ||--o{ EVIDENCE : supports
    ARTIFACT ||--o{ REQUEST_ITEM : contains
    DECISION o|--o| CANDIDATE : creates
    CANDIDATE ||--o{ PREFLIGHT : checks
    CANDIDATE ||--o| PROPOSAL : asks_owner
    CANDIDATE o|--o| APP_ORDER : links
    APP_ORDER ||--o{ APP_OBSERVATION : observed
    APP_ORDER ||--o{ JOURNAL : logged
    DECISION ||--o{ OUTCOME : evaluated
~~~

### 회차와 종목별 판단

| 기록 | 저장 또는 조회 키 | 보존할 의미와 제약 |
|---|---|---|
| 장전 시도 · 추가 | `attempt_id`, 시장·거래일, 시작·종료, 대기 또는 실패 단계, 규칙 판, 확정 시 `marker` | [strategy.ts](../../../src/strategy.ts)의 `planning-{market}`은 진행 표시용 최신값이다. 확정 전 재시도는 별도 이력이다. 반복 대기는 원인·입력 지문이 같은 구간으로 묶고 최초·최근 시각과 횟수를 남긴다. |
| 1차 선별 · 추가 | `(attempt_id, market, symbol)`, 판정 단계, 주된 제외 코드, 순위, 점수 산출 판 | 완료된 선별 묶음별 대상 수, 조건별 탈락, 순위 밖, 심사 진입 수를 대조한다. 후보 이전 기록을 일괄 저장하고 같은 선별 결과는 재사용한다. 불완전한 묶음에서 행이 없으면 ‘기록 부족’이다. |
| 계획과 원본 · 기존 | `worker_state.key = plan-{market}-{day}` ↔ [evaluation_runs.marker](../../../src/evaluation-schema.sql) | 한 시장·거래일에 확정 표식 1개, 보존 원본 0~1개. 표식과 원본을 양방향 대조한다. 모사 실험은 확정 표식과 분리한다. |
| 판단 · 조회 | `(marker, inputs[].ref)`. 시장 보류는 별도 `market-buy` 또는 `market-sell` | 한 회차에서 입력 참조와 종목은 각각 유일하다. `S1`만으로 연결하지 않는다. `buy/sell/hold/unselected/invalid`와 시장별 보류를 나눈다. 시장 보류는 종목 수로 늘리지 않는다. |
| 전략·호출 판 · 기존 | 장전 `strategy_sessions(market,trading_date) → strategy_revisions(market,version)`, 규칙 전략 `strategy_versions(strategy_id,version)` | 두 버전 번호는 독립이다. 원본의 전략 지문, 모델·프롬프트 판과 요청·응답 시각을 확인한다. `callId`나 `traceId` 누락 시 시각이 비슷한 다른 호출에 연결하지 않는다. |
| 주문 후보 · 기존 | `inputs[].candidateId → candidates.id` 선택적 연결 | 원수량, 제한 후 수량, 실제 주문량을 구분한다. 시장·거래일·종목·거래소·방향과 출처를 대조한다. 후보가 존재해도 중지·승인 대기일 수 있다. |
| 평가 · 기존 | [평가 ID](../../../src/evaluation.ts)와 평가 기준시각·공식 판·보유 기간·평가본 | v0.4.0의 1·5·20거래일 결과를 읽는다. 변경된 종가 판과 관측 시점을 연결한다. 보류·미체결의 가격 변화와 계좌 실현 손익을 구분한다. |

**선별 기록량을 제한하는 방법** · 같은 시장·거래일·설정 및 실제 입력 지문이 같을 때만 완료 묶음을 재사용한다. 실시간 틱은 복사하지 않는다. 전체 입력을 확인할 수 없는 과거 거래일은 집계 수치만 표시한다. 탈락 이유를 확인하려고 최신 기준으로 과거 선별을 다시 실행하지 않는다.

### 근거는 단일 상태로 저장하지 않는다

동일한 기사 한 건이 한 요청에 한 번 들어가고 두 종목과 관련될 수 있다. 그중 한 종목에서만 명시적으로 인용됐을 수도 있다. 전송은 요청 단위, 관련성과 인용은 판단 단위다.

| 추가할 관계 | 키 및 필수 속성 | 무결성 규칙 |
|---|---|---|
| `artifact` | `artifact_id` + 자료 형식. `edition_id`, 기존 일봉 판의 전체 키, `power_id`, 원본 내 값의 경로 중 정확히 하나 | 형식별 FK 또는 전용 하위 표를 둔다. 임의 문자열 하나로 다른 표의 ID를 대신하지 않는다. 지문과 값의 단위·관측 시각을 고정한다. |
| `request_item` | `(call_id, field_path)` → `artifact_id`, 요청 지문, `requested_at`, 허용된 전달값 위치 | [원본 대조](../../../src/quality-replay.ts)로 요청·호출 판 일치가 확인되고 실제 필드가 있는 경우만 전송으로 기록한다. 공통 기사와 종목별 입력을 구분한다. 호출 누락·잘림·지문 불일치는 미확인이다. |
| `decision_evidence` | `(marker, input_ref, artifact_id, relation)`, 관계의 근거·기록 시각·허용 상태·제외 사유 | `eligible` 또는 `excluded`는 관련성 기록이다. `inputs[].evidence`만으로 실제 전달로 승격하지 않는다. 시장 공통 문서는 종목별 직접 근거와 분리한다. |
| `citation_check` | `(marker, input_ref, claim_no, citation_no, check_version)`, 원응답 참조, 일치한 `request_item`, 검증 결과 | `unsupported / absent / unverified / verified / rejected` 구분. 수집 미지원과 명시 인용 0건은 다르다. 전달되지 않은 판·범위 밖 종목·수치 불일치는 거부하고 사유를 보존한다. |
| `coverage_gap` | `(범위, 대상 참조, 검사 종류, 검사 판)`, 최초·최근 감지, 원인, 해결 근거 | 원본 없음, 연결 중복, 권한 제한, 삭제, 검증 실패를 나눈다. 정상 매매 기록과 결합하되 성과·주문 상태를 덮지 않는다. |

`decision`은 원본 JSON을 풀어 만든 조회다. 외래 키가 필요한 신규 관계에는 `(marker, input_ref)`를 유일 키로 가진 최소 색인 `decision_key`를 두고 원본을 대조한 후 생성한다. 원본 지문이 다르거나 중복이 있으면 색인 생성을 보류한다. 원본이 끊기면 이미 만든 색인만으로 재현 성공을 선언하지 않는다.

### 돈과 주문

- **구매력 관측** `power_id`는 장전 또는 제출 직전, 종목·가격·통화·원화/달러 현금·기준 환율과 시각, 해외 전용·환전 후·최종 가능 수량, 관측 시각과 유효성, `basket_id`를 묶는다. 공급자가 돌려준 값만 채운다. 국내 현금 추정, 미국 모의 장전 KIS 수량, 최신 주문 가능 수량은 별개다. 매도는 매도 가능 보유 수량을 확인한다.
- **공유 예산** `basket_id`에는 동일한 장전 조회 묶음의 한도와 배정 결과를 한 번 저장한다. [us-power.ts](../../../src/us-power.ts)의 계산을 그대로 설명한다. 종목마다 최대 가능 수량을 합치거나 원화를 두 번 더하지 않는다. 달러 0과 구매력 미확인은 각각 다른 상태다.
- **주문 전 검사** `check_id`, `candidate_id`, 시도 번호, 시작·종료, 단계, 관측값 참조, 정책 판, 결과·사유와 실제 전송 증거를 남긴다. 한 후보에 검사 0~N개, 각 검사에 단계별 사건 1~N개로 `(check_id, seq)`를 중복 방지 키로 둔다. 검사를 시작하지 않은 승인 대기와 통신 실패를 나눈다. 앱의 기존 [실행 게이트](../../../src/execution.ts)가 계속 권한을 가진다.
- **주문** [orders](../../../src/schema.sql)의 `candidate_id`는 유일하고 비어 있을 수 있다. `not_sent` 후 같은 주문 행을 재사용할 수 있다. 주문 ID만으로 시도 횟수를 세지 않는다. `order_proposals`는 오너 확인용이고 AI 원제안과 다르다. `live_approvals`는 기존 권한 증거로만 읽는다.
- **상태 관측** [report_order_states](../../../src/daily-report-schema.sql)의 `sequence`를 재사용한다. `(origin,order_id)`별 `observed_at ≤ 결과 조회 시각`에서 `observed_at DESC, sequence DESC` 첫 행만 읽는다. 정정을 고려해 최대 체결량도 쓰지 않는다. 개별 체결 ID나 체결 시각은 추측하지 않는다.
- **출처** `origin=app`과 `origin=broker`는 관측 이력의 구분이다. [외부 주문](../../../src/external-schema.sql)은 별도 ID로 두고 명확한 대사 키가 확인될 때만 연결한다. 내부 주문과 종목·시각·수량이 유사하다는 이유로 귀속하지 않는다.

## 4. 조회 성능과 운영 비용

- `listing_code(market,symbol)`와 유효 구간, `mention(listing_id,known_from,edition_id)` 및 반대 방향, `edition(document_id,known_at DESC)`, `decision_key(marker,input_ref)` 및 후보 ID, `preflight(candidate_id,started_at DESC)` 순으로 조회한다. 기존 누적 관측 인덱스는 재사용한다.
- `knowledge_search`는 문서 판을 먼저 고르고 종목 연결이 있는지 `EXISTS`로 확인한 뒤 순위와 개수 제한을 적용한다. 시장 공통 WORLD 기사도 직접 연결된 종목이 있으면 볼 수 있다. 공통이라는 이유만으로 모든 종목에 붙이지 않는다.
- 쿼리별로 미리 정한 경로만 허용하고 상세 본문은 펼칠 때 조회한다. 장외에 판 연결 지연, 인덱스 크기, 조회 p95와 중복 건수를 측정한다. 임계치는 기초 측정 후 정한다.
