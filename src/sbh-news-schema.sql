ALTER TABLE research ADD COLUMN IF NOT EXISTS source_updated_at timestamptz;
ALTER TABLE research ADD COLUMN IF NOT EXISTS source_license text;
CREATE INDEX IF NOT EXISTS research_sbh_editions ON research
  (source_url, source_updated_at DESC, received_at DESC, id DESC) WHERE id LIKE 'SBH-%';
