-- Before the archive existed, every saved message contained a completed answer.
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'answered'
  CHECK (status IN ('pending','answered','failed'));
CREATE INDEX IF NOT EXISTS report_archive_chronology ON reports(as_of DESC,id DESC);
