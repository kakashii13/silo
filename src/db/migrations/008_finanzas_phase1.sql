-- Fase 1 Finanzas: campos de ajustes personales explícitos (sin reclasificación automática)
-- e índices para separación de pendientes, cortes históricos y vinculación única de tickets de Compras.

ALTER TABLE finanzas.transactions
  ADD COLUMN IF NOT EXISTS rent_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS partner_split_applied BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS partner_split_fee_pct NUMERIC(5, 2)
    CHECK (partner_split_fee_pct IS NULL OR (partner_split_fee_pct >= 0 AND partner_split_fee_pct <= 100)),
  ADD COLUMN IF NOT EXISTS partner_split_share_pct NUMERIC(5, 2)
    CHECK (partner_split_share_pct IS NULL OR (partner_split_share_pct >= 0 AND partner_split_share_pct <= 100));

CREATE INDEX IF NOT EXISTS finanzas_transactions_owner_status_date_idx
  ON finanzas.transactions (owner, status, occurred_at DESC, id DESC);

CREATE UNIQUE INDEX IF NOT EXISTS finanzas_transactions_owner_ticket_uniq_idx
  ON finanzas.transactions (owner, compras_ticket_id)
  WHERE compras_ticket_id IS NOT NULL;
