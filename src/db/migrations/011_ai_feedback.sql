-- Valoración por respuesta de IA (sin texto libre, preguntas ni respuestas).
CREATE TABLE ai_feedback (
  task_id uuid PRIMARY KEY REFERENCES ai_tasks(id) ON DELETE CASCADE,
  rating text NOT NULL CHECK (rating IN ('up', 'down')),
  reason text NULL CHECK (reason IN ('incorrect', 'incomplete', 'sources', 'slow', 'style')),
  channel text NOT NULL CHECK (channel IN ('web', 'telegram')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reason IS NULL OR rating = 'down')
);
CREATE INDEX ai_feedback_created_idx ON ai_feedback (created_at);
