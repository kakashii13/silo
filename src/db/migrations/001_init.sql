-- Silo · Fase 1 · esquema inicial (idempotente)

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto; -- gen_random_uuid() (nativo en PG13+, por si acaso)

-- ---------------------------------------------------------------------------
-- Capturas crudas: todo lo que llega, tal cual, antes de procesar
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS raw_captures (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source               TEXT NOT NULL DEFAULT 'telegram',
  external_message_ids TEXT[] NOT NULL DEFAULT '{}',
  raw_text             TEXT,
  forwarded_meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'processing', 'processed', 'failed')),
  error_message        TEXT,
  retry_count          INT NOT NULL DEFAULT 0,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS raw_captures_status_idx ON raw_captures (status, created_at);

-- ---------------------------------------------------------------------------
-- Proyectos
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS projects (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope       TEXT NOT NULL CHECK (scope IN ('work', 'personal')),
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  description TEXT,
  aliases     TEXT[] NOT NULL DEFAULT '{}',
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Ítems atómicos (tareas, recordatorios, ideas, notas, docs)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS items (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id              UUID REFERENCES raw_captures (id) ON DELETE SET NULL,
  scope                   TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('work', 'personal')),
  kind                    TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('task', 'reminder', 'idea', 'note', 'doc')),
  status                  TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'archived', 'needs_review')),
  title                   TEXT NOT NULL,
  summary                 TEXT,
  body_md                 TEXT,
  project_id              UUID REFERENCES projects (id) ON DELETE SET NULL,
  tags                    TEXT[] NOT NULL DEFAULT '{}',
  people                  TEXT[] NOT NULL DEFAULT '{}',
  priority                TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  due_at                  TIMESTAMPTZ,
  remind_at               TIMESTAMPTZ,
  confidence              REAL,
  telegram_chat_id        BIGINT,
  telegram_receipt_msg_id BIGINT,
  embedding               vector(768),
  search_tsv              tsvector GENERATED ALWAYS AS (
                            setweight(to_tsvector('spanish', coalesce(title, '')), 'A') ||
                            setweight(to_tsvector('spanish', coalesce(summary, '')), 'B') ||
                            setweight(to_tsvector('spanish', coalesce(body_md, '')), 'C')
                          ) STORED,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS items_search_tsv_idx ON items USING GIN (search_tsv);
CREATE INDEX IF NOT EXISTS items_embedding_hnsw_idx ON items USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS items_scope_status_idx ON items (scope, status);
CREATE INDEX IF NOT EXISTS items_due_at_idx ON items (due_at);
CREATE INDEX IF NOT EXISTS items_receipt_idx ON items (telegram_receipt_msg_id);
CREATE INDEX IF NOT EXISTS items_capture_idx ON items (capture_id);

-- ---------------------------------------------------------------------------
-- Adjuntos (audio, imágenes, PDFs, links, archivos)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attachments (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id        UUID NOT NULL REFERENCES raw_captures (id) ON DELETE CASCADE,
  item_id           UUID REFERENCES items (id) ON DELETE SET NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('audio', 'image', 'pdf', 'link', 'file')),
  storage_path      TEXT,
  source_url        TEXT,
  mime_type         TEXT,
  original_filename TEXT,
  extracted_text    TEXT,
  metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attachments_capture_idx ON attachments (capture_id);
CREATE INDEX IF NOT EXISTS attachments_item_idx ON attachments (item_id);

-- ---------------------------------------------------------------------------
-- Recordatorios
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reminders (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id      UUID NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  trigger_at   TIMESTAMPTZ NOT NULL,
  status       TEXT NOT NULL DEFAULT 'scheduled'
               CHECK (status IN ('scheduled', 'sent', 'snoozed', 'done', 'cancelled')),
  attempts     INT NOT NULL DEFAULT 0,
  last_sent_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reminders_status_trigger_idx ON reminders (status, trigger_at);
CREATE INDEX IF NOT EXISTS reminders_item_idx ON reminders (item_id);

-- ---------------------------------------------------------------------------
-- Correcciones del usuario (aprendizaje few-shot)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS corrections (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id     UUID NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  raw_snippet TEXT,
  field       TEXT NOT NULL,
  old_value   TEXT,
  new_value   TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS corrections_created_idx ON corrections (created_at DESC);

-- ---------------------------------------------------------------------------
-- Ajustes persistentes (ej. muted_until de /silencio)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
