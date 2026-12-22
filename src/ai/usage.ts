import { withTransaction, type Pool } from '../db/pool.js';
import type { Hold } from './budget.js';
import { classifyAiError, errorChain, type AiErrorCause } from './errors.js';

type Usage = { inputTokens?: number | undefined; outputTokens?: number | undefined; tokens?: number | undefined };
type Call = { provider: string; model: string; operation: string };
export type Attempt = Call & {
  startedAt: Date;
  durationMs: number;
  cause: AiErrorCause | null;
  httpStatus: number | null;
  /** null = el proveedor no informó el consumo; 0 = informó cero. */
  inputTokens: number | null;
  outputTokens: number | null;
};
/** Una ejecución de una tarea, con sus intentos en orden. `cause` null = resuelta. */
export type TaskRun = {
  id: string; operation: string; startedAt: Date; durationMs: number; cause: AiErrorCause | null; attempts: Attempt[];
};
/** Ninguno de los métodos lanza ni demora la respuesta de IA. */
export type Recorder = { run(run: TaskRun): void; reject(taskId: string): void };
export type Measure = <T extends { usage?: Usage | undefined }>(call: Call, fn: () => PromiseLike<T>, hold?: Hold) => Promise<T>;

function tokensOf(usage: Usage | undefined): Pick<Attempt, 'inputTokens' | 'outputTokens'> {
  const known = (n: number | undefined) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : null);
  // Los embeddings informan un único total, sin tokens de salida.
  if (usage?.tokens !== undefined) return { inputTokens: known(usage.tokens), outputTokens: known(usage.tokens) === null ? null : 0 };
  return { inputTokens: known(usage?.inputTokens), outputTokens: known(usage?.outputTokens) };
}

/** Ejecuta una tarea y registra su resultado. `fail` la marca fallida cuando el resultado no sirve aunque no haya error. */
export async function runTask<T>(
  record: Recorder | undefined,
  task: { id: string; operation: string },
  fn: (ctx: { measure: Measure; fail: (cause: AiErrorCause) => void }) => Promise<T>,
): Promise<T> {
  const attempts: Attempt[] = [];
  const startedAt = new Date();
  const start = performance.now();
  let cause: AiErrorCause | null = null;

  const measure: Measure = async (call, run, hold) => {
    const at = new Date();
    const t0 = performance.now();
    const done = (usage: Usage | undefined, error: Pick<Attempt, 'cause' | 'httpStatus'>) => {
      const attempt = { ...call, startedAt: at, durationMs: Math.round(performance.now() - t0), ...error, ...tokensOf(usage) };
      attempts.push(attempt);
      hold?.settle(attempt);
    };
    try {
      const result = await run();
      done(result.usage, { cause: null, httpStatus: null });
      return result;
    } catch (err) {
      // Una salida inválida también consume: el SDK adjunta el consumo al error.
      const usage = errorChain(err).map((e) => (e as { usage?: Usage }).usage).find((u) => u && typeof u === 'object');
      done(usage, classifyAiError(err));
      throw err;
    }
  };

  try {
    return await fn({ measure, fail: (c) => { cause = c; } });
  } catch (err) {
    cause = classifyAiError(err).cause;
    throw err;
  } finally {
    record?.run({ ...task, startedAt, durationMs: Math.round(performance.now() - start), cause, attempts });
  }
}

/** Escribe en orden y en segundo plano: un rechazo nunca se adelanta al intento que corrige. */
export function createRecorder(pool: Pool, onError: () => void): Recorder & { flush(): Promise<void> } {
  let tail: Promise<void> = Promise.resolve();
  const push = (write: () => Promise<void>) => { tail = tail.then(write).catch(onError); };
  return {
    run: (run) => push(() => saveRun(pool, run)),
    reject: (taskId) => push(() => rejectLastAttempt(pool, taskId)),
    flush: () => tail,
  };
}

