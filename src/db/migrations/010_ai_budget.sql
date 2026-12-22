-- Límite mensual de gasto en IA. Aditiva: sin AI_MONTHLY_BUDGET_USD estas tablas quedan vacías.
CREATE TABLE ai_budget_months (
  month date PRIMARY KEY, -- primer día del mes UTC
  spent_usd numeric(14,9) NOT NULL DEFAULT 0,
  -- Llamadas sin consumo informado (por ejemplo, timeouts): se cargan por estimación.
  uncertain_usd numeric(14,9) NOT NULL DEFAULT 0,
  alerted_at timestamptz,
  refused_at timestamptz
);

-- Saldo apartado para llamadas en curso.
CREATE TABLE ai_budget_holds (
  id uuid PRIMARY KEY,
  month date NOT NULL REFERENCES ai_budget_months(month) ON DELETE CASCADE,
  usd numeric(14,9) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_budget_holds_month_idx ON ai_budget_holds (month);
