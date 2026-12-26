-- The last event is also the active configuration. Role edits explicitly clear task assignments.
CREATE TABLE IF NOT EXISTS ai_assignment_history (
  id bigserial PRIMARY KEY,
  mode text NOT NULL,
  task text NOT NULL CHECK(task IN ('ax_read','portfolio_report')),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  action text NOT NULL CHECK(action IN ('promote','rollback','role')),
  model text NOT NULL, previous_model text NOT NULL,
  run_id uuid, request_key text NOT NULL, request_hash text NOT NULL,
  prior_revision text NOT NULL, config_rev text NOT NULL,
  UNIQUE(mode,request_key), UNIQUE(mode,task,prior_revision)
);
CREATE INDEX IF NOT EXISTS ai_assignment_current ON ai_assignment_history(mode,task,id DESC);
