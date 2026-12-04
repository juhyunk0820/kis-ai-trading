CREATE TABLE IF NOT EXISTS chart_bars (
  market text NOT NULL, symbol text NOT NULL, unit text NOT NULL, at timestamptz NOT NULL,
  open numeric, high numeric, low numeric, close numeric NOT NULL CHECK(close>0), volume numeric,
  PRIMARY KEY(market,symbol,unit,at)
);
