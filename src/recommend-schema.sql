-- 추천 전략: weekly tests of signal + exit-rule combinations on baskets of large stocks. A passing combination becomes a
-- rule strategy (strategies.source 'ai') recorded here with its validation result and its performance since promotion.
CREATE TABLE IF NOT EXISTS recommended_strategies (
  key text PRIMARY KEY,                 -- basket:kind:filter:exit
  market text NOT NULL CHECK (market IN ('KR', 'US')),
  basket text NOT NULL, basket_label text NOT NULL,
  strategy_id bigint NOT NULL REFERENCES strategies(id),
  status text NOT NULL CHECK (status IN ('active', 'demoted')),
  promoted_at timestamptz NOT NULL, demoted_at timestamptz, demote_reason text,
  last_run date, fails integer NOT NULL DEFAULT 0,
  result jsonb, since jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recommended_by_market ON recommended_strategies(market, status);
CREATE TABLE IF NOT EXISTS recommend_runs (
  id bigserial PRIMARY KEY,
  market text NOT NULL CHECK (market IN ('KR', 'US')),
  day date NOT NULL,
  summary jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Rule version the recommendation was tested as (an owner edit detaches it) and the ISO week of the last counted failure
-- (re-running the test in the same week refreshes results without advancing the failure streak).
ALTER TABLE recommended_strategies ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE recommended_strategies ADD COLUMN IF NOT EXISTS fail_week text;
