CREATE TABLE IF NOT EXISTS external_order_observations (
  id text PRIMARY KEY,
  market text NOT NULL CHECK (market IN ('KR','US')),
  trading_date date NOT NULL,
  broker_id text NOT NULL,
  branch text,
  symbol text NOT NULL,
  side text NOT NULL CHECK (side IN ('buy','sell')),
  quantity numeric NOT NULL CHECK (quantity > 0),
  limit_price numeric,
  filled numeric NOT NULL CHECK (filled >= 0 AND filled <= quantity),
  filled_amount numeric,
  status text NOT NULL,
  classification text NOT NULL CHECK (classification IN ('external','unresolved')),
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS external_order_reference ON external_order_observations(market,trading_date,broker_id);
ALTER TABLE journal ADD COLUMN IF NOT EXISTS external_order_id text REFERENCES external_order_observations(id);
