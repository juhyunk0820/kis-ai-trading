-- 앱 전용 MCP 서버의 외부 AI 연결. 오너가 연결마다 토큰을 발급하고(한 번만 보임), 여기에는 sha256만 둔다.
CREATE TABLE IF NOT EXISTS mcp_clients (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  token_hash bytea NOT NULL UNIQUE,
  scope text NOT NULL DEFAULT 'read' CHECK(scope IN ('read')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  calls bigint NOT NULL DEFAULT 0,
  revoked_at timestamptz
);
