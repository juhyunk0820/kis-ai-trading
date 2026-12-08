-- 시장 신호: market-wide signals on stored daily bars, with returns 1/5/20 trading days later and the index over the
-- same days. Recomputed per instrument whenever its stored history changes (signal_scan). Never places orders.
CREATE TABLE IF NOT EXISTS market_signals (
  market text NOT NULL CHECK (market IN ('KR', 'US')),
  symbol text NOT NULL,
  kind text NOT NULL,
  side text NOT NULL CHECK (side IN ('buy', 'sell')),
  day date NOT NULL,
  close numeric NOT NULL CHECK (close > 0),
  checks jsonb NOT NULL DEFAULT '[]',
  ret1 numeric, ret5 numeric, ret20 numeric,
  bench1 numeric, bench5 numeric, bench20 numeric,
  PRIMARY KEY (market, symbol, kind, day)
);
CREATE INDEX IF NOT EXISTS market_signals_day ON market_signals(market, day DESC, kind);
CREATE TABLE IF NOT EXISTS signal_scan (
  market text NOT NULL, symbol text NOT NULL,
  first_day date NOT NULL, through date NOT NULL, stored timestamptz,
  scanned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (market, symbol)
);
