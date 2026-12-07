-- Daily OHLC: open/high/low are kept when KIS reports them. Older rows stay close-only.
ALTER TABLE daily_prices ADD COLUMN IF NOT EXISTS open numeric CHECK(open>0);
ALTER TABLE daily_prices ADD COLUMN IF NOT EXISTS high numeric CHECK(high>0);
ALTER TABLE daily_prices ADD COLUMN IF NOT EXISTS low numeric CHECK(low>0);
-- Classification and size from the KIS master files, refreshed with the daily universe load.
CREATE TABLE IF NOT EXISTS instrument_meta (
  market text NOT NULL, symbol text NOT NULL,
  sector_large text, sector_medium text, sector_small text, industry_code text,
  market_cap_krw numeric, listed_shares numeric,
  trading_halted boolean, administrative boolean, market_warning text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(market,symbol), FOREIGN KEY(market,symbol) REFERENCES instruments ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS instrument_meta_sector ON instrument_meta(market,sector_large);
-- KIS idxcode.mst names for the sector codes above.
CREATE TABLE IF NOT EXISTS sector_codes (
  division text NOT NULL, code text NOT NULL, name text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(division,code)
);
