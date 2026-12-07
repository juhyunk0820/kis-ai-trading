-- 피드백 v1b 주간 리뷰: model (or example) proposals for rule changes, never applied without the owner's approval.
CREATE TABLE IF NOT EXISTS strategy_proposals (
  id bigserial PRIMARY KEY,
  strategy_id bigint NOT NULL REFERENCES strategies(id),
  base_version integer NOT NULL,
  week text NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('schedule', 'owner')),
  model text NOT NULL,
  score_status text NOT NULL,
  rules jsonb NOT NULL,
  changes jsonb NOT NULL DEFAULT '[]',
  rationale text NOT NULL DEFAULT '',
  symbol text NOT NULL,
  current jsonb NOT NULL,
  proposed jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'stale')),
  new_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  FOREIGN KEY (strategy_id, base_version) REFERENCES strategy_versions(strategy_id, version)
);
CREATE INDEX IF NOT EXISTS strategy_proposals_pending ON strategy_proposals(status, created_at DESC);
-- One scheduled review per strategy per week, whatever it concluded.
CREATE TABLE IF NOT EXISTS strategy_reviews (
  strategy_id bigint NOT NULL REFERENCES strategies(id),
  week text NOT NULL,
  outcome text NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (strategy_id, week)
);
