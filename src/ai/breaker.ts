// Suspende por un rato los modelos que fallan seguido, para no esperar su timeout en cada consulta.
import { classifyAiError, type AiErrorCause } from './errors.js';

const FAILURES_TO_SUSPEND = 3;
/** Silo hace pocas llamadas por día: una pausa de minutos vencería antes de la consulta siguiente. */
const FIRST_PAUSE_MS = 30 * 60_000;
const MAX_PAUSE_MS = 6 * 60 * 60_000;
/** Solo fallas atribuibles al modelo. Una caída de red o un pedido inválido no hablan de él. */
const COUNTED: ReadonlySet<AiErrorCause> = new Set(['timeout', 'rate_limit', 'server', 'model_not_found']);

export type ModelBreaker = {
  /** Modelos disponibles en su orden. Si están todos suspendidos los devuelve todos: mejor intentar que no responder. */
  available<T extends { name: string }>(models: ReadonlyArray<T>): ReadonlyArray<T>;
  succeeded(model: string): void;
  /** Devuelve los ms de suspensión si esta falla la provocó. */
  failed(model: string, err: unknown): number | null;
};

/** Estado en memoria: un reinicio vuelve a probar todos los modelos. */
export function createModelBreaker(now: () => number = Date.now): ModelBreaker {
  const state = new Map<string, { failures: number; until: number }>();
  return {
    available(models) {
      const open = models.filter((m) => (state.get(m.name)?.until ?? 0) <= now());
      return open.length ? open : models;
    },
    succeeded(model) {
      state.delete(model);
    },
    failed(model, err) {
      if (!COUNTED.has(classifyAiError(err).cause)) return null;
      const current = state.get(model) ?? { failures: 0, until: 0 };
      // Llamadas simultáneas que caen juntas cuentan como una sola suspensión.
      if (current.until > now()) return null;
      const failures = current.failures + 1;
      // Vencida la pausa se prueba una vez: si vuelve a fallar, la siguiente dura el doble.
      const pause = failures < FAILURES_TO_SUSPEND ? 0 : Math.min(MAX_PAUSE_MS, FIRST_PAUSE_MS * 2 ** (failures - FAILURES_TO_SUSPEND));
      state.set(model, { failures, until: pause ? now() + pause : 0 });
      return pause || null;
    },
  };
}
