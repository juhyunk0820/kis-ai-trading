-- Private, non-monetary checks only. No writes to orders, report schedules or model queues.
CREATE TABLE IF NOT EXISTS ax_job_schedule (
  mode text PRIMARY KEY, enabled boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 0,
  checked_through timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO ax_job_schedule(mode) SELECT mode FROM account_environment ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS ax_jobs (
  id uuid PRIMARY KEY, mode text NOT NULL, kind text NOT NULL CHECK(kind IN ('close','weekly')),
  market text NOT NULL, period date NOT NULL, pass integer NOT NULL CHECK(pass IN (1,2)),
  scheduled_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'queued', reason text,
  attempts integer NOT NULL DEFAULT 0, failures integer NOT NULL DEFAULT 0,
  next_attempt timestamptz, lease_until timestamptz, generation bigint NOT NULL DEFAULT 0,
  stage text NOT NULL DEFAULT 'queued', checkpoint jsonb, input_hash text, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(mode,kind,market,period,pass)
);
CREATE INDEX IF NOT EXISTS ax_jobs_queue ON ax_jobs(mode,status,next_attempt);
CREATE TABLE IF NOT EXISTS ax_job_results (
  mode text NOT NULL, kind text NOT NULL, market text NOT NULL, period date NOT NULL,
  revision integer NOT NULL, job_id uuid NOT NULL REFERENCES ax_jobs(id),
  content_hash text NOT NULL, result jsonb NOT NULL, as_of timestamptz NOT NULL,
  PRIMARY KEY(mode,kind,market,period,revision)
);
