# AI 운영(LLMOps)·지식 저장소·외부 AI 연결

[AX와 보고서](ax/README.md) · [화면별 사용 절차](ax/operations/README.md) · [비교·적용 조건](ax/operations/quality.md)

설계 문서: [AX에 LLMOps 적용 (보관본)](design-notes/2026-12-11-llmops.md), 화면 시안: [설계 기록과 시안 보관함](design-archive.md). 이 문서는 그중 구현된 부분과 그 동작을 적는다.

## 1. 저장소 관리 (`src/backup.ts`, `src/object-store.ts`)

- R2를 등록한 환경에서 [작업자](../src/worker.ts)가 [일일 DB 스냅샷](../src/backup.ts)과 [오래된 AI 본문 이관](../src/tracing.ts)을 별도로 처리한다. [객체 저장소 클라이언트](../src/object-store.ts)는 별도 SDK 없이 서명한 요청을 보낸다. 실제 복원 가능 여부는 [격리 복구 절차](recovery.md)로 확인한다.
- 매일 06:30(KST) 이후 한 번, 한 시점(REPEATABLE READ) 기준으로 5,000행씩 NDJSON.gz를 `<모드>/backups/<날짜>/<시도>/<표>/NNNNN.ndjson.gz`에 보낸 뒤 `manifest.json`을 마지막에 올린다. 30일 지난 백업은 manifest부터 지운다. 브라우저·데스크톱 세션, MCP 인증, 주문 승인과 복구 잠금은 복제하지 않는다.
- [오너의 격리 복구 절차](recovery.md)에 따라 별도의 빈 DB에만 복원한다. 원래 DB와 배포 설정은 유지한다. 잠금을 해제해도 운용은 정지 상태다.
- 디스크 경보: 10분마다 데이터 폴더 디스크의 여유를 보고 15% 미만 주의, 5% 미만 위험(`storage.low`, 하루 한 번).
- R2 자격: `ops/Register-Credentials.ps1 -Provider R2` → `credentials.json`의 `r2`. 등록하지 않아도 디스크 경보는 돈다.

## 2. AI 호출 기록 (`src/tracing.ts`, `src/trace-schema.sql`)

- 트레이스 = 한 번의 일. AX 대화 한 차례(`ax.chat`), 장전 판단 한 번(`preopen.plan`), 보고서 한 편(`report`), MCP 도구 호출(`mcp`). 감싸지 않은 호출은 작업 이름으로 트레이스가 생긴다. 호출도 단계도 없는 트레이스는 남기지 않는다.
- `ai_calls`(모델 호출)에 trace_id, 캐시·추론 토큰, 비용(USD), 프롬프트 버전이 붙는다. 총괄 AI의 도구 호출과 지식 검색은 `ai_spans`.
- 본문(`ai_payloads`)은 비밀번호·키·토큰·계좌번호 칸과 암호화된 추론을 가리고 256 KiB까지만 둔다. 90일 지나면 R2 `<모드>/ai-payloads/<YYYY-MM>/<id>.json.gz`로 옮기고, R2가 없으면 180일 뒤 본문만 지운다. 목록·토큰·비용은 남는다.
- 단가는 오너가 넣는다(`ai_prices`, AX 카드 `ai_price_set`, `POST /api/ai/prices`). 단가가 없으면 비용은 "단가 미등록".
- 웹은 AX 패널 → 담당 AI에서도 최근 호출·도구 단계와 저장소 요약을 볼 수 있다. 공통 경로는 운영 관리 → AI 운영 → 트레이스다.
- API: `/api/ai/traces`, `/api/ai/traces/<id>`, `/api/ai/usage`, `/api/ai/prices`, `/api/ai/prompts`, `/api/storage`. AX 도구: `ai_traces_recent`, `ai_usage_daily`, `ai_prompt_versions`, `storage_status`.

## 3. 프롬프트 버전 등록부

- 지시문·출력 형식·제공한 도구 이름의 해시(12자리)가 버전이다(`<작업>@<해시>`). 입력과 도구 순서는 버전에 들어가지 않는다. 처음 쓰일 때 `prompt_versions`에 지시문을 최대 10만 자까지 저장한다. [호출 시 버전 생성](../src/model.ts)과 [기록 범위](../src/tracing.ts)를 함께 본다. 같은 버전의 호출도 입력과 응답은 서로 다를 수 있다.
- 버전마다 호출·실패·평균 토큰·시간·비용을 본다. 오너가 장전 판단 전략 프롬프트를 고치면 그것도 새 버전이다.
- **업무별 모델 비교**는 비교 탭을 연다. 과거 장전 판단 재생과 병행 비교는 원본이 확인된 기록을 사용한다. 실제 비교를 통과한 후보의 적용과 복구는 모의계좌의 AX 조회·포트폴리오 평가서 업무에서 오너가 결정한다.

## 4. 지식 저장소 (`src/knowledge.ts`, `src/kb-schema.sql`)

