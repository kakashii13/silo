// Límite mensual de gasto en IA: aparta el peor costo antes de cada llamada y lo concilia después.
import { randomUUID } from 'node:crypto';
import { withTransaction, type Pool, type PoolClient } from '../db/pool.js';
import { AiBudgetError } from './errors.js';
import { costOf, priceOf, type Attempt } from './usage.js';

export type Estimate = { inputTokens: number; maxOutputTokens: number };
export type Hold = { settle(attempt: Attempt): void };
export type Budget = {
  /** Lanza AiBudgetError si la llamada podría superar el límite o si no se puede acotar su costo. */
  reserve(call: { provider: string; model: string }, estimate: Estimate): Promise<Hold>;
};
export type BudgetAlert = { kind: 'threshold' | 'refused'; usedUsd: number; limitUsd: number };

const ALERT_RATIO = 0.8;
/** Una reserva más vieja quedó de un proceso caído: ninguna llamada dura tanto. */
const HOLD_TTL_MINUTES = 15;
/** Supuesto para acotar cuánto pudo generar una llamada que se cortó sin informar consumo. */
const OUTPUT_TOKENS_PER_SECOND = 250;

/** Cota superior de tokens de un texto: un token ocupa al menos un byte. */
export const textTokens = (text: string) => Buffer.byteLength(text, 'utf8');

/** Estimación holgada para archivos. No es una cota exacta: el proveedor cuenta al procesarlos. */
export function fileTokens(file: { data: Uint8Array; mediaType: string }): number {
  const bytes = file.data.byteLength;
  if (file.mediaType.startsWith('image/')) return 2_500;
  // 32 tokens por segundo: desde 6 kbps en notas de voz (opus) y 32 kbps en el resto.
  if (file.mediaType.startsWith('audio/')) return Math.ceil(bytes / (/ogg|opus/.test(file.mediaType) ? 23 : 125)) + 100;
  return Math.ceil(bytes / 25) + 2_500;
}

const MONTH = "date_trunc('month', now() AT TIME ZONE 'UTC')::date";

