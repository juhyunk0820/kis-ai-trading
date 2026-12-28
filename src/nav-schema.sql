-- No account number or free-form memo. One owner attestation per revision.
-- Historical rows do not acquire a fabricated ingestion time during upgrade.
ALTER TABLE valuations ADD COLUMN IF NOT EXISTS recorded_at timestamptz;
ALTER TABLE valuations ALTER COLUMN recorded_at SET DEFAULT clock_timestamp();

CREATE TABLE IF NOT EXISTS daily_nav_reviews (
  scope uuid NOT NULL REFERENCES ontology_scope(id),
  day date NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  valuation_at timestamptz NOT NULL REFERENCES valuations(as_of),
  previous_at timestamptz REFERENCES valuations(as_of),
  CHECK(previous_at < valuation_at),
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  statement jsonb NOT NULL CHECK(jsonb_typeof(statement)='object'),
  PRIMARY KEY (scope,day,revision),
  CHECK (day=(valuation_at AT TIME ZONE 'Asia/Seoul')::date),
  CHECK (day<(reviewed_at AT TIME ZONE 'Asia/Seoul')::date)
);
CREATE OR REPLACE FUNCTION keep_nav_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Append a corrected daily valuation review instead';
END $$;
CREATE OR REPLACE TRIGGER protect_nav_revision BEFORE UPDATE OR DELETE ON daily_nav_reviews
  FOR EACH ROW EXECUTE FUNCTION keep_nav_revision();
