-- Normalized lookup keys for complete plans. No second copy of the response, excerpts or credentials.
CREATE TABLE IF NOT EXISTS ontology_decisions (
  marker text REFERENCES evaluation_runs(marker) ON DELETE CASCADE,
  input_ref text NOT NULL, symbol text, kind text NOT NULL,
  candidate_id text, indexed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(marker,input_ref), UNIQUE(marker,symbol)
);
CREATE INDEX IF NOT EXISTS ontology_candidate_decision ON ontology_decisions(candidate_id) WHERE candidate_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS ontology_receipts (
  marker text PRIMARY KEY REFERENCES evaluation_runs(marker) ON DELETE CASCADE,
  input_hash text, status text NOT NULL, event_hash text NOT NULL, checked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS ontology_request_items (
  marker text REFERENCES ontology_receipts(marker) ON DELETE CASCADE,
  path text NOT NULL, input_ref text, edition_id uuid REFERENCES ontology_editions(id),
  close_value numeric, power_shares numeric, held_shares numeric,
  PRIMARY KEY(marker,path)
);
