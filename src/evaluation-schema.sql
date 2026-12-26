-- One frozen model response per accepted planning run. No credentials, prompt body or broker reference.
CREATE TABLE IF NOT EXISTS evaluation_runs (
  marker text PRIMARY KEY,
  market text NOT NULL CHECK (market IN ('KR','US')),
  trading_date date NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event jsonb NOT NULL CHECK (jsonb_typeof(event->'inputs')='array' AND event->>'marker'=marker),
  UNIQUE (market,trading_date)
);
CREATE INDEX IF NOT EXISTS evaluation_runs_recent ON evaluation_runs(trading_date DESC);
