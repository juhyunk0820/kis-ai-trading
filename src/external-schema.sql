CREATE OR REPLACE FUNCTION kis_broker_key(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE WHEN $1 ~ '^[0-9]+$' THEN coalesce(nullif(ltrim($1,'0'),''),'0') ELSE $1 END
$$;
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
