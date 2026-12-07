-- 피드백 v1: one 성적표 per rule strategy version per day, from every signal's later return (adopted or not), owner
-- decisions and fills. A version whose signals fall below the backtest's 5th percentile is paused by the server.
CREATE TABLE IF NOT EXISTS strategy_scorecards (
  strategy_id bigint NOT NULL,
  version integer NOT NULL,
  day date NOT NULL,
  status text NOT NULL CHECK (status IN ('insufficient', 'ok', 'watch', 'stop')),
  data jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (strategy_id, version, day),
  FOREIGN KEY (strategy_id, version) REFERENCES strategy_versions(strategy_id, version)
);
ALTER TABLE strategies ADD COLUMN IF NOT EXISTS paused_reason text;
ALTER TABLE strategies ADD COLUMN IF NOT EXISTS paused_at timestamptz;
-- The AI pre-open decision's own note on which feedback it used (display only).
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS feedback_note text;
-- AI 재량 게이트 (src/ai-gate.ts) at decision time: 'reduced' buys were halved, 'stopped' buys are kept but never sent.
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS ai_gate text;