export function createBudget(pool: Pool, opts: {
  limitUsd: number;
  /** Sin receptor no se marca el aviso como dado: queda para el proceso que sí puede enviarlo. */
  onAlert?: (alert: BudgetAlert) => void;
  onError?: () => void;
}): Budget & { flush(): Promise<void> } {
  const { limitUsd } = opts;
  const pending = new Set<Promise<void>>();

  async function settle(id: string, estimate: Estimate, a: Attempt): Promise<void> {
    const known = costOf(a);
    // Google no cobra los pedidos rechazados con 4xx o 5xx.
    const unbilled = known === null && a.httpStatus !== null;
    const worst = priceOf(a, estimate.inputTokens, Math.min(estimate.maxOutputTokens, Math.ceil((a.durationMs / 1000) * OUTPUT_TOKENS_PER_SECOND))) ?? 0;
    const alert = await withTransaction(pool, async (db) => {
      const { rows } = await db.query<{ month: string }>('DELETE FROM ai_budget_holds WHERE id=$1 RETURNING month::text AS month', [id]);
      if (!rows[0]) return null; // venció y ya se cargó completa
      const month = rows[0].month;
      const used = await db.query<{ used: number }>(`UPDATE ai_budget_months SET spent_usd=spent_usd+$2, uncertain_usd=uncertain_usd+$3
        WHERE month=$1 RETURNING (spent_usd+uncertain_usd)::float8 AS used`,
        [month, known ?? 0, known === null && !unbilled ? worst : 0]);
      const usedUsd = used.rows[0]!.used;
      if (!opts.onAlert || usedUsd < limitUsd * ALERT_RATIO) return null;
      const first = await db.query('UPDATE ai_budget_months SET alerted_at=now() WHERE month=$1 AND alerted_at IS NULL', [month]);
      return first.rowCount ? { kind: 'threshold' as const, usedUsd, limitUsd } : null;
    });
    if (alert) opts.onAlert?.(alert);
  }

  return {
    async reserve(call, estimate) {
      const usd = priceOf(call, estimate.inputTokens, estimate.maxOutputTokens);
      if (usd === null) throw new AiBudgetError(`No hay tarifa registrada para ${call.model}: con límite de gasto no se puede usar`);
      const id = randomUUID();
      const result = await withTransaction(pool, async (db) => {
        const month = await openMonth(db);
        // Bloquear la fila del mes serializa las reservas simultáneas.
        const { rows } = await db.query<{ used: number }>(
          'SELECT (spent_usd+uncertain_usd)::float8 AS used FROM ai_budget_months WHERE month=$1 FOR UPDATE', [month]);
        const expired = await db.query<{ usd: number }>(
          `DELETE FROM ai_budget_holds WHERE month=$1 AND created_at < now() - make_interval(mins => $2) RETURNING usd::float8 AS usd`,
          [month, HOLD_TTL_MINUTES]);
        const lost = expired.rows.reduce((n, r) => n + r.usd, 0);
        if (lost) await db.query('UPDATE ai_budget_months SET uncertain_usd=uncertain_usd+$2 WHERE month=$1', [month, lost]);
        const held = await db.query<{ usd: number }>('SELECT COALESCE(sum(usd),0)::float8 AS usd FROM ai_budget_holds WHERE month=$1', [month]);
        const usedUsd = rows[0]!.used + lost;
        if (usedUsd + held.rows[0]!.usd + usd > limitUsd) {
          const first = opts.onAlert && await db.query('UPDATE ai_budget_months SET refused_at=now() WHERE month=$1 AND refused_at IS NULL', [month]);
          return { ok: false, first: !!first?.rowCount, usedUsd };
        }
        await db.query('INSERT INTO ai_budget_holds (id,month,usd) VALUES ($1,$2,$3)', [id, month, usd]);
        return { ok: true, first: false, usedUsd };
      });
      if (!result.ok) {
        if (result.first) opts.onAlert?.({ kind: 'refused', usedUsd: result.usedUsd, limitUsd });
        throw new AiBudgetError('La llamada podría superar el límite mensual de IA');
      }
      return {
        settle(attempt) {
          const p: Promise<void> = settle(id, estimate, attempt).catch(() => opts.onError?.()).finally(() => pending.delete(p));
          pending.add(p);
        },
      };
    },
    async flush() {
      await Promise.all(pending);
    },
  };
}

/** Abre el mes con lo ya consumido según los totales diarios, para no empezar de cero si se activa a mitad de mes. */
async function openMonth(db: PoolClient): Promise<string> {
  const { rows } = await db.query<{ month: string; open: boolean }>(
    `SELECT ${MONTH}::text AS month, EXISTS (SELECT 1 FROM ai_budget_months WHERE month=${MONTH}) AS open`);
  const { month, open } = rows[0]!;
  if (!open) {
    const usage = await db.query<{ provider: string; model: string; input: number; output: number }>(
      `SELECT provider, model, sum(input_tokens)::float8 AS input, sum(output_tokens)::float8 AS output
       FROM ai_usage_daily WHERE day >= $1 GROUP BY provider, model`, [month]);
    const spent = usage.rows.reduce((n, r) => n + (priceOf(r, r.input, r.output) ?? 0), 0);
    await db.query('INSERT INTO ai_budget_months (month,spent_usd) VALUES ($1,$2) ON CONFLICT DO NOTHING', [month, spent]);
  }
  return month;
}

export async function budgetReport(pool: Pool, limitUsd: number | undefined) {
  if (!limitUsd) return null;
  const { rows } = await pool.query<{ spent: number; uncertain: number; held: number; refused: boolean }>(
    `SELECT spent_usd::float8 AS spent, uncertain_usd::float8 AS uncertain, refused_at IS NOT NULL AS refused,
       (SELECT COALESCE(sum(usd),0)::float8 FROM ai_budget_holds h WHERE h.month=m.month) AS held
     FROM ai_budget_months m WHERE month=${MONTH}`);
  return { limitUsd, ...(rows[0] ?? { spent: 0, uncertain: 0, held: 0, refused: false }) };
}
