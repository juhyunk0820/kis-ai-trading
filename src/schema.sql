CREATE TABLE IF NOT EXISTS settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  running boolean NOT NULL DEFAULT false,
  live_enabled boolean NOT NULL DEFAULT false,
  report_times jsonb NOT NULL DEFAULT '[]',
  settings_version bigint NOT NULL DEFAULT 0
);
INSERT INTO settings(singleton) VALUES(true) ON CONFLICT DO NOTHING;
-- Browser login restoration survives a container restart. Never back up this short-lived authorization.
CREATE TABLE IF NOT EXISTS browser_sessions (
  session_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS valuations (
  id bigserial PRIMARY KEY, as_of timestamptz NOT NULL UNIQUE,
  nav numeric, cash_krw numeric, fx numeric, holdings jsonb NOT NULL, note text NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS quotes (
  market text NOT NULL, symbol text NOT NULL, name text NOT NULL, price numeric NOT NULL,
  currency text NOT NULL, quality text NOT NULL, as_of timestamptz NOT NULL, source_time timestamptz,
  PRIMARY KEY(market,symbol,as_of)
);
CREATE INDEX IF NOT EXISTS quotes_latest ON quotes(market,symbol,as_of DESC);
CREATE TABLE IF NOT EXISTS candidates (
  id text PRIMARY KEY, market text NOT NULL, symbol text NOT NULL, name text NOT NULL, exchange text NOT NULL,
  trading_date date NOT NULL, side text NOT NULL, quantity integer NOT NULL DEFAULT 0, price numeric,
  reason text NOT NULL, evidence jsonb NOT NULL DEFAULT '[]', created_at timestamptz NOT NULL DEFAULT now(),
  origin text NOT NULL DEFAULT 'strategy' CHECK(origin IN ('strategy','owner_chat'))
);
CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY, candidate_id text REFERENCES candidates(id), market text NOT NULL, symbol text NOT NULL,
  exchange text NOT NULL, side text NOT NULL, quantity integer NOT NULL CHECK(quantity>0), price numeric NOT NULL CHECK(price>0),
  filled integer NOT NULL DEFAULT 0, filled_amount numeric, status text NOT NULL, broker_id text, branch text,
  trading_date date NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(candidate_id)
);
CREATE TABLE IF NOT EXISTS journal (
  id bigserial PRIMARY KEY, event_key text UNIQUE NOT NULL, order_id text REFERENCES orders(id),
  occurred_at timestamptz NOT NULL, event text NOT NULL, detail text NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id text PRIMARY KEY, title text NOT NULL, body text NOT NULL, as_of timestamptz NOT NULL, sources jsonb NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS research (
  id text PRIMARY KEY, market text NOT NULL, title text NOT NULL, summary text NOT NULL, source_url text,
  as_of timestamptz NOT NULL, model_allowed boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS activity (
  id bigserial PRIMARY KEY, action text NOT NULL, detail text NOT NULL, as_of timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS worker_state (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS instruments (
  market text NOT NULL, symbol text NOT NULL, exchange text NOT NULL, name text NOT NULL,
  active boolean NOT NULL DEFAULT true, scanned_at timestamptz, PRIMARY KEY(market,symbol)
);
CREATE TABLE IF NOT EXISTS daily_prices (
  market text NOT NULL, symbol text NOT NULL, day date NOT NULL, close numeric NOT NULL,
  volume numeric, PRIMARY KEY(market,symbol,day)
);
CREATE INDEX IF NOT EXISTS instrument_scan ON instruments(market,scanned_at,symbol) WHERE active;
CREATE TABLE IF NOT EXISTS returns_ledger (
  day date PRIMARY KEY, external_krw numeric NOT NULL, reviewed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS owner_approved_at timestamptz;
CREATE TABLE IF NOT EXISTS live_approvals (
  candidate_id text PRIMARY KEY REFERENCES candidates(id), approved_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id bigserial PRIMARY KEY, question text NOT NULL, answer text NOT NULL, sources jsonb NOT NULL, as_of timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS broker_reference ON orders(market,trading_date,coalesce(branch,''),broker_id) WHERE broker_id IS NOT NULL;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS cost_basis numeric;

ALTER TABLE reports ADD COLUMN IF NOT EXISTS kind text;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS scheduled_for timestamptz;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS period_date date;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS analysis_status text NOT NULL DEFAULT 'ready';
CREATE UNIQUE INDEX IF NOT EXISTS daily_report_kind_day ON reports(kind,period_date) WHERE kind IS NOT NULL;
CREATE TABLE IF NOT EXISTS report_schedule_cursor (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), checked_through timestamptz NOT NULL
);
-- The first schedule starts upon installation. Subsequent restarts catch up from the durable checkpoint.
INSERT INTO report_schedule_cursor(checked_through) VALUES(now()) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS daily_report_jobs (
  id text PRIMARY KEY, kind text NOT NULL, period_date date NOT NULL, scheduled_for timestamptz NOT NULL,
  next_attempt timestamptz NOT NULL DEFAULT now(), failures integer NOT NULL DEFAULT 0, last_error text,
  UNIQUE(kind,period_date)
);
