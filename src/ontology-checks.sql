CREATE TABLE IF NOT EXISTS ontology_checks (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  candidate_id text NOT NULL REFERENCES candidates(id),
  observed_at timestamptz NOT NULL, last_seen timestamptz NOT NULL, attempts integer NOT NULL DEFAULT 1,
  status text NOT NULL, sent boolean, available numeric CHECK(available>=0),
  detail text, mandate_version integer, quote jsonb, steps jsonb NOT NULL,
  quantity integer NOT NULL, limit_price numeric NOT NULL,
  repeat_key text, UNIQUE(candidate_id, repeat_key)
);
CREATE INDEX IF NOT EXISTS ontology_checks_timeline ON ontology_checks(candidate_id,observed_at DESC,seq DESC);
