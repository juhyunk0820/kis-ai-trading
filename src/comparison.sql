-- The existing owner-only event retains the values. Freeze source versions, not document text.
ALTER TABLE evaluation_runs ADD COLUMN IF NOT EXISTS captured_digest text;
CREATE OR REPLACE FUNCTION seal_evaluation_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.captured_digest=encode(sha256(convert_to(NEW.event::text,'UTF8')),'hex');
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER evaluation_seal BEFORE INSERT ON evaluation_runs
  FOR EACH ROW EXECUTE FUNCTION seal_evaluation_event();

CREATE TABLE IF NOT EXISTS comparison_sources(
  scope uuid NOT NULL REFERENCES ontology_scope(id), marker text NOT NULL,
  digest text NOT NULL, snapshot jsonb NOT NULL,
  frozen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(scope,marker)
);
CREATE OR REPLACE FUNCTION protect_comparison() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Comparison records are immutable';
END $$;
CREATE OR REPLACE TRIGGER comparison_source_write_once BEFORE UPDATE OR DELETE ON comparison_sources
  FOR EACH ROW EXECUTE FUNCTION protect_comparison();

CREATE TABLE IF NOT EXISTS comparison_cohorts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), scope uuid NOT NULL REFERENCES ontology_scope(id),
  market text NOT NULL CHECK (market IN ('KR','US')), kind text NOT NULL CHECK(kind IN ('manual','auto')),
  first_day date NOT NULL, last_day date NOT NULL CHECK(last_day>=first_day),
  frozen_at timestamptz NOT NULL, digest text NOT NULL, manifest jsonb NOT NULL,
  UNIQUE(scope,market,kind,first_day,last_day)
);
CREATE UNIQUE INDEX IF NOT EXISTS auto_comparison_start ON comparison_cohorts(scope,market,first_day) WHERE kind='auto';
CREATE OR REPLACE TRIGGER comparison_cohort_write_once BEFORE UPDATE OR DELETE ON comparison_cohorts
  FOR EACH ROW EXECUTE FUNCTION protect_comparison();

-- Store price outcomes separately. A correction never rewrites a previously observed result.
CREATE TABLE IF NOT EXISTS comparison_results(
  cohort uuid NOT NULL REFERENCES comparison_cohorts(id), digest text NOT NULL,
  as_of timestamptz NOT NULL, snapshot jsonb NOT NULL, seal text NOT NULL,
  PRIMARY KEY(cohort,digest)
);
CREATE OR REPLACE TRIGGER comparison_result_write_once BEFORE UPDATE OR DELETE ON comparison_results
  FOR EACH ROW EXECUTE FUNCTION protect_comparison();
CREATE TABLE IF NOT EXISTS comparison_refresh(
  cohort uuid PRIMARY KEY REFERENCES comparison_cohorts(id), checked_at timestamptz NOT NULL
);