- 출처: 보고서, 모델 사용 허용 뉴스(`research.model_allowed`), 공시, 매매 일지, 지난 AX 대화. 30분마다 바뀐 글만(내용 해시) 약 800자 조각으로 나눈다.
- 키워드: 한국어 형태소 분석기 대신 글자 두 개 묶음(bigram)을 `tsvector('simple')`로 둔다. 의미: pgvector가 있으면 `text-embedding-3-small`(1536차원, HNSW). 두 순위를 RRF(k=60)로 합친다.
- [지식 검색](../src/knowledge.ts)에 과거 기준 시각(`as_of`)을 지정하면 앱이 자료를 안 시각(`known_at`)과 색인 시각(`indexed_at`)이 모두 기준 이내인 조각을 찾는다. 실제 판단 요청에 들어간 자료는 [GraphRAG 판본 대조](ax/evidence/graphrag.md)에서 별도로 확인한다.
- DB 이미지 `pgvector/pgvector:0.8.7-pg17-bookworm`. 확장이 없는 DB에서는 키워드 검색만 한다(앱은 그대로 동작).
- AX 도구 `knowledge_search`(질문, as_of, 종류, 종목), `knowledge_status`. 임베딩 호출은 담당 AI "지식 저장소"(모델 고정)로 기록된다.
- 새 문서를 읽는 위치와 최근 이틀을 재확인하는 위치를 따로 저장한다. 재확인은 시작 시점의 마지막 행까지만 읽는다. 재확인 범위를 벗어난 과거 정정은 별도 재색인이 필요하다.
- 검색 결과와 임베딩 입력을 만들 때 원문이 남아 있고 사용 가능한지 다시 검사한다. 철회·삭제된 원문의 색인은 다음 색인 작업에서 정리한다. 질의 임베딩에 실패해도 키워드가 일치하면 그 결과만 표시한다. 일치한 자료도 없으면 검색 실패로 처리한다.

## 5. 앱 전용 MCP 서버 (`src/mcp.ts`)

자세한 역할, 구조, 흐름도는 [앱 전용 MCP 서버](mcp.md)에 있다.

- `POST /mcp`, JSON-RPC 한 건 = 요청 한 번, JSON 응답, 세션 없음. `initialize`(버전 협상, 안내문은 개체 지도로 생성), `ping`, `tools/list`, `tools/call`, `resources/list`·`resources/templates/list`·`resources/read`(앱 데이터 지도, `kis://entity/{ref}`), `prompts/list`·`prompts/get`(플레이북 6개). 알림은 202. 자료·프롬프트는 [앱 데이터 이해 계층](semantic-layer.md)에서 나온다.
- 등록부가 외부 조회에 허용한 도구만 내보낸다. 오너 대화 전용 도구와 주문·설정 변경 카드는 제외한다. 지식 검색에서 실제 임베딩 비용이 발생할 수 있다.
- **운영 관리 → AI 운영 → 외부 AI 연결**에서 오너가 토큰을 만든다. 웹의 AX 패널 → 담당 AI에서도 관리할 수 있다. 토큰은 한 번만 보이며 서버에 해시만 저장한다. 활성 연결은 최대 10개이고 연결별 분당 120회까지 요청할 수 있다. 조회 기록은 트레이스의 `mcp`로 남는다.
- tailnet 안에서만 닿는다. claude.ai 웹 커넥터나 OpenAI 호스티드 MCP처럼 공개 주소가 필요한 곳은 아직 범위 밖이다.

## 6. AI 운영 화면 (`web/aiops.js`, `desktop/src/AiOps.tsx`)

오너 전용 메뉴는 **운영 관리 → AI 운영**이다. 웹의 답변 품질과 검색 비교를 Windows에서는 품질 탭에서 함께 본다. 예산은 웹의 비용·생산성, Windows의 예산·사용량에서 관리한다.

- 개요: 오늘 호출·실패·최근 1시간 작업·오늘 비용, 담당 AI 표(모델·오늘 호출·실패·토큰·마지막 호출·상태), 최근 7일 비용(단가 없으면 호출 수), AI·저장소 알림(`app_events` storage·mcp·ai), 최근 실패.
- 트레이스: 작업 목록(실패만 거르기)과 한 건의 모델 호출·도구 단계를 시간 순으로, 입력·출력 본문 펼치기.
- 버전: 작업별 프롬프트 버전, 호출·실패·평균 토큰·시간·비용, 직전 버전과의 지시문 줄 차이·출력 형식·도구 변경.
- 지식 저장소: 종류별 문서·조각·임베딩 수, 의미 검색 여부, 마지막 색인, 검색 시험(`POST /api/knowledge`, 기준 시각·종류 거르기, AX의 knowledge_search와 같은 결과).
- 외부 AI 연결: 연결 목록·만들기(토큰 한 번 표시, `claude mcp add` 명령)·차단, 경계 설명.
- 데이터 지도: 개체 13종 카드와 연결(누르면 그 개체로 이동), 합성 조회와 플레이북 목록, ref로 기록 열기(경위·그때 자료로 보기).
- 저장소·백업: 디스크 여유, DB 크기, R2 등록·마지막 백업, 최근 저장소 작업.

오프라인 회귀 시험은 [의미 계층 평가](semantic-layer.md#평가)에서 확인한다. [저장된 비교 결과](../eval/graph-results.json)는 선별한 합성 질문의 과거 측정이다. 적용 여부를 결정할 때는 [현재 모델과 단가 조건](ax/operations/quality.md)을 다시 확인한다.

설계 원문과 시안: [설계 문서](design-notes/2026-12-11-llmops.md) · [시안과 실제 화면](design-archive.md#2026-12-11-ai-운영llmops-6화면)
