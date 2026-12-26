-- Immutable role policy revisions. The effective day of a request is fixed at reservation in Seoul.
CREATE TABLE IF NOT EXISTS ai_budget_policies (
  mode text NOT NULL, role text NOT NULL, scope text NOT NULL CHECK (scope IN ('operation','experiment')),
  revision integer NOT NULL CHECK (revision>0), limit_usd numeric(22,10) CHECK (limit_usd>0),
  policy text NOT NULL CHECK (policy IN ('warn','block')), warn_pct integer NOT NULL CHECK (warn_pct BETWEEN 1 AND 99),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(mode,scope,role,revision)
);
CREATE TABLE IF NOT EXISTS ai_cost_reservations (
  mode text NOT NULL, role text NOT NULL, scope text NOT NULL CHECK(scope IN ('operation','experiment')),
  request_id text NOT NULL, experiment_id uuid, day date NOT NULL, revision integer NOT NULL,
  model text NOT NULL, input_upper bigint NOT NULL, output_upper bigint NOT NULL,
  input_per_m numeric(10,4), cached_per_m numeric(10,4), output_per_m numeric(10,4), price_at timestamptz,
  state text NOT NULL CHECK(state IN ('reserved','held','settled')),
  estimate_usd numeric(22,10), cost_usd numeric(22,10),
  input_tokens bigint, output_tokens bigint, cached_tokens bigint,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), settled_at timestamptz,
  PRIMARY KEY(mode,request_id),
  CHECK ((scope='operation')=(experiment_id IS NULL))
);
CREATE INDEX IF NOT EXISTS ai_cost_role_day ON ai_cost_reservations(mode,scope,role,day);
CREATE INDEX IF NOT EXISTS ai_cost_experiment ON ai_cost_reservations(experiment_id) WHERE experiment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ai_cost_pending ON ai_cost_reservations(mode,scope,role) WHERE state<>'settled';
