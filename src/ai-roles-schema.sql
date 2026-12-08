-- 담당 AI 등록부: 역할마다 오너가 고른 모델(비우면 등록된 키의 기본 모델)과 호출 기록.
CREATE TABLE IF NOT EXISTS ai_roles (
  role text PRIMARY KEY CHECK(role ~ '^[a-z_]+$'),
  model text CHECK(model ~ '^[A-Za-z0-9._:-]{1,64}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ai_calls (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  role text NOT NULL,
  task text NOT NULL,
  model text NOT NULL,
  ms integer NOT NULL,
  ok boolean NOT NULL,
  error text,
  input_tokens integer,
  output_tokens integer
);
CREATE INDEX IF NOT EXISTS ai_calls_role_at ON ai_calls(role, at DESC);
CREATE INDEX IF NOT EXISTS ai_calls_at ON ai_calls(at);
