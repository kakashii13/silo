// Autorización estricta para Finanzas Personales.
// Reutiliza la lógica fail-closed de src/compras/auth.ts.
// Permite FINANZAS_ENABLED / FINANZAS_OWNER_KEY propios o hereda de COMPRAS_*.
import { authorizeComprasIdentity, type ComprasAccessConfig, type ComprasAuthDecision } from '../compras/auth.js';
import type { AuthIdentity } from '../http/auth.js';

export type FinanzasAccessConfig = ComprasAccessConfig;
export type FinanzasAuthDecision = ComprasAuthDecision;

export function authorizeFinanzasIdentity(
  identity: AuthIdentity | undefined,
  cfg: FinanzasAccessConfig | undefined,
): FinanzasAuthDecision {
  const decision = authorizeComprasIdentity(identity, cfg);
  if (decision.ok) return decision;
  if (decision.status === 404) {
    return { ok: false, status: 404, error: 'Finanzas no está habilitado' };
  }
  return {
    ok: false,
    status: decision.status,
    error: decision.error.replaceAll('Compras', 'Finanzas'),
  };
}
