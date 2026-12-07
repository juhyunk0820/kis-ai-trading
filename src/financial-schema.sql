-- 재무 체력: OpenDART company codes and cached annual statements (src/financials.ts).
CREATE TABLE IF NOT EXISTS dart_corps (
  stock_code text PRIMARY KEY,
  corp_code text NOT NULL,
  name text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS financial_snapshots (
  market text NOT NULL,
  symbol text NOT NULL,
  data jsonb,
  error text,
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (market, symbol)
);
