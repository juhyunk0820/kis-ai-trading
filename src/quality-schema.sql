CREATE TABLE IF NOT EXISTS ax_eval_runs (
  id uuid PRIMARY KEY, mode text NOT NULL, scenario text NOT NULL,
  dataset_rev text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  summary jsonb NOT NULL, request_key text NOT NULL, UNIQUE(mode,scenario,request_key)
);
CREATE TABLE IF NOT EXISTS ax_eval_attempts (
  run_id uuid REFERENCES ax_eval_runs(id) ON DELETE CASCADE, case_id text, arm text CHECK (arm IN ('A','B')),
  result jsonb NOT NULL, PRIMARY KEY(run_id,case_id,arm)
);
CREATE TABLE IF NOT EXISTS ax_studies (
  mode text NOT NULL, fingerprint text NOT NULL, started_at timestamptz NOT NULL,
  result jsonb NOT NULL, PRIMARY KEY(mode,fingerprint), UNIQUE(mode,started_at)
);
CREATE TABLE IF NOT EXISTS ax_claim_checks (
  id bigserial PRIMARY KEY, mode text NOT NULL, task text NOT NULL, at timestamptz NOT NULL DEFAULT now(),
  trace_id text, message_id bigint, citations jsonb NOT NULL, issues text[] NOT NULL, corrected boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS ax_claim_check_message ON ax_claim_checks(mode,message_id,id DESC) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ax_claim_checks_at ON ax_claim_checks(mode,at DESC);
