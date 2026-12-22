-- Origen de los encargos y pedidos sin ámbito. Aditiva: el código anterior sigue funcionando sobre esta base.
ALTER TABLE encargos
  ADD COLUMN origin_channel text CHECK (origin_channel IN ('telegram', 'web')),
  ADD COLUMN origin_key text,
  ADD CONSTRAINT encargos_origin_check CHECK ((origin_channel IS NULL) = (origin_key IS NULL));
-- Sin el ámbito: el mismo mensaje no puede crear uno personal y otro de trabajo.
CREATE UNIQUE INDEX encargos_origin_idx ON encargos (owner, origin_channel, origin_key) WHERE origin_key IS NOT NULL;

CREATE TABLE encargo_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner text NOT NULL, -- perfil opaco (hash), nunca el correo
  origin_channel text NOT NULL CHECK (origin_channel IN ('telegram', 'web')),
  origin_key text NOT NULL,
  -- El texto solo existe mientras se espera el ámbito. Después queda la fila para reconocer una reentrega.
  goal text,
  constraints jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'discarded', 'expired')),
  expires_at timestamptz NOT NULL,
  -- Si se borra el encargo, el borrador queda resuelto y sin referencia: una reentrega no lo vuelve a crear.
  encargo_id uuid REFERENCES encargos(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner, origin_channel, origin_key),
  CHECK ((status = 'open') = (goal IS NOT NULL)),
  CHECK ((status = 'open') = (constraints IS NOT NULL)),
  CHECK (encargo_id IS NULL OR status = 'resolved')
);
CREATE INDEX encargo_drafts_expiry_idx ON encargo_drafts (expires_at) WHERE status = 'open';
CREATE INDEX encargo_drafts_encargo_idx ON encargo_drafts (encargo_id) WHERE encargo_id IS NOT NULL;
