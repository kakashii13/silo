-- Encargos: trabajo delegado con pasos persistentes. Aditiva: no toca tablas existentes.
CREATE TABLE encargos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner text NOT NULL, -- perfil opaco (hash), nunca el correo
  area text NOT NULL CHECK (area IN ('personal', 'work')),
  kind text NOT NULL,
  title text NOT NULL,
  goal text NOT NULL,
  constraints jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'waiting', 'verifying', 'done', 'blocked', 'failed', 'cancelled')),
  note text,
  question text,
  answers jsonb NOT NULL DEFAULT '[]'::jsonb,
  result jsonb,
  revision int NOT NULL DEFAULT 1,
  -- Reserva del trabajador. Toda escritura del motor exige conservar el token.
  lease_token uuid,
  lease_until timestamptz,
  -- Caídas seguidas sin completar un paso: corta un encargo que tumba el proceso.
  crashes int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status IN ('running', 'verifying')) = (lease_token IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((status = 'waiting') = (question IS NOT NULL)),
  CHECK ((status = 'done') = (result IS NOT NULL))
);
CREATE INDEX encargos_list_idx ON encargos (owner, area, created_at DESC);
CREATE INDEX encargos_queue_idx ON encargos (updated_at) WHERE status IN ('pending', 'running', 'verifying');

CREATE TABLE encargo_steps (
  encargo_id uuid NOT NULL REFERENCES encargos(id) ON DELETE CASCADE,
  seq int NOT NULL,
  key text NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  detail text,
  output jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  PRIMARY KEY (encargo_id, key),
  UNIQUE (encargo_id, seq)
);

CREATE TABLE encargo_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  encargo_id uuid NOT NULL REFERENCES encargos(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  type text NOT NULL,
  text text NOT NULL
);
CREATE INDEX encargo_events_encargo_idx ON encargo_events (encargo_id, id);
