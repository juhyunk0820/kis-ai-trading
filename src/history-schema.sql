-- 과거 일봉 채우기: how far back each instrument's stored daily history reaches, and index daily bars.
CREATE TABLE IF NOT EXISTS history_coverage (
  market text NOT NULL, symbol text NOT NULL,
  earliest date, latest date,
  complete boolean NOT NULL DEFAULT false,      -- KIS has nothing older (listing date reached) or the target depth is stored
  attempts int NOT NULL DEFAULT 0, next_try timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(market,symbol)
);
-- Index keys are the app's index symbols (KOSPI, KOSDAQ, NASDAQ, DOW, SP500); kept apart from daily_prices
-- because they would collide with listed tickers (DOW is also Dow Inc.).
CREATE TABLE IF NOT EXISTS index_daily (
  symbol text NOT NULL, day date NOT NULL,
  open numeric, high numeric, low numeric, close numeric NOT NULL CHECK(close>0), volume numeric,
  PRIMARY KEY(symbol,day)
);
-- When a bar was last written. A bar stored during its own session is still forming, so the chart asks KIS
-- again for the newest day until a copy written after that session's close exists. Older rows stay NULL.
ALTER TABLE daily_prices ADD COLUMN IF NOT EXISTS stored_at timestamptz;
ALTER TABLE chart_bars ADD COLUMN IF NOT EXISTS stored_at timestamptz;
