-- Reconciler evidence is private and revisioned separately from order dispatch
-- and owner attestations. Broker order/branch identifiers are never copied here.
CREATE TABLE IF NOT EXISTS kis_accounting_evidence (
  scope uuid NOT NULL REFERENCES ontology_scope(id),
  mode text NOT NULL CHECK(mode IN ('paper','live')),
  market text NOT NULL CHECK(market IN ('KR','US')),
  day date NOT NULL,
  source text NOT NULL CHECK(source IN ('kr_balance','us_balance','present_currency','present_total',
    'execution','execution_total','execution_range','execution_scan','kr_ledger','us_ledger')),
  tr_id text NOT NULL CHECK(tr_id ~ '^[A-Z0-9]{8,12}$'),
  item_key text NOT NULL CHECK(item_key ~ '^(summary|USD|NASD|NYSE|AMEX|[a-f0-9]{64})$'),
  revision integer NOT NULL CHECK(revision>0),
  observed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  valuation_at timestamptz REFERENCES valuations(as_of),
  facts jsonb NOT NULL CHECK(jsonb_typeof(facts)='object'),
  PRIMARY KEY(scope,mode,market,day,source,item_key,revision),
  CHECK((source IN ('kr_balance','us_balance','present_currency','present_total'))=(valuation_at IS NOT NULL)),
  CHECK(valuation_at IS NULL OR day=(valuation_at AT TIME ZONE 'Asia/Seoul')::date),
  CHECK(source NOT IN ('kr_ledger','us_ledger') OR mode='live')
);
CREATE INDEX IF NOT EXISTS kis_accounting_as_of ON kis_accounting_evidence(scope,mode,day,recorded_at);
CREATE OR REPLACE FUNCTION keep_kis_accounting_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Append a corrected KIS accounting observation instead';
END $$;
CREATE OR REPLACE TRIGGER protect_kis_accounting_evidence
  BEFORE UPDATE OR DELETE ON kis_accounting_evidence
  FOR EACH ROW EXECUTE FUNCTION keep_kis_accounting_evidence();
