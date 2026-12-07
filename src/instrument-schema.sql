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
-- DART filings of KOSPI·KOSDAQ companies. category/severity mark risk filings (src/dart.ts).
CREATE TABLE IF NOT EXISTS disclosures (
  receipt_no text PRIMARY KEY, market text NOT NULL DEFAULT 'KR', symbol text NOT NULL, corp_name text NOT NULL,
  report_name text NOT NULL, filer text NOT NULL, received_date date NOT NULL, remark text NOT NULL DEFAULT '',
  category text, severity text CHECK (severity IN ('block','caution')),
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS disclosures_symbol ON disclosures(market,symbol,received_date DESC);
CREATE INDEX IF NOT EXISTS disclosures_risk ON disclosures(received_date) WHERE category IS NOT NULL;
CREATE TABLE IF NOT EXISTS disclosure_days (day date PRIMARY KEY, fetched_at timestamptz NOT NULL, rows integer NOT NULL);
