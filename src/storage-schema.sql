-- 저장소 관리: 밤마다 외부 저장소(R2)로 보내는 DB 백업과, 오래된 기록 옮기기 실행 기록.
-- 디스크 여유는 worker_state('storage')에 남기고, 부족하면 app_events(storage.low)로 알린다.
CREATE TABLE IF NOT EXISTS storage_runs (
  id bigserial PRIMARY KEY,
  kind text NOT NULL CHECK(kind IN ('backup','archive','prune')),
  label text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok boolean,
  objects integer NOT NULL DEFAULT 0,
  bytes bigint NOT NULL DEFAULT 0,
  rows bigint NOT NULL DEFAULT 0,
  message text
);
CREATE INDEX IF NOT EXISTS storage_runs_kind_started ON storage_runs(kind, started_at DESC);

-- Fresh on each restore. These two tables never come from the backup.
CREATE TABLE IF NOT EXISTS recovery_guard (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  generation uuid NOT NULL DEFAULT gen_random_uuid(),
  source_scope uuid NOT NULL,
  snapshot_at timestamptz NOT NULL,
  restored_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz,
  receipt jsonb
);
CREATE TABLE IF NOT EXISTS recovery_retired_candidates (
  candidate_id text PRIMARY KEY REFERENCES candidates(id)
);

CREATE OR REPLACE FUNCTION guard_recovery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT FROM recovery_guard WHERE released_at IS NULL) THEN
    RAISE EXCEPTION '복구 대사 및 오너 승인 대기';
  END IF;
  IF TG_TABLE_NAME='orders' THEN
    IF EXISTS(SELECT FROM recovery_retired_candidates WHERE candidate_id=NEW.candidate_id) THEN
      RAISE EXCEPTION '복구 이전 후보의 재전송은 차단됩니다.';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER recovery_control AFTER INSERT OR UPDATE ON settings
  FOR EACH ROW WHEN (NOT NEW.halted OR NEW.running OR NEW.live_enabled OR NEW.autonomous_live)
  EXECUTE FUNCTION guard_recovery();
CREATE OR REPLACE TRIGGER recovery_dispatch BEFORE INSERT OR UPDATE OF status ON orders
  FOR EACH ROW WHEN (NEW.status='sending') EXECUTE FUNCTION guard_recovery();
