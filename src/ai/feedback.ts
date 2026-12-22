import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from '../db/pool.js';

export const FEEDBACK_RATINGS = ['up', 'down'] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];

export const FEEDBACK_REASONS = ['incorrect', 'incomplete', 'sources', 'slow', 'style'] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

export const FEEDBACK_CHANNELS = ['web', 'telegram'] as const;
export type FeedbackChannel = (typeof FEEDBACK_CHANNELS)[number];

const ALLOWED_OPERATIONS = new Set(['answer', 'combined']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// ai_tasks se escribe en segundo plano: reintentos breves (< 1 s en total) para absorber esa demora.
const RETRY_DELAYS_MS = [50, 100, 200, 300] as const;

export type SaveFeedbackInput = {
  taskId: string;
  rating: FeedbackRating;
  reason?: FeedbackReason | null;
  channel: FeedbackChannel;
};

export type SaveFeedbackResult =
  | { ok: true; rating: FeedbackRating; reason: FeedbackReason | null }
  | { ok: false; error: 'not_found' | 'invalid_operation' | 'invalid_reason' };

export type DeleteFeedbackResult = { ok: true; deleted: boolean };

async function findTaskOperation(pool: Pool, taskId: string): Promise<string | null> {
  for (let i = 0; i <= RETRY_DELAYS_MS.length; i++) {
    const { rows } = await pool.query<{ operation: string }>('SELECT operation FROM ai_tasks WHERE id = $1', [taskId]);
    if (rows[0]) return rows[0].operation;
    const wait = RETRY_DELAYS_MS[i];
    if (wait === undefined) break;
    await delay(wait);
  }
  return null;
}

/** Guarda o reemplaza la valoración de una respuesta de IA. Al pasar a 'up' limpia el motivo. */
export async function saveFeedback(pool: Pool, input: SaveFeedbackInput): Promise<SaveFeedbackResult> {
  if (!UUID_RE.test(input.taskId)) return { ok: false, error: 'not_found' };
  if (!FEEDBACK_RATINGS.includes(input.rating)) return { ok: false, error: 'invalid_reason' };
  if (input.reason != null && !FEEDBACK_REASONS.includes(input.reason)) return { ok: false, error: 'invalid_reason' };
  if (input.rating === 'up' && input.reason != null) return { ok: false, error: 'invalid_reason' };

  const operation = await findTaskOperation(pool, input.taskId);
  if (!operation) return { ok: false, error: 'not_found' };
  if (!ALLOWED_OPERATIONS.has(operation)) return { ok: false, error: 'invalid_operation' };

  const effectiveReason: FeedbackReason | null = input.rating === 'up' ? null : (input.reason ?? null);
  try {
    const { rows } = await pool.query<{ rating: FeedbackRating; reason: FeedbackReason | null }>(
      `INSERT INTO ai_feedback (task_id, rating, reason, channel)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (task_id) DO UPDATE SET
         rating = excluded.rating,
         reason = excluded.reason,
         channel = excluded.channel,
         updated_at = now()
       RETURNING rating, reason`,
      [input.taskId, input.rating, effectiveReason, input.channel],
    );
    const saved = rows[0]!;
    return { ok: true, rating: saved.rating, reason: saved.reason };
  } catch (err) {
    // Carrera poco frecuente si la tarea se eliminó entre la lectura y el insert.
    if ((err as { code?: string }).code === '23503') return { ok: false, error: 'not_found' };
    throw err;
  }
}

/** Elimina la valoración de una tarea, si existe. */
export async function deleteFeedback(pool: Pool, taskId: string): Promise<DeleteFeedbackResult> {
  if (!UUID_RE.test(taskId)) return { ok: true, deleted: false };
  const res = await pool.query('DELETE FROM ai_feedback WHERE task_id = $1', [taskId]);
  return { ok: true, deleted: (res.rowCount ?? 0) > 0 };
}
