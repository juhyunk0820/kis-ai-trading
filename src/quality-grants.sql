-- Single-use owner approval. Limits are also checked just before each physical request.
CREATE TABLE IF NOT EXISTS ax_experiment_grants (
  id uuid PRIMARY KEY,mode text NOT NULL,role text NOT NULL,models text[] NOT NULL,
  scope text NOT NULL, dataset_rev text NOT NULL, price_rev text NOT NULL, request_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,
  max_calls int NOT NULL CHECK(max_calls BETWEEN 1 AND 60),max_usd numeric(16,6) NOT NULL CHECK(max_usd>0),
  status text NOT NULL CHECK(status IN ('approved','cancelled','completed','failed')),
  claimed_at timestamptz, UNIQUE(mode,request_key)
);
