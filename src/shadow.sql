-- Only fingerprints and evaluation results. No replay payload or trade instruction.
CREATE TABLE IF NOT EXISTS shadow_pairs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope uuid NOT NULL, marker text NOT NULL, revision text NOT NULL, policy text NOT NULL,
  split text NOT NULL CHECK(split IN ('review','holdout','pending')),
  base_digest text NOT NULL, augmented_digest text NOT NULL, outcomes_digest text NOT NULL,
  sample_digest text NOT NULL, summary jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope,marker,revision,policy,base_digest,augmented_digest,outcomes_digest,sample_digest)
);
CREATE INDEX IF NOT EXISTS shadow_recent ON shadow_pairs(scope,created_at DESC);
