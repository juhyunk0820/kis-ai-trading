-- Scope is a session + deployment + account digest. No chat, report or source content.
CREATE TABLE IF NOT EXISTS ax_evidence_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope text NOT NULL CHECK (scope ~ '^[a-f0-9]{64}$'),
  request_key text NOT NULL CHECK (request_key ~ '^[a-f0-9]{64}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  as_of timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '12 hours',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','failed','done')),
  proof_hash text CHECK (proof_hash ~ '^[a-f0-9]{64}$'),
  ordered text[] NOT NULL DEFAULT '{}',
  call_id bigint, input_hash text CHECK(input_hash ~ '^[a-f0-9]{64}$'),
  model text CHECK(model ~ '^[A-Za-z0-9._:-]{1,64}$'),
  UNIQUE(scope,request_key),
  CHECK ((status='done')=(proof_hash IS NOT NULL)),
  CHECK (num_nonnulls(call_id,input_hash,model) IN (0,3)),
  CHECK (cardinality(ordered)<=24)
);
CREATE INDEX IF NOT EXISTS ax_evidence_expires ON ax_evidence_runs(expires_at);
CREATE TABLE IF NOT EXISTS ax_evidence_facts (
  run_id bigint NOT NULL REFERENCES ax_evidence_runs(id) ON DELETE CASCADE,
  fact_id text NOT NULL CHECK(fact_id ~ '^F([1-9]|1[0-9]|2[0-4])$'),
  path_hashes text[] NOT NULL CHECK(cardinality(path_hashes) BETWEEN 2 AND 5),
  field text NOT NULL CHECK (field ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'),
  revision integer CHECK(revision>0),unit text NOT NULL,known_at timestamptz NOT NULL,
  value_hash text NOT NULL CHECK(value_hash ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY(run_id,fact_id)
);
CREATE TABLE IF NOT EXISTS ax_evidence_claims (
  run_id bigint NOT NULL,claim_id text NOT NULL CHECK(claim_id ~ '^S[1-9][0-9]?$'),
  fact_id text NOT NULL,PRIMARY KEY(run_id,claim_id,fact_id),
  FOREIGN KEY(run_id,fact_id) REFERENCES ax_evidence_facts(run_id,fact_id) ON DELETE CASCADE
);
DELETE FROM ax_evidence_runs WHERE expires_at<=now();
