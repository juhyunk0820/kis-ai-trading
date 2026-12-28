-- Metadata is nullable for older observations. Adding these columns does not rewrite the quote history.
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS source_day date;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS daily_change_pct numeric;
ALTER TABLE research ADD COLUMN IF NOT EXISTS received_at timestamptz NOT NULL DEFAULT now();

-- The broker reconciliation tables retain current state. Reports also need the cumulative
-- state that was known when their deadline passed, including corrections and partial fills.
DO $$
BEGIN
  IF to_regclass('report_order_states') IS NULL THEN
    CREATE TABLE report_order_states (
      sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      origin text NOT NULL, order_id text NOT NULL, observed_at timestamptz NOT NULL,
      status text NOT NULL, filled numeric NOT NULL, filled_amount numeric, cost_basis numeric,
      classification text, limit_price numeric
    );
    CREATE INDEX report_order_states_at ON report_order_states(origin,order_id,observed_at DESC,sequence DESC);
    INSERT INTO report_order_states(origin,order_id,observed_at,status,filled,filled_amount,cost_basis,limit_price)
      SELECT 'app',id,updated_at,status,filled,filled_amount,cost_basis,price FROM orders;
    INSERT INTO report_order_states(origin,order_id,observed_at,status,filled,filled_amount,classification,limit_price)
      SELECT 'broker',id,last_seen,status,filled,filled_amount,classification,limit_price FROM external_order_observations;
  END IF;
END $$;

-- Receipt evidence belongs to its observation, not to the present-day order.
-- Older observations stay unknown. No broker number is copied into reports.
ALTER TABLE report_order_states ADD COLUMN IF NOT EXISTS has_receipt boolean;
CREATE OR REPLACE FUNCTION report_record_app_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND (OLD.status,OLD.filled,OLD.filled_amount,OLD.cost_basis,OLD.price,OLD.broker_id)
                      IS NOT DISTINCT FROM (NEW.status,NEW.filled,NEW.filled_amount,NEW.cost_basis,NEW.price,NEW.broker_id)
    THEN RETURN NEW; END IF;
  INSERT INTO report_order_states(origin,order_id,observed_at,status,filled,filled_amount,cost_basis,limit_price,has_receipt)
    VALUES('app',NEW.id,
      CASE WHEN TG_OP='UPDATE' AND OLD.broker_id IS DISTINCT FROM NEW.broker_id AND NEW.updated_at<=OLD.updated_at
           THEN clock_timestamp() ELSE NEW.updated_at END,
      NEW.status,NEW.filled,NEW.filled_amount,NEW.cost_basis,NEW.price,nullif(trim(NEW.broker_id),'') IS NOT NULL);
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER report_observe_app_order AFTER INSERT OR UPDATE OF status,filled,filled_amount,cost_basis,price,broker_id
  ON orders FOR EACH ROW EXECUTE FUNCTION report_record_app_order();

CREATE OR REPLACE FUNCTION report_record_external_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND (OLD.status,OLD.filled,OLD.filled_amount,OLD.classification,OLD.limit_price)
                      IS NOT DISTINCT FROM (NEW.status,NEW.filled,NEW.filled_amount,NEW.classification,NEW.limit_price)
    THEN RETURN NEW; END IF;
  INSERT INTO report_order_states(origin,order_id,observed_at,status,filled,filled_amount,classification,limit_price)
    VALUES('broker',NEW.id,NEW.last_seen,NEW.status,NEW.filled,NEW.filled_amount,NEW.classification,NEW.limit_price);
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER report_observe_external_order AFTER INSERT OR UPDATE OF status,filled,filled_amount,classification,limit_price
  ON external_order_observations FOR EACH ROW EXECUTE FUNCTION report_record_external_order();

-- An owner may correct a previously reviewed transfer after a report is due.
DO $$
BEGIN
  IF to_regclass('report_cash_flow_reviews') IS NULL THEN
    CREATE TABLE report_cash_flow_reviews (
      sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, day date NOT NULL,
      reviewed_at timestamptz NOT NULL, external_krw numeric NOT NULL
    );
    CREATE INDEX report_cash_flow_reviews_at ON report_cash_flow_reviews(day,reviewed_at DESC,sequence DESC);
    INSERT INTO report_cash_flow_reviews(day,reviewed_at,external_krw) SELECT day,reviewed_at,external_krw FROM returns_ledger;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION report_record_cash_flow() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.external_krw=NEW.external_krw THEN RETURN NEW; END IF;
  INSERT INTO report_cash_flow_reviews(day,reviewed_at,external_krw) VALUES(NEW.day,NEW.reviewed_at,NEW.external_krw);
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER report_observe_cash_flow AFTER INSERT OR UPDATE OF external_krw
  ON returns_ledger FOR EACH ROW EXECUTE FUNCTION report_record_cash_flow();

CREATE TABLE IF NOT EXISTS report_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 0,
  resume_after timestamptz,
  prompts jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO report_policy(singleton) VALUES(true) ON CONFLICT DO NOTHING;
