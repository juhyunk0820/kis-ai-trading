# AI 운영(LLMOps)·지식 저장소·외부 AI 연결

설계 문서: [AX에 LLMOps 적용 (보관본)](design-notes/2026-12-11-llmops.md), 화면 시안: [설계 기록과 시안 보관함](design-archive.md). 이 문서는 그중 구현된 부분과 그 동작을 적는다.

## 1. 저장소 관리 (`src/backup.ts`, `src/object-store.ts`)

- 집 PC 디스크를 아끼려고 오래된 것은 Cloudflare R2(S3 호환, 무료 송신)로 보낸다. SDK 없이 SigV4 서명 fetch로 넣기·읽기·지우기·목록만 쓴다.
- 밤 백업: 매일 06:30(KST) 이후 한 번, 한 시점(REPEATABLE READ) 기준으로 모든 표를 5,000행씩 NDJSON.gz로 `<모드>/backups/<날짜>/<표>/NNNNN.ndjson.gz`에 올리고 마지막에 `manifest.json`을 올린다. 30일 지난 백업은 지운다(manifest 먼저).
- 복원: `ops/restore-backup.mjs`(앱 정지 후 한 번 실행). 한 트랜잭션, 트리거·외래키 끈 채로 이름이 같은 열만 넣고, 시퀀스는 최댓값 다음으로 맞춘다. `storage_runs`(이 서버의 백업 기록)는 되돌리지 않는다.
- 디스크 경보: 10분마다 데이터 폴더 디스크의 여유를 보고 15% 미만 주의, 5% 미만 위험(`storage.low`, 하루 한 번).
- R2 자격: `ops/Register-Credentials.ps1 -Provider R2` → `credentials.json`의 `r2`. 등록하지 않아도 디스크 경보는 돈다.

## 2. AI 호출 기록 (`src/tracing.ts`, `src/trace-schema.sql`)

- 트레이스 = 한 번의 일. AX 대화 한 차례(`ax.chat`), 장전 판단 한 번(`preopen.plan`), 보고서 한 편(`report`), MCP 도구 호출(`mcp`). 감싸지 않은 호출은 작업 이름으로 트레이스가 생긴다. 호출도 단계도 없는 트레이스는 남기지 않는다.
- `ai_calls`(모델 호출)에 trace_id, 캐시·추론 토큰, 비용(USD), 프롬프트 버전이 붙는다. 총괄 AI의 도구 호출과 지식 검색은 `ai_spans`.
- 본문(`ai_payloads`)은 비밀번호·키·토큰·계좌번호 칸과 암호화된 추론을 가리고 256KB까지만 둔다. 90일 지나면 R2 `<모드>/ai-payloads/<YYYY-MM>/<id>.json.gz`로 옮기고, R2가 없으면 180일 뒤 본문만 지운다. 목록·토큰·비용은 남는다.
- 단가는 오너가 넣는다(`ai_prices`, AX 카드 `ai_price_set`, `POST /api/ai/prices`). 단가가 없으면 비용은 "단가 미등록".
- 화면: AX 패널 → 담당 AI 탭 아래 "최근 AI 기록"(펼치면 호출·도구 단계), 저장소 한 줄.
- API: `/api/ai/traces`, `/api/ai/traces/<id>`, `/api/ai/usage`, `/api/ai/prices`, `/api/ai/prompts`, `/api/storage`. AX 도구: `ai_traces_recent`, `ai_usage_daily`, `ai_prompt_versions`, `storage_status`.

## 3. 프롬프트 버전 등록부

- 지시문·출력 형식·제공한 도구 이름의 해시(12자리)가 버전이다(`<작업>@<해시>`). 입력과 도구 순서는 버전에 들어가지 않는다. 처음 쓰일 때 `prompt_versions`에 지시문 전문과 함께 저장된다.
- 버전마다 호출·실패·평균 토큰·시간·비용을 본다. 오너가 장전 판단 전략 프롬프트를 고치면 그것도 새 버전이다.
- 아직 없는 것: 평가 세트·그림자 실행·승격 카드(설계 4~5단계). 장전 판단 버전과 그 선택의 사후 성과를 잇는 것도 평가 단계에서 한다.

## 4. 지식 저장소 (`src/knowledge.ts`, `src/kb-schema.sql`)

