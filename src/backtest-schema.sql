-- 전략 만들기·백테스트·보관함. Rule strategies are separate from the AI pre-open strategy (strategy_revisions) until
-- the signals phase moves that one in as an "AI 재량" strategy. Versions and runs are never deleted.
CREATE TABLE IF NOT EXISTS strategies (
  id bigserial PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  market text NOT NULL CHECK (market IN ('KR', 'US')),
  source text NOT NULL DEFAULT 'owner' CHECK (source IN ('owner', 'ai', 'derived')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'verified', 'signal', 'paused', 'archived')),
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS strategy_versions (
  strategy_id bigint NOT NULL REFERENCES strategies(id),
  version integer NOT NULL CHECK (version > 0),
  prompt text NOT NULL DEFAULT '' CHECK (length(prompt) <= 4000),
  rules jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (strategy_id, version)
);
CREATE TABLE IF NOT EXISTS backtest_runs (
  id bigserial PRIMARY KEY,
  strategy_id bigint NOT NULL,
  version integer NOT NULL,
  symbol text NOT NULL,
  from_day date,
  to_day date,
  test_share numeric NOT NULL,
  costs jsonb NOT NULL,
  grade text,
  score integer,
  summary jsonb NOT NULL,
  -- Full card: equity curve, trades, Monte Carlo, regimes and the same rules on other symbols.
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (strategy_id, version) REFERENCES strategy_versions(strategy_id, version)
);
CREATE INDEX IF NOT EXISTS backtest_runs_strategy ON backtest_runs(strategy_id, created_at DESC);
-- 백테스트 AI 해설 (src/backtest-commentary.ts), written on the owner's request.
ALTER TABLE backtest_runs ADD COLUMN IF NOT EXISTS ai_commentary jsonb;
ALTER TABLE backtest_runs ADD COLUMN IF NOT EXISTS ai_commentary_at timestamptz;
