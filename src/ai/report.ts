import type { Pool } from '../db/pool.js';

export type PeriodTaskStats = {
  tasks: number;
  resolved: number;
  failed: number;
  attempts: number;
  retries: number;
  usd: number;
  unknownCost: number;
  p50Ms: number | null;
  p95Ms: number | null;
};

export type FailureCauseStat = {
  model: string;
  cause: string;
  attempts: number;
};

export type ModelRatingStat = {
  model: string;
  up: number;
  down: number;
};

export type TaskReport = {
  today: PeriodTaskStats;
  month: PeriodTaskStats;
  causes: FailureCauseStat[];
  ratings: ModelRatingStat[];
};

type TaskAggRow = {
  today_tasks: number;
  today_resolved: number;
  today_failed: number;
  today_p50: number | null;
  today_p95: number | null;
  month_tasks: number;
  month_resolved: number;
  month_failed: number;
  month_p50: number | null;
  month_p95: number | null;
};

type AttemptAggRow = {
  today_attempts: number;
  today_retries: number;
  today_usd: number;
  today_unknown: number;
  month_attempts: number;
  month_retries: number;
  month_usd: number;
  month_unknown: number;
};

/**
 * Resumen de tareas e intentos de IA para el panel de sistema:
 * día UTC actual, mes UTC actual y principales causas de fallo de los últimos 7 días.
 */
export async function taskReport(pool: Pool): Promise<TaskReport> {
  // Consultas separadas sobre ai_tasks y ai_attempts para no multiplicar filas al unirlas.
  const [tasksRes, attemptsRes, causesRes, ratingsRes] = await Promise.all([
    pool.query<TaskAggRow>(`
      WITH bounds AS (
        SELECT
          date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS day_start,
          (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' AS day_end,
          date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS month_start,
          (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC' AS month_end
      )
      SELECT
        count(*) FILTER (WHERE finished_at >= day_start AND finished_at < day_end)::int AS today_tasks,
        count(*) FILTER (WHERE finished_at >= day_start AND finished_at < day_end AND outcome = 'resolved')::int AS today_resolved,
        count(*) FILTER (WHERE finished_at >= day_start AND finished_at < day_end AND outcome = 'failed')::int AS today_failed,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE finished_at >= day_start AND finished_at < day_end))::float8 AS today_p50,
        (percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE finished_at >= day_start AND finished_at < day_end))::float8 AS today_p95,
        count(*)::int AS month_tasks,
        count(*) FILTER (WHERE outcome = 'resolved')::int AS month_resolved,
        count(*) FILTER (WHERE outcome = 'failed')::int AS month_failed,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms))::float8 AS month_p50,
        (percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms))::float8 AS month_p95
      FROM ai_tasks, bounds
      WHERE finished_at >= month_start AND finished_at < month_end
    `),
    pool.query<AttemptAggRow>(`
      WITH bounds AS (
        SELECT
          date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS day_start,
          (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' AS day_end,
          date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS month_start,
          (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC' AS month_end
      )
      SELECT
        count(*) FILTER (WHERE started_at >= day_start AND started_at < day_end)::int AS today_attempts,
        count(*) FILTER (WHERE started_at >= day_start AND started_at < day_end AND seq > 1)::int AS today_retries,
        COALESCE(sum(cost_usd) FILTER (WHERE started_at >= day_start AND started_at < day_end), 0)::float8 AS today_usd,
        count(*) FILTER (WHERE started_at >= day_start AND started_at < day_end AND cost_usd IS NULL)::int AS today_unknown,
        count(*)::int AS month_attempts,
        count(*) FILTER (WHERE seq > 1)::int AS month_retries,
        COALESCE(sum(cost_usd), 0)::float8 AS month_usd,
        count(*) FILTER (WHERE cost_usd IS NULL)::int AS month_unknown
      FROM ai_attempts, bounds
      WHERE started_at >= month_start AND started_at < month_end
    `),
    pool.query<FailureCauseStat>(`
      SELECT model, cause, count(*)::int AS attempts
      FROM ai_attempts
      WHERE outcome = 'failed' AND started_at >= now() - interval '7 days'
      GROUP BY model, cause
      ORDER BY attempts DESC, model, cause
      LIMIT 10
    `),
    pool.query<ModelRatingStat>(`
      WITH last_ok AS (
        SELECT DISTINCT ON (a.task_id) a.task_id, a.model
        FROM ai_attempts a
        JOIN ai_feedback f ON f.task_id = a.task_id
        WHERE a.outcome = 'ok'
          AND f.created_at >= now() - interval '30 days'
        ORDER BY a.task_id, a.seq DESC
      )
      SELECT
        last_ok.model,
        count(*) FILTER (WHERE f.rating = 'up')::int AS up,
        count(*) FILTER (WHERE f.rating = 'down')::int AS down
      FROM ai_feedback f
      JOIN last_ok ON last_ok.task_id = f.task_id
      WHERE f.created_at >= now() - interval '30 days'
      GROUP BY last_ok.model
      ORDER BY count(*) DESC, last_ok.model
    `),
  ]);

  const t = tasksRes.rows[0]!;
  const a = attemptsRes.rows[0]!;

  return {
    today: {
      tasks: t.today_tasks,
      resolved: t.today_resolved,
      failed: t.today_failed,
      attempts: a.today_attempts,
      retries: a.today_retries,
      usd: a.today_usd,
      unknownCost: a.today_unknown,
      p50Ms: t.today_p50,
      p95Ms: t.today_p95,
    },
    month: {
      tasks: t.month_tasks,
      resolved: t.month_resolved,
      failed: t.month_failed,
      attempts: a.month_attempts,
      retries: a.month_retries,
      usd: a.month_usd,
      unknownCost: a.month_unknown,
      p50Ms: t.month_p50,
      p95Ms: t.month_p95,
    },
    causes: causesRes.rows,
    ratings: ratingsRes.rows,
  };
}
