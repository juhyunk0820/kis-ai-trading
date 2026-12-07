-- 구루 포트폴리오: SEC 13F-HR holdings of well-known investors, companies and public funds.
CREATE TABLE IF NOT EXISTS guru_investors (
  id bigserial PRIMARY KEY,
  cik text NOT NULL UNIQUE,
  name text NOT NULL,
  manager text NOT NULL DEFAULT '',
  grp text NOT NULL CHECK (grp IN ('investor','company','fund')),
  intro text NOT NULL DEFAULT '',
  sec_name text,
  checked_at timestamptz,
  error text
);
CREATE TABLE IF NOT EXISTS guru_filings (
  id bigserial PRIMARY KEY,
  investor_id bigint NOT NULL REFERENCES guru_investors(id),
  accession text NOT NULL UNIQUE,
  period date NOT NULL,
  filed date NOT NULL,
  url text NOT NULL,
  total_value numeric NOT NULL,
  positions integer NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guru_filings_investor ON guru_filings(investor_id, period DESC, filed DESC);
-- One row per CUSIP and option kind; value in US dollars. Change is against the investor's previous period.
CREATE TABLE IF NOT EXISTS guru_holdings (
  filing_id bigint NOT NULL REFERENCES guru_filings(id),
  cusip text NOT NULL,
  put_call text NOT NULL DEFAULT '' CHECK (put_call IN ('','put','call')),
  issuer text NOT NULL,
  title text NOT NULL DEFAULT '',
  shares numeric NOT NULL,
  value numeric NOT NULL,
  change text NOT NULL CHECK (change IN ('new','added','reduced','same','sold','unknown')),
  change_pct numeric,
  PRIMARY KEY (filing_id, cusip, put_call)
);
CREATE INDEX IF NOT EXISTS guru_holdings_cusip ON guru_holdings(cusip);
CREATE TABLE IF NOT EXISTS cusip_map (
  cusip text PRIMARY KEY,
  ticker text,
  name text,
  checked_at timestamptz NOT NULL DEFAULT now()
);
