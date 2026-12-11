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
