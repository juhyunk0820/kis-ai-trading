-- AI 호출 기록(LLMOps 1단계). 트레이스 = 한 번의 일(AX 대화 한 차례, 장전 판단 한 번, 보고서 한 편).
-- 그 안의 모델 호출은 ai_calls(trace_id), 도구·검색 단계는 ai_spans. 요청·응답 본문은 ai_payloads에 가린 채로 두고
-- 90일이 지나면 외부 저장소(R2)로 옮긴다(없으면 180일 뒤 본문만 지운다). 단가는 오너가 ai_prices에 넣는다.
CREATE TABLE IF NOT EXISTS ai_traces (
  id text PRIMARY KEY CHECK(id ~ '^tr_[0-9a-f]{32}$'),
  name text NOT NULL,
  subject text,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  ok boolean,
  error text,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ai_traces_started ON ai_traces(started_at DESC);
ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS cached_tokens integer;
ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS reasoning_tokens integer;
ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS cost_usd numeric(12,6);
ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS prompt_version text;
CREATE INDEX IF NOT EXISTS ai_calls_trace ON ai_calls(trace_id) WHERE trace_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS ai_spans (
  id bigserial PRIMARY KEY,
  trace_id text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK(kind IN ('tool','retrieval','mcp')),
  name text NOT NULL,
  ms integer NOT NULL,
  ok boolean NOT NULL,
  input jsonb,
  output_bytes integer,
  error text
);
CREATE INDEX IF NOT EXISTS ai_spans_trace ON ai_spans(trace_id);
CREATE TABLE IF NOT EXISTS ai_payloads (
  call_id bigint PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  request jsonb,
  response jsonb,
  bytes integer NOT NULL DEFAULT 0,
  archived_key text,
  purged_at timestamptz
);
CREATE INDEX IF NOT EXISTS ai_payloads_at ON ai_payloads(at) WHERE request IS NOT NULL;
CREATE TABLE IF NOT EXISTS ai_prices (
  model text PRIMARY KEY CHECK(model ~ '^[A-Za-z0-9._:-]{1,64}$'),
  input_per_m numeric(10,4) NOT NULL CHECK(input_per_m >= 0),
  cached_per_m numeric(10,4) NOT NULL CHECK(cached_per_m >= 0),
  output_per_m numeric(10,4) NOT NULL CHECK(output_per_m >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- 프롬프트 버전 등록부(LLMOps 2단계). 작업(task)마다 지시문·출력 형식·도구 목록이 바뀌면 새 버전이 생긴다.
-- ai_calls.prompt_version이 이 id를 가리켜, 버전마다 실패율·토큰·시간·비용을 비교한다.
CREATE TABLE IF NOT EXISTS prompt_versions (
  id text PRIMARY KEY CHECK(id ~ '^[a-z_]+@[0-9a-f]{12}$'),
  task text NOT NULL,
  hash text NOT NULL,
  instructions text NOT NULL,
  schema jsonb,
  tools text[] NOT NULL DEFAULT '{}',
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  note text
);
CREATE INDEX IF NOT EXISTS prompt_versions_task ON prompt_versions(task, first_seen DESC);
CREATE INDEX IF NOT EXISTS ai_calls_prompt ON ai_calls(prompt_version) WHERE prompt_version IS NOT NULL;
