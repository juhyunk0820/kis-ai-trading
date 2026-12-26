ALTER TABLE valuations ADD COLUMN IF NOT EXISTS account_details jsonb;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS tick_no bigint NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='quotes'::regclass
             AND conname='quotes_pkey' AND cardinality(conkey)=3) THEN
    ALTER TABLE quotes DROP CONSTRAINT quotes_pkey;
    ALTER TABLE quotes ADD PRIMARY KEY(market,symbol,as_of,tick_no);
  END IF;
  IF to_regclass('latest_quotes') IS NULL THEN
    CREATE TABLE latest_quotes (
      market text NOT NULL,symbol text NOT NULL,name text NOT NULL,price numeric NOT NULL,
      currency text NOT NULL,quality text NOT NULL,as_of timestamptz NOT NULL,source_time timestamptz,
      tick_no bigint NOT NULL DEFAULT 0,PRIMARY KEY(market,symbol)
    );
    INSERT INTO latest_quotes(market,symbol,name,price,currency,quality,as_of,source_time,tick_no)
      SELECT DISTINCT ON(market,symbol) market,symbol,name,price,currency,quality,as_of,source_time,tick_no
      FROM quotes ORDER BY market,symbol,coalesce(source_time,as_of) DESC,as_of DESC,tick_no DESC;
  END IF;
END $$;
CREATE OR REPLACE FUNCTION project_inserted_quotes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO latest_quotes(market,symbol,name,price,currency,quality,as_of,source_time,tick_no)
    SELECT DISTINCT ON(market,symbol) market,symbol,name,price,currency,quality,as_of,source_time,tick_no
    FROM inserted_quotes ORDER BY market,symbol,coalesce(source_time,as_of) DESC,as_of DESC,tick_no DESC
    ON CONFLICT(market,symbol) DO UPDATE SET name=excluded.name,price=excluded.price,currency=excluded.currency,
      quality=excluded.quality,as_of=excluded.as_of,source_time=excluded.source_time,tick_no=excluded.tick_no
      WHERE (coalesce(excluded.source_time,excluded.as_of),excluded.as_of,excluded.tick_no) >
        (coalesce(latest_quotes.source_time,latest_quotes.as_of),latest_quotes.as_of,latest_quotes.tick_no);
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER project_quotes_after_insert AFTER INSERT ON quotes
  REFERENCING NEW TABLE AS inserted_quotes FOR EACH STATEMENT EXECUTE FUNCTION project_inserted_quotes();
-- Streamed index events and REST snapshots share a price, source day and change per tick.
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS source_day date;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS daily_change_pct numeric;
-- A full session of streamed index ticks can precede the first eligible
-- closing snapshot. Keep the historical close lookup off that hot path.
CREATE INDEX IF NOT EXISTS quotes_index_snapshots ON quotes(market,symbol,as_of DESC,tick_no DESC)
  WHERE currency='POINT' AND price>0 AND quality LIKE '지수 조회%';
