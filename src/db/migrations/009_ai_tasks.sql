-- Telemetría de IA por tarea e intento. Aditiva: ai_usage_daily conserva sus totales y no se
-- reconstruyen intentos anteriores. Sin prompts, respuestas ni textos de error.
CREATE TABLE ai_tasks (
  id uuid PRIMARY KEY,
  operation text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('resolved','failed')),
  cause text,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL,
  -- Tiempo activo: no incluye la espera entre reintentos de la cola.
  duration_ms integer NOT NULL,
  CHECK ((outcome = 'failed') = (cause IS NOT NULL))
);
CREATE INDEX ai_tasks_finished_idx ON ai_tasks (finished_at);

-- NULL en tokens o costo significa desconocido. Cero es un consumo informado de cero.
CREATE TABLE ai_attempts (
  task_id uuid NOT NULL REFERENCES ai_tasks(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  operation text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('ok','failed')),
  cause text,
  http_status smallint,
  started_at timestamptz NOT NULL,
  duration_ms integer NOT NULL,
  input_tokens bigint,
  output_tokens bigint,
  cost_usd numeric(14,9),
  PRIMARY KEY (task_id, seq),
  CHECK ((outcome = 'failed') = (cause IS NOT NULL))
);
CREATE INDEX ai_attempts_started_idx ON ai_attempts (started_at);
