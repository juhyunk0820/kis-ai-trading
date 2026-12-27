-- Master records have no reliable effective date. The first observation bounds both clocks.
CREATE TABLE IF NOT EXISTS ontology_issuers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('DART','SEC')),
  external_id text NOT NULL, UNIQUE(provider,external_id)
);
CREATE TABLE IF NOT EXISTS ontology_listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid()
);
CREATE TABLE IF NOT EXISTS ontology_codes (
  listing_id uuid NOT NULL REFERENCES ontology_listings(id),
  market text NOT NULL CHECK(market IN ('KR','US')), symbol text NOT NULL, exchange text NOT NULL,
  known_from timestamptz NOT NULL, known_to timestamptz,
  valid_from timestamptz NOT NULL, valid_to timestamptz,
  name text NOT NULL, aliases text[] NOT NULL,
  issuer_id uuid REFERENCES ontology_issuers(id), issuer_name text,
  sector_code text, sector_name text, sector_scheme text,
  PRIMARY KEY (listing_id, known_from), CHECK(known_to IS NULL OR known_to>known_from),
  CHECK(valid_to IS NULL OR valid_to>valid_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS ontology_current_code ON ontology_codes(market,symbol) WHERE known_to IS NULL;
CREATE INDEX IF NOT EXISTS ontology_codes_history ON ontology_codes(market,symbol,known_from DESC);
CREATE INDEX IF NOT EXISTS ontology_codes_issuer ON ontology_codes(issuer_id) WHERE issuer_id IS NOT NULL;

-- One master snapshot for every relation. A discontinued code is not assumed to retain its identity.
CREATE OR REPLACE FUNCTION ontology_sync_identities() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  seen timestamptz;
  written integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(4172537) THEN RETURN 0; END IF;
  seen := clock_timestamp();
  WITH directory AS MATERIALIZED (
    SELECT i.market,i.symbol,i.exchange,i.name,
      array_remove(ARRAY[i.symbol,i.name,nullif(i.english_name,''),
        CASE WHEN i.market='KR' AND i.symbol='000660' AND i.name='SK하이닉스' THEN '하이닉스'
             WHEN i.market='US' AND i.symbol='AAPL' AND i.name='애플' THEN 'Apple'
             WHEN i.market='US' AND i.symbol='NVDA' AND i.name='엔비디아' THEN 'NVIDIA' END],NULL) aliases,
      CASE WHEN d.corp_code IS NOT NULL THEN 'DART' WHEN f.data->>'cik' IS NOT NULL THEN 'SEC' END provider,
      coalesce(d.corp_code,f.data->>'cik') external_id,
      CASE WHEN d.corp_code IS NOT NULL THEN d.name WHEN f.data->>'cik' IS NOT NULL THEN i.name END issuer_name,
      m.sector_large sector_code, s.name sector_name,
      CASE WHEN m.sector_large IS NOT NULL THEN 'KIS:'||i.exchange END sector_scheme
    FROM instruments i
    LEFT JOIN dart_corps d ON i.market='KR' AND d.stock_code=i.symbol AND d.corp_code ~ '^[0-9]{8}$'
    LEFT JOIN financial_snapshots f ON i.market='US' AND f.market=i.market AND f.symbol=i.symbol AND f.data->>'cik' ~ '^[0-9]{10}$'
    LEFT JOIN instrument_meta m ON i.market='KR' AND m.market=i.market AND m.symbol=i.symbol
    LEFT JOIN sector_codes s ON s.code=m.sector_large AND s.division=CASE i.exchange WHEN 'KOSDAQ' THEN '1' WHEN 'KOSPI' THEN '0' END
    WHERE i.active AND i.market IN ('KR','US')
  ), added AS (
    INSERT INTO ontology_issuers(provider,external_id)
    SELECT DISTINCT provider,external_id FROM directory WHERE external_id IS NOT NULL
    ON CONFLICT DO NOTHING RETURNING *
  ), incoming AS MATERIALIZED (
    SELECT d.*,u.id issuer_id FROM directory d
    LEFT JOIN (SELECT * FROM ontology_issuers UNION ALL SELECT * FROM added) u USING(provider,external_id)
  ), retire AS (
    UPDATE ontology_codes o SET known_to=seen, valid_to=seen
    WHERE known_to IS NULL AND NOT EXISTS (
      SELECT FROM incoming i WHERE (i.market,i.symbol)=(o.market,o.symbol)
       AND ROW(i.exchange,i.name,i.aliases,i.issuer_id,i.issuer_name,i.sector_code,i.sector_name,i.sector_scheme)
       IS NOT DISTINCT FROM ROW(o.exchange,o.name,o.aliases,o.issuer_id,o.issuer_name,o.sector_code,o.sector_name,o.sector_scheme)
    ) RETURNING *
  ), pending AS MATERIALIZED (
    SELECT i.*,CASE WHEN r.exchange=i.exchange AND
         ((r.issuer_id IS NOT NULL AND i.issuer_id=r.issuer_id) OR
          (r.issuer_id IS NULL AND r.name=i.name))
       THEN r.listing_id ELSE gen_random_uuid() END next_id
    FROM incoming i LEFT JOIN retire r USING(market,symbol)
    LEFT JOIN ontology_codes o ON o.market=i.market AND o.symbol=i.symbol AND o.known_to IS NULL
    WHERE r.listing_id IS NOT NULL OR o.listing_id IS NULL
  ), listed AS (
    INSERT INTO ontology_listings(id) SELECT next_id FROM pending ON CONFLICT DO NOTHING RETURNING id
  )
  INSERT INTO ontology_codes(listing_id,market,symbol,exchange,name,aliases,known_from,valid_from,
    issuer_id,issuer_name,sector_code,sector_name,sector_scheme)
    SELECT p.next_id,p.market,p.symbol,p.exchange,p.name,p.aliases,seen,seen,p.issuer_id,
      p.issuer_name,p.sector_code,p.sector_name,p.sector_scheme
    FROM pending p LEFT JOIN listed l ON p.next_id=l.id;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END $$;
