-- 관심종목·알림 (시그널·전략 5단계). The owner's own list of symbols to follow, and close-based alerts on them.
-- Alerts are checked after each market's close on stored daily bars and market signals; they never place orders.
CREATE TABLE IF NOT EXISTS watchlist (
  market text NOT NULL CHECK (market IN ('KR', 'US')),
  symbol text NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (market, symbol)
);
CREATE TABLE IF NOT EXISTS watch_alerts (
  id bigserial PRIMARY KEY,
  market text NOT NULL, symbol text NOT NULL,
  -- price_above/below: one-shot, switched off after it fires. change_up/down (1-day %, value > 0) and signal fire at most once a day.
  kind text NOT NULL CHECK (kind IN ('price_above', 'price_below', 'change_up', 'change_down', 'signal')),
  value numeric CHECK (value IS NULL OR value > 0),
  active boolean NOT NULL DEFAULT true,
  last_fired_day date,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (market, symbol) REFERENCES watchlist ON DELETE CASCADE,
  CHECK ((kind = 'signal') = (value IS NULL))
);
CREATE INDEX IF NOT EXISTS watch_alerts_symbol ON watch_alerts(market, symbol);