- 출처: 보고서, 모델 사용 허용 뉴스(`research.model_allowed`), 공시, 매매 일지, 지난 AX 대화. 30분마다 바뀐 글만(내용 해시) 약 800자 조각으로 나눈다.
- 키워드: 한국어 형태소 분석기 대신 글자 두 개 묶음(bigram)을 `tsvector('simple')`로 둔다. 의미: pgvector가 있으면 `text-embedding-3-small`(1536차원, HNSW). 두 순위를 RRF(k=60)로 합친다.
- `known_at`(앱이 그 글을 안 시각) ≤ `as_of`인 조각만 찾을 수 있어, 과거 시점 판단에 미래 글이 섞이지 않는다.
- DB 이미지 `pgvector/pgvector:0.8.7-pg17-bookworm`. 확장이 없는 DB에서는 키워드 검색만 한다(앱은 그대로 동작).
- AX 도구 `knowledge_search`(질문, as_of, 종류, 종목), `knowledge_status`. 임베딩 호출은 담당 AI "지식 저장소"(모델 고정)로 기록된다.
- 새 문서를 읽는 위치와 최근 이틀을 재확인하는 위치를 따로 저장한다. 재확인은 시작 시점의 마지막 행까지만 읽는다. 재확인 범위를 벗어난 과거 정정은 별도 재색인이 필요하다.
- 검색 결과와 임베딩 입력을 만들 때 원문이 남아 있고 사용 가능한지 다시 검사한다. 철회·삭제된 원문의 색인은 다음 색인 작업에서 정리한다. 질의 임베딩에 실패해도 키워드가 일치하면 그 결과만 표시한다. 일치한 자료도 없으면 검색 실패로 처리한다.

## 5. 앱 전용 MCP 서버 (`src/mcp.ts`)

자세한 역할, 구조, 흐름도는 [앱 전용 MCP 서버](mcp.md)에 있다.

- `POST /mcp`, JSON-RPC 한 건 = 요청 한 번, JSON 응답, 세션 없음. `initialize`(버전 협상, 안내문은 개체 지도로 생성), `ping`, `tools/list`, `tools/call`, `resources/list`·`resources/templates/list`·`resources/read`(앱 데이터 지도, `kis://entity/{ref}`), `prompts/list`·`prompts/get`(플레이북 6개). 알림은 202. 자료·프롬프트는 [앱 데이터 이해 계층](semantic-layer.md)에서 나온다.
- 도구 = AX 등록부의 조회 도구 전부(읽기 전용 표시). 카드(주문·설정 변경)는 내보내지 않는다.
- 연결 토큰은 오너가 담당 AI 탭의 "외부 AI 연결"에서 만든다(한 번만 보임, sha256만 저장, 최대 10개, 분당 120회, 즉시 끊기). 호출은 트레이스 `mcp`로 남는다.
- tailnet 안에서만 닿는다. claude.ai 웹 커넥터나 OpenAI 호스티드 MCP처럼 공개 주소가 필요한 곳은 아직 범위 밖이다.

## 6. AI 운영 화면 (`web/aiops.js`, `desktop/src/AiOps.tsx`)

설정 › AI 운영 (오너 전용). 웹과 Windows 앱이 같은 탭을 보여 준다.

- 개요: 오늘 호출·실패·최근 1시간 작업·오늘 비용, 담당 AI 표(모델·오늘 호출·실패·토큰·마지막 호출·상태), 최근 7일 비용(단가 없으면 호출 수), AI·저장소 알림(`app_events` storage·mcp·ai), 최근 실패.
- 트레이스: 작업 목록(실패만 거르기)과 한 건의 모델 호출·도구 단계를 시간 순으로, 입력·출력 본문 펼치기.
- 버전: 작업별 프롬프트 버전, 호출·실패·평균 토큰·시간·비용, 직전 버전과의 지시문 줄 차이·출력 형식·도구 변경.
- 지식 저장소: 종류별 문서·조각·임베딩 수, 의미 검색 여부, 마지막 색인, 검색 시험(`POST /api/knowledge`, 기준 시각·종류 거르기, AX의 knowledge_search와 같은 결과).
- 외부 AI 연결: 연결 목록·만들기(토큰 한 번 표시, `claude mcp add` 명령)·차단, 경계 설명.
- 데이터 지도: 개체 13종 카드와 연결(누르면 그 개체로 이동), 합성 조회와 플레이북 목록, ref로 기록 열기(경위·그때 자료로 보기).
- 저장소·백업: 디스크 여유, DB 크기, R2 등록·마지막 백업, 최근 저장소 작업.

시안에 있던 그림자 운영과 승격 카드는 아직 없다(다음 단계). 오프라인 평가는 교차 질문 30개와 측정 스크립트(`ops/eval-semantic.mjs`, [앱 데이터 이해 계층](semantic-layer.md#평가))가 먼저 들어갔고, 실제 모델 실행 결과는 아직 없다.

설계 원문과 시안: [설계 문서](design-notes/2026-12-11-llmops.md) · [시안과 실제 화면](design-archive.md#2026-12-11-ai-운영llmops-6화면)
