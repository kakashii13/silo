// Motor de encargos: trabajador con reserva renovable más las operaciones que usa la API.
// No duplica el estado en pg-boss: la cola es la propia tabla, así un reinicio no deja dos verdades que conciliar.
import type { Logger } from 'pino';
import type { Pool } from '../db/pool.js';
import { verifyCompareResult } from './compare-ranker.js';
import * as store from './store.js';
import type {
  CompareConstraints,
  CompareResult,
  DiscardDraftResult,
  DraftResult,
  Encargo,
  EncargoArea,
  EncargoExecutor,
  EncargoKind,
  EncargoOrigin,
  EncargoSummary,
  ResolveDraftResult,
  StepContext,
  StepOutcome,
} from './types.js';

export type EngineOptions = {
  pool: Pool;
  executors: readonly EncargoExecutor[];
  logger: Logger;
  now?: () => Date;
  /** Encargos simultáneos por proceso. */
  concurrency?: number;
  /** Sin renovación durante este tiempo, otro trabajador puede retomarlo. */
  leaseMs?: number;
  heartbeatMs?: number;
  pollMs?: number;
  stepTimeoutMs?: number;
  /** Habilita resultados reales (demo: false). Por defecto false para no activar fuentes reales sin opt-in. */
  allowReal?: boolean;
};

export interface EncargoEngine {
  list(access: store.Access): Promise<EncargoSummary[]>;
  get(id: string, access: store.Access): Promise<Encargo | null>;
  /** Con `origin`, repetir el pedido devuelve el encargo existente. Si existe en otro ámbito, lanza OriginConflictError. */
  create(access: store.Access, input: { goal: string; constraints: CompareConstraints; origin?: EncargoOrigin }): Promise<Encargo>;
  /** Guarda un pedido sin ámbito. Idempotente por origen. */
  draft(owner: string, input: { goal: string; constraints: CompareConstraints; origin: EncargoOrigin }): Promise<DraftResult>;
  /** Crea el encargo del borrador en el ámbito elegido. Toques repetidos o simultáneos dan un único encargo. */
  resolveDraft(owner: string, id: string, area: EncargoArea): Promise<ResolveDraftResult>;
  discardDraft(owner: string, id: string): Promise<DiscardDraftResult>;
  mutate(id: string, access: store.Access, revision: number, action: store.EncargoAction): Promise<store.MutationResult>;
  /** Procesa como mucho un encargo hasta que termine o se pause. false = no había trabajo. */
  runOnce(): Promise<boolean>;
  start(): void;
  /** Corta lo que está en curso y lo devuelve a la cola. */
  stop(): Promise<void>;
}

/** La clave de origen ya se usó en otro ámbito. No revela cuál ni qué contiene. */
export class OriginConflictError extends Error {}

/** Contrato publicado antes de su implementación. */
const pending = async (): Promise<never> => {
  throw new Error('NotImplemented');
};

/** Error propio del ejecutor. Los demás (base caída) dejan vencer la reserva y se retoman solos. */
class StepError extends Error {}

type StopReason = 'revoked' | 'shutdown';

