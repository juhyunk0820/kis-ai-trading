-- 시그널: rule strategies switched on ("시그널로 켜기") propose buys and sells from closed daily bars. The owner adopts or
-- rejects each one; adoption becomes an order candidate (origin 'signal') on the existing order path.
ALTER TABLE strategies ADD COLUMN IF NOT EXISTS signal_symbols text[] NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS signals (
  id bigserial PRIMARY KEY,
  strategy_id bigint NOT NULL,
  version integer NOT NULL,
  market text NOT NULL CHECK (market IN ('KR', 'US')),
  symbol text NOT NULL,
  name text NOT NULL,
  side text NOT NULL CHECK (side IN ('buy', 'sell')),
  bar_day date NOT NULL,
  reference_price numeric NOT NULL CHECK (reference_price > 0),
  quantity integer NOT NULL CHECK (quantity >= 0),
  limit_price numeric NOT NULL CHECK (limit_price > 0),
  trading_date date NOT NULL,
  reason text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'adopted', 'rejected', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (strategy_id, version) REFERENCES strategy_versions(strategy_id, version),
  UNIQUE (strategy_id, version, symbol, bar_day, side)
);
CREATE INDEX IF NOT EXISTS signals_open ON signals(market, status, created_at DESC);
CREATE TABLE IF NOT EXISTS signal_decisions (
  signal_id bigint PRIMARY KEY REFERENCES signals(id),
  decision text NOT NULL CHECK (decision IN ('adopt', 'reject')),
  reason_code text CHECK (reason_code IN ('price', 'evidence', 'weight', 'other')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  quantity integer, price numeric, candidate_id text,
  decided_at timestamptz NOT NULL DEFAULT now()
);
-- Scored for every signal, adopted or not, so a rejection can be judged later.
CREATE TABLE IF NOT EXISTS signal_outcomes (
  signal_id bigint NOT NULL REFERENCES signals(id),
  horizon integer NOT NULL CHECK (horizon IN (1, 5, 20)),
  day date NOT NULL,
  return_pct numeric NOT NULL,
  PRIMARY KEY (signal_id, horizon)
);
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS signal_id bigint;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'candidates'::regclass AND conname = 'candidates_origin_check'
                 AND pg_get_constraintdef(oid) LIKE '%signal%') THEN
    ALTER TABLE candidates DROP CONSTRAINT IF EXISTS candidates_origin_check;
    ALTER TABLE candidates ADD CONSTRAINT candidates_origin_check CHECK (origin IN ('strategy', 'owner_chat', 'signal'));
  END IF;
END $$;
