-- 지식 저장소(RAG). 앱 안의 글(보고서, 허용된 뉴스, 공시, 매매 일지, 지난 AX 대화)을 조각으로 나눠
-- 글자 두 개 묶음(bigram) 검색어와, pgvector가 있으면 임베딩(text-embedding-3-small, 1536차원)으로 찾는다.
-- known_at = 앱이 그 글을 알게 된 시각. 과거 시점 판단은 known_at <= 그 시점인 조각만 본다(미래 정보 차단).
CREATE TABLE IF NOT EXISTS kb_docs (
  id text PRIMARY KEY CHECK(id ~ '^[a-z]+:[^\s]{1,160}$'),
  kind text NOT NULL CHECK(kind IN ('report','news','disclosure','journal','chat')),
  title text NOT NULL,
  market text,
  symbol text,
  known_at timestamptz NOT NULL,
  hash text NOT NULL,
  indexed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kb_docs_known ON kb_docs(known_at DESC);
CREATE TABLE IF NOT EXISTS kb_chunks (
  id bigserial PRIMARY KEY,
  doc_id text NOT NULL REFERENCES kb_docs(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  body text NOT NULL,
  terms tsvector NOT NULL,
  embedded_at timestamptz,
  UNIQUE(doc_id, seq)
);
CREATE INDEX IF NOT EXISTS kb_chunks_terms ON kb_chunks USING gin(terms);
CREATE INDEX IF NOT EXISTS kb_chunks_unembedded ON kb_chunks(id) WHERE embedded_at IS NULL;
-- pgvector is optional: the official postgres image has no vector extension. With it (compose db image
-- pgvector/pgvector:pg17), chunks get an embedding column and an HNSW index; without it, search is keyword only.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    BEGIN
      CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
    EXCEPTION WHEN unique_violation OR duplicate_object OR insufficient_privilege THEN
      NULL;
    END;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    EXECUTE 'ALTER TABLE kb_chunks ADD COLUMN IF NOT EXISTS embedding public.vector(1536)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS kb_chunks_embedding ON kb_chunks USING hnsw (embedding public.vector_cosine_ops)';
  END IF;
END $$;