export function createEncargoEngine(opts: EngineOptions): EncargoEngine {
  const { pool, executors, logger } = opts;
  const now = opts.now ?? (() => new Date());
  const leaseMs = opts.leaseMs ?? 30_000;
  const heartbeatMs = opts.heartbeatMs ?? 5_000;
  const pollMs = opts.pollMs ?? 5_000;
  const stepTimeoutMs = opts.stepTimeoutMs ?? 5 * 60_000;
  const allowReal = opts.allowReal ?? false;

  const active = new Map<string, AbortController>();
  const sleepers = new Set<() => void>();
  let stopping = false;
  let loops: Promise<void>[] = [];

  const executorFor = (kind: EncargoKind) => {
    const found = executors.find((e) => e.kind === kind);
    if (!found) throw new Error(`Sin ejecutor para ${kind}`);
    return found;
  };
  const wake = () => [...sleepers].forEach((resume) => resume());
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const resume = () => {
        clearTimeout(timer);
        sleepers.delete(resume);
        resolve();
      };
      const timer = setTimeout(resume, ms);
      sleepers.add(resume);
    });

  /** Corre un paso con límite de tiempo. Si se corta, no espera a un ejecutor que ignore la señal. */
  async function runStep(step: EncargoExecutor['steps'][number], base: Omit<StepContext, 'signal' | 'now'>, cancelled: AbortSignal) {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), stepTimeoutMs);
    const signal = AbortSignal.any([cancelled, limit.signal]);
    try {
      const interrupted = new Promise<never>((_, reject) => {
        const stop = () => reject(new StepError(limit.signal.aborted ? 'StepTimeout' : 'StepInterrupted'));
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop, { once: true });
      });
      const work = (async (): Promise<StepOutcome> => step.run({ ...base, now: now(), signal }))();
      const outcome = await Promise.race([interrupted, work]);
      if (outcome.type !== 'ok') return outcome;
      // La copia de JSON iguala lo que ven los pasos siguientes en esta corrida y al reanudar.
      const json = JSON.stringify(outcome.output ?? null);
      return { ...outcome, json, output: JSON.parse(json) as unknown };
    } catch (err) {
      throw err instanceof StepError ? err : new StepError(err instanceof Error ? err.name : 'Error');
    } finally {
      clearTimeout(timer);
    }
  }

  function verify(executor: EncargoExecutor, ctx: StepContext): CompareResult {
    let result: CompareResult;
    try {
      result = executor.finish(ctx);
    } catch (err) {
      throw new StepError(err instanceof Error ? err.name : 'Error');
    }
    // Sin opt-in explícito, solo se admiten ofertas ficticias declaradas como demo: true.
    if (result?.kind !== executor.kind || (result.demo !== true && !allowReal)) throw new StepError('InvalidResult');
    if (allowReal) {
      try {
        verifyCompareResult(result);
      } catch (err) {
        throw new StepError(err instanceof Error ? err.message : 'InvalidResult');
      }
    }
    return result;
  }

  async function work(claim: store.Claim, cancelled: AbortSignal): Promise<void> {
    const executor = executorFor(claim.kind);
    const { goal, constraints, answers } = claim;
    const outputs = { ...claim.outputs };
    let where = '';
    try {
      for (const step of executor.steps) {
        if (Object.hasOwn(outputs, step.key)) continue;
        where = step.title;
        if (cancelled.aborted || !(await store.startStep(pool, claim, step))) return;
        const outcome = await runStep(step, { goal, constraints, answers: [...answers], outputs: { ...outputs } }, cancelled);
        if (cancelled.aborted) return;
        if (outcome.type === 'ask') return void (await store.askQuestion(pool, claim, step.key, outcome.question));
        if (outcome.type === 'block') return void (await store.blockEncargo(pool, claim, step.key, outcome.reason));
        if (!(await store.completeStep(pool, claim, step, outcome.json, outcome.detail))) return;
        outputs[step.key] = outcome.output;
      }
      where = 'Comprobar el resultado';
      if (cancelled.aborted || !(await store.startVerifying(pool, claim))) return;
      const result = verify(executor, { goal, constraints, answers, outputs, now: now(), signal: cancelled });
      await store.completeEncargo(pool, claim, result);
    } catch (err) {
      if (!(err instanceof StepError)) throw err;
      if (cancelled.aborted) return;
      // Ni el mensaje del ejecutor ni el pedido van al registro.
      logger.warn({ encargoId: claim.id, cause: err.message }, 'Falló un encargo');
      await store.failEncargo(pool, claim, `Falló «${where}»${err.message === 'StepTimeout' ? ' por demora' : ''}. Podés reintentarlo`);
    }
  }

  async function runOnce(): Promise<boolean> {
    if (stopping) return false;
    const claim = await store.claimEncargo(pool, executors, leaseMs);
    if (!claim) return false;
    const controller = new AbortController();
    const abort = (reason: StopReason) => controller.abort(reason);
    active.set(claim.token, controller);
    if (stopping) abort('shutdown');

    let renewedAt = Date.now();
    let renewing = false;
    const heartbeat = setInterval(() => {
      // Sin poder renovar, la reserva ya venció para los demás: dejar de trabajar.
      if (Date.now() - renewedAt >= leaseMs) abort('revoked');
      if (renewing || controller.signal.aborted) return;
      renewing = true;
      const at = Date.now();
      store
        .renewLease(pool, claim, leaseMs)
        .then((own) => (own ? void (renewedAt = at) : abort('revoked')))
        .catch(() => logger.warn({ encargoId: claim.id }, 'No se pudo renovar la reserva del encargo'))
        .finally(() => (renewing = false));
    }, heartbeatMs);
    try {
      await work(claim, controller.signal);
      if (controller.signal.reason === 'shutdown') await store.releaseEncargo(pool, claim);
    } catch (err) {
      logger.error({ encargoId: claim.id, cause: err instanceof Error ? err.name : 'Error' }, 'Encargo interrumpido; se retoma al vencer la reserva');
    } finally {
      clearInterval(heartbeat);
      active.delete(claim.token);
    }
    return true;
  }

  async function loop(): Promise<void> {
    while (!stopping) {
      let worked = false;
      try {
        worked = await runOnce();
      } catch (err) {
        logger.error({ cause: err instanceof Error ? err.name : 'Error' }, 'No se pudo consultar la cola de encargos');
      }
      if (!worked && !stopping) await sleep(pollMs);
    }
  }

  return {
    list: (access) => store.listEncargos(pool, access),
    get: (id, access) => store.getEncargo(pool, id, access),
    async create(access, input) {
      const executor = executorFor('compare_prices');
      const item = await store.createEncargo(pool, access, { ...input, kind: executor.kind, plan: executor.steps });
      wake();
      return item;
    },
    draft: pending,
    resolveDraft: pending,
    discardDraft: pending,
    async mutate(id, access, revision, action) {
      const res = await store.mutateEncargo(pool, id, access, revision, action, (kind) => executorFor(kind).steps);
      if (res.ok) {
        if (res.revoked) active.get(res.revoked)?.abort('revoked' satisfies StopReason);
        wake();
      }
      return res;
    },
    runOnce,
    start() {
      if (loops.length || stopping) return;
      loops = Array.from({ length: opts.concurrency ?? 2 }, loop);
    },
    async stop() {
      stopping = true;
      for (const controller of active.values()) controller.abort('shutdown' satisfies StopReason);
      wake();
      await Promise.all(loops);
    },
  };
}
