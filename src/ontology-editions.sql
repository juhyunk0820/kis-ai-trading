-- No article, chat or report body is copied. Current source rights are checked at each read.
CREATE TABLE IF NOT EXISTS ontology_editions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_ref text NOT NULL, document_key text NOT NULL,
  revision integer NOT NULL CHECK(revision>0), kind text NOT NULL,
  content_hash text NOT NULL, kb_hash text NOT NULL, known_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), revoked_at timestamptz,
  UNIQUE(document_key,revision)
);
CREATE INDEX IF NOT EXISTS ontology_editions_source ON ontology_editions(source_ref,recorded_at DESC);
CREATE TABLE IF NOT EXISTS ontology_mentions (
  edition_id uuid NOT NULL REFERENCES ontology_editions(id),
  listing_id uuid NOT NULL REFERENCES ontology_listings(id),
  market text NOT NULL, symbol text NOT NULL, locator text NOT NULL,
  relation text NOT NULL CHECK(relation IN ('direct','mention')),
  known_from timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(edition_id, listing_id, locator)
);
CREATE INDEX IF NOT EXISTS ontology_mentions_lookup ON ontology_mentions(market,symbol,known_from,edition_id);

-- Fingerprint source content separately from the current KB indexing format.
CREATE INDEX IF NOT EXISTS ontology_withdrawn_news ON research(source_url)
  WHERE id LIKE 'SBH-%' AND NOT model_allowed;
CREATE OR REPLACE VIEW ontology_sources AS
SELECT x.*,
  encode(sha256(convert_to(jsonb_build_array(title,body,locator,extract(epoch FROM known_at))::text,'UTF8')),'hex') AS content_hash,
  encode(sha256(convert_to(title||chr(10)||left(body,60000),'UTF8')),'hex') AS kb_hash
FROM (
  SELECT 'news:'||id AS source_ref, 'news' AS kind,
    CASE WHEN id LIKE 'SBH-%' AND source_url IS NOT NULL
      THEN 'sbh:'||encode(sha256(convert_to(source_url,'UTF8')),'hex') ELSE 'news:'||id END AS document_key,
    market,NULL::text AS symbol,title,title||chr(10)||summary AS body,
    greatest(as_of,received_at,source_updated_at) AS known_at,model_allowed AS allowed,
    source_url AS locator,source_updated_at AS revised_at
    FROM research
  UNION ALL
  SELECT 'disclosure:'||receipt_no,'disclosure','disclosure:'||receipt_no,market,symbol,
    corp_name||' · '||report_name,
    corp_name||' '||report_name||' '||coalesce(severity,'')||' '||coalesce(category,'')||' '||remark,
    greatest(fetched_at,received_date::timestamp AT TIME ZONE 'Asia/Seoul'),true,receipt_no,NULL FROM disclosures
  UNION ALL
  SELECT 'financial:'||market||':'||symbol,'financial','financial:'||market||':'||symbol,
    market,symbol,symbol||' 재무제표',data::text,fetched_at,true,NULL,NULL
    FROM financial_snapshots WHERE data IS NOT NULL AND error IS NULL
  UNION ALL
  SELECT 'report:'||id,'report','report:'||id,NULL,NULL,title,body,as_of,true,NULL,NULL
    FROM reports WHERE analysis_status='ready'
  UNION ALL
  SELECT 'chat:'||id,'chat','chat:'||id,NULL,NULL,'질문: '||left(question,60),
    '질문: '||question||chr(10)||'답: '||answer,as_of,true,NULL,NULL
    FROM ax_searchable_chat WHERE status='answered'
) x;

-- Never expose stale or changed source text through a previous edition id.
CREATE OR REPLACE VIEW ontology_permitted_editions AS
SELECT e.*,s.title,s.body,s.locator,s.revised_at
FROM ontology_editions e JOIN ontology_sources s
  ON s.source_ref=e.source_ref AND s.document_key=e.document_key AND s.content_hash=e.content_hash
WHERE s.allowed AND e.revoked_at IS NULL AND NOT EXISTS (
  SELECT 1 FROM research r WHERE e.kind='news' AND s.source_ref LIKE 'news:SBH-%'
    AND r.id LIKE 'SBH-%' AND r.source_url=s.locator AND NOT r.model_allowed
);
