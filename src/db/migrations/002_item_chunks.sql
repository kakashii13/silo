-- Silo · Fase 2 · chunks para RAG profundo sobre PDFs, links y notas largas

CREATE TABLE IF NOT EXISTS item_chunks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id       UUID NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  attachment_id UUID REFERENCES attachments (id) ON DELETE CASCADE,
  chunk_index   INT NOT NULL,
  source_label  TEXT,
  content       TEXT NOT NULL,
  embedding     vector(768),
  search_tsv    tsvector GENERATED ALWAYS AS (
                  to_tsvector('spanish', coalesce(content, ''))
                ) STORED,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (item_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS item_chunks_item_idx ON item_chunks (item_id);
CREATE INDEX IF NOT EXISTS item_chunks_search_tsv_idx ON item_chunks USING GIN (search_tsv);
CREATE INDEX IF NOT EXISTS item_chunks_embedding_hnsw_idx ON item_chunks USING hnsw (embedding vector_cosine_ops);
