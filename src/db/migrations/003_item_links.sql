-- Silo · Fase 2 · vínculos explícitos entre ítems (grafo de conocimiento)

CREATE TABLE IF NOT EXISTS item_links (
  source_id  UUID NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  target_id  UUID NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  relation   TEXT NOT NULL DEFAULT 'related'
             CHECK (relation IN ('related', 'blocks', 'derived_from', 'part_of')),
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, target_id),
  CHECK (source_id <> target_id)
);

CREATE INDEX IF NOT EXISTS item_links_target_idx ON item_links (target_id);
