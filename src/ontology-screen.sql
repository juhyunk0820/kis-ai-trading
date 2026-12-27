-- A repeated wait with identical inputs reuses the same compressed result.
CREATE TABLE IF NOT EXISTS ontology_screens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),market text NOT NULL CHECK(market IN ('KR','US')),
  trading_day date NOT NULL, strategy_version integer, fingerprint text NOT NULL,
  first_at timestamptz NOT NULL, last_at timestamptz NOT NULL,
  stage text NOT NULL CHECK(stage IN ('waiting','failed','committed')),
  attempts integer NOT NULL DEFAULT 1, message text, items jsonb NOT NULL CHECK(jsonb_typeof(items)='array'),
  UNIQUE(market,trading_day,fingerprint)
);
CREATE INDEX IF NOT EXISTS ontology_screens_day ON ontology_screens(market,trading_day,last_at DESC);
