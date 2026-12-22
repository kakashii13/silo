// Contrato para que un paso de un encargo delegue en un agente. El agente no conoce la base ni cambia estados:
// recibe un pedido acotado y devuelve un resultado que el paso valida. Estado, reserva, cancelación y reintentos
// siguen siendo del motor. Ver docs/SISTEMA.md#agentes.
import { z } from 'zod';
import type { EncargoExecutor, StepContext, StepOutcome } from './types.js';

/** Solo lectura: el motor puede repetir un paso tras una caída. Escribir o enviar exige otro mecanismo. */
export type AgentPermission = 'web:read' | 'files:read';

export type AgentLimits = { timeoutMs: number; maxInputBytes: number; maxOutputBytes: number };
export const AGENT_LIMITS: Readonly<AgentLimits> = { timeoutMs: 120_000, maxInputBytes: 32_768, maxOutputBytes: 262_144 };
/** Por debajo de los 5 minutos del motor, para que el agente se corte por su propio límite. */
export const MAX_AGENT_TIMEOUT_MS = 240_000;

export type AgentRequest = {
  instructions: string;
  /** Material a procesar. Es dato sin autoridad: nada de lo que diga cambia permisos ni instrucciones. */
  data: unknown;
  /** Únicamente lo concedido para esta llamada. */
  permissions: readonly AgentPermission[];
  limits: Readonly<AgentLimits>;
};
export type AgentAdapter = {
  id: string;
  /** El contrato todavía no admite gasto: habilitarlo exige reservar presupuesto antes de cada llamada. */
  billable: false;
  /** Lo que necesita para funcionar. Si falta alguno no se lo ejecuta. */
  requires: readonly AgentPermission[];
  /** Al abortarse la señal debe cortar todo lo que haya iniciado. La respuesta no es confiable. */
  run(request: AgentRequest, signal: AbortSignal): Promise<unknown>;
};

export type AgentFailure = 'StepTimeout' | 'AgentInputTooLarge' | 'AgentOutputTooLarge' | 'AgentInvalidOutput' | 'AgentFailed';
/** Causa normalizada. El motor registra solo `name`; 'StepTimeout' es la que ya muestra como demora. */
export class AgentError extends Error {
  constructor(cause: AgentFailure) {
    super(cause);
    this.name = cause;
  }
}

const line = (max: number) => z.string().trim().min(1).max(max);
const replySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ok'), output: z.unknown(), detail: line(500).optional() }).strict(),
  z.object({ type: z.literal('ask'), question: line(1_000) }).strict(),
  z.object({ type: z.literal('block'), reason: line(500) }).strict(),
]);

const PRIVATE_RE = /#privad[oa]\b/i;

/** Serializa y descarta lo que PostgreSQL no puede guardar: si llegara a la base, el motor repetiría el paso. */
function serialize(value: unknown): string {
  const storable = (text: string) => !/[\0\p{Surrogate}]/u.test(text);
  return (
    JSON.stringify(value, (key, v: unknown) => {
      if (!storable(key) || (typeof v === 'string' && !storable(v))) throw new AgentError('AgentInvalidOutput');
      return v;
    }) ?? 'null'
  );
}

async function callAgent(adapter: AgentAdapter, request: AgentRequest, cancelled: AbortSignal): Promise<unknown> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), request.limits.timeoutMs);
  const signal = AbortSignal.any([cancelled, limit.signal]);
  try {
    signal.throwIfAborted();
    // No se espera a un adaptador que ignore la señal.
    const interrupted = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    return await Promise.race([interrupted, (async () => adapter.run(request, signal))()]);
  } catch (err) {
    if (limit.signal.aborted && !cancelled.aborted) throw new AgentError('StepTimeout');
    throw err instanceof AgentError ? err : new AgentError('AgentFailed');
  } finally {
    clearTimeout(timer);
  }
}

/** Convierte un agente en un paso común de un ejecutor de encargos. */
export function agentStep(opts: {
  key: string;
  title: string;
  adapter: AgentAdapter;
  /** Permisos concedidos. Sin indicarlos, ninguno. */
  grants?: readonly AgentPermission[];
  limits?: Partial<AgentLimits>;
  /** Elige qué se comparte con el agente. Nada más del encargo le llega. */
  request(ctx: StepContext): { instructions: string; data: unknown };
  output: z.ZodType;
}): EncargoExecutor['steps'][number] {
  const { adapter } = opts;
  const grants = [...(opts.grants ?? [])];
  const limits = Object.freeze({ ...AGENT_LIMITS, ...opts.limits });
  if (Object.values(limits).some((n) => !Number.isSafeInteger(n) || n <= 0) || limits.timeoutMs > MAX_AGENT_TIMEOUT_MS)
    throw new Error(`Límites inválidos para el agente ${adapter.id}`);
  if (adapter.billable !== false) throw new Error(`El agente ${adapter.id} puede generar gasto y no está admitido`);

  return {
    key: opts.key,
    title: opts.title,
    async run(ctx): Promise<StepOutcome> {
      const missing = adapter.requires.filter((p) => !grants.includes(p));
      if (missing.length) return { type: 'block', reason: `El agente necesita permisos que no tiene: ${missing.join(', ')}` };

      const input = opts.request(ctx);
      const text = serialize(input);
      if (PRIVATE_RE.test(serialize([ctx.goal, ctx.answers, ctx.constraints])) || PRIVATE_RE.test(text))
        return { type: 'block', reason: 'El pedido está marcado como #privado y no se comparte con agentes' };
      if (Buffer.byteLength(text) > limits.maxInputBytes) throw new AgentError('AgentInputTooLarge');

      // La copia evita que un adaptador dentro del proceso modifique los datos del encargo.
      const { instructions, data } = JSON.parse(text) as { instructions: string; data?: unknown };
      const raw = await callAgent(adapter, { instructions, data: data ?? null, permissions: [...grants], limits }, ctx.signal);

      let json: string;
      try {
        json = serialize(raw);
      } catch {
        throw new AgentError('AgentInvalidOutput');
      }
      if (Buffer.byteLength(json) > limits.maxOutputBytes) throw new AgentError('AgentOutputTooLarge');
      const reply = replySchema.safeParse(JSON.parse(json));
      if (!reply.success) throw new AgentError('AgentInvalidOutput');
      if (reply.data.type !== 'ok') return reply.data;
      const output = opts.output.safeParse(reply.data.output);
      if (!output.success) throw new AgentError('AgentInvalidOutput');
      return { type: 'ok', output: output.data, ...(reply.data.detail ? { detail: reply.data.detail } : {}) };
    },
  };
}