/** Guarda tarea, intentos y totales diarios juntos. Repetir el id agrega intentos a la misma tarea. */
export async function saveRun(pool: Pool, run: TaskRun): Promise<void> {
  await withTransaction(pool, async (db) => {
    // El upsert bloquea la fila y serializa la numeración de intentos.
    await db.query(`INSERT INTO ai_tasks AS t (id,operation,outcome,cause,started_at,finished_at,duration_ms)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (id) DO UPDATE SET outcome=excluded.outcome, cause=excluded.cause,
        finished_at=excluded.finished_at, duration_ms=t.duration_ms+excluded.duration_ms`,
      [run.id, run.operation, run.cause ? 'failed' : 'resolved', run.cause, run.startedAt,
        new Date(run.startedAt.getTime() + run.durationMs), run.durationMs]);
    const { rows } = await db.query<{ last: number }>('SELECT COALESCE(max(seq),0)::int AS last FROM ai_attempts WHERE task_id=$1', [run.id]);
    let seq = rows[0]!.last;
    for (const a of run.attempts) {
      await db.query(`INSERT INTO ai_attempts
        (task_id,seq,provider,model,operation,outcome,cause,http_status,started_at,duration_ms,input_tokens,output_tokens,cost_usd)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [run.id, ++seq, a.provider, a.model, a.operation, a.cause ? 'failed' : 'ok', a.cause, a.httpStatus,
          a.startedAt, a.durationMs, a.inputTokens, a.outputTokens, costOf(a)]);
    }
    // Orden fijo para que dos tareas simultáneas no se bloqueen entre sí.
    const key = (a: Attempt) => [a.provider, a.model, a.operation].join('\n');
    for (const a of [...run.attempts].sort((x, y) => (key(x) < key(y) ? -1 : 1))) {
      await db.query(`INSERT INTO ai_usage_daily AS a
        (provider,model,operation,calls,errors,input_tokens,output_tokens,missing)
        VALUES ($1,$2,$3,1,$4,$5,$6,$7)
        ON CONFLICT (day,provider,model,operation) DO UPDATE SET
          calls=a.calls+1, errors=a.errors+excluded.errors, input_tokens=a.input_tokens+excluded.input_tokens,
          output_tokens=a.output_tokens+excluded.output_tokens, missing=a.missing+excluded.missing`,
        [a.provider, a.model, a.operation, Number(!!a.cause), a.inputTokens ?? 0, a.outputTokens ?? 0,
          Number(a.inputTokens === null || a.outputTokens === null)]);
    }
  });
}

/** Los totales diarios no cambian: siguen contando solo errores del proveedor o del esquema. */
async function rejectLastAttempt(pool: Pool, taskId: string): Promise<void> {
  await pool.query(`WITH task AS (
      UPDATE ai_tasks SET outcome='failed', cause='invalid_output' WHERE id=$1 RETURNING id
    ) UPDATE ai_attempts SET outcome='failed', cause='invalid_output'
      WHERE task_id=(SELECT id FROM task) AND seq=(SELECT max(seq) FROM ai_attempts WHERE task_id=$1)`, [taskId]);
}

// USD por millón de tokens de entrada/salida. Referencias y supuestos en docs/SISTEMA.md.
const rates = new Map<string, [number,number]>([
  ['gemini-3.5-flash',[1.5,9]], ['gemini-3.5-flash-lite',[0.30,2.50]], ['gemini-3.1-flash-lite',[0.25,1.50]], ['gemini-embedding-001',[0.15,0]],
]);

/** Costo estimado del intento, o null si falta el consumo o la tarifa. */
export function costOf(a: Attempt): number | null {
  return a.inputTokens === null || a.outputTokens === null ? null : priceOf(a, a.inputTokens, a.outputTokens);
}

/** USD de un consumo dado, o null si el modelo no tiene tarifa registrada. */
export function priceOf(call: { provider: string; model: string }, input: number, output: number): number | null {
  const rate = call.provider === 'gemini' ? rates.get(call.model) : undefined;
  return rate ? (input * rate[0] + output * rate[1]) / 1e6 : null;
}

export async function usageReport(pool: Pool) {
  const {rows} = await pool.query<{provider:string;model:string;operation:string;calls:number;errors:number;input:number;output:number;unknown:number}>(
    `SELECT provider,model,operation,sum(calls)::float8 calls,sum(errors)::float8 errors,
     sum(input_tokens)::float8 input,sum(output_tokens)::float8 output,sum(missing)::float8 AS "unknown"
     FROM ai_usage_daily WHERE day BETWEEN (now() AT TIME ZONE 'UTC')::date - 29 AND (now() AT TIME ZONE 'UTC')::date
     GROUP BY provider,model,operation ORDER BY calls DESC,model,operation`);
  return rows.map(({provider,...r}) => {
    return {...r, usd: r.unknown ? null : priceOf({provider,model:r.model},r.input,r.output)};
  });
}
