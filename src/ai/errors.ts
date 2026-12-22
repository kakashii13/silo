// Lectura y clasificación de errores de proveedores de IA.
const MAX_CAUSE_DEPTH = 5;

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const TRANSIENT_MESSAGE_RE = /fetch failed|network|socket|timed out/i;

/** El límite mensual impidió la llamada: no se contactó al proveedor. */
export class AiBudgetError extends Error {
  override name = 'AiBudgetError';
}

export type ErrorLike = {
  name?: unknown;
  message?: unknown;
  statusCode?: unknown;
  status?: unknown;
  isRetryable?: unknown;
  code?: unknown;
  responseBody?: unknown;
  cause?: unknown;
  lastError?: unknown;
};

/** Recorre el error y su cadena `.cause` / `.lastError` (con tope de profundidad contra ciclos). */
export function errorChain(err: unknown): ErrorLike[] {
  const chain: ErrorLike[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current && typeof current === 'object' && !seen.has(current) && chain.length < MAX_CAUSE_DEPTH) {
    seen.add(current);
    const e = current as ErrorLike;
    chain.push(e);
    current = e.cause ?? e.lastError;
  }
  return chain;
}

export function statusOf(e: ErrorLike): number | undefined {
  const raw = typeof e.statusCode === 'number' ? e.statusCode : typeof e.status === 'number' ? e.status : undefined;
  return raw !== undefined && Number.isFinite(raw) ? raw : undefined;
}

/** true si vale la pena probar otro modelo: 5xx, 429, 408, 404 (modelo retirado), timeouts y errores de red. */
export function isTransientAiError(err: unknown): boolean {
  for (const e of errorChain(err)) {
    if (e instanceof AiBudgetError) return true; // el siguiente modelo puede ser más barato
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return true;
    const status = statusOf(e);
    if (status !== undefined && (status === 404 || status === 408 || status === 429 || status >= 500)) return true;
    if (e.isRetryable === true) return true;
    if (typeof e.code === 'string' && TRANSIENT_NETWORK_CODES.has(e.code)) return true;
    if (typeof e.message === 'string' && TRANSIENT_MESSAGE_RE.test(e.message)) return true;
  }
  return false;
}

/** Causas normalizadas: lo único que la telemetría guarda de un error. */
export type AiErrorCause =
  | 'timeout' | 'rate_limit' | 'server' | 'network' | 'auth' | 'model_not_found' | 'bad_request' | 'invalid_output' | 'budget' | 'unknown';

const INVALID_OUTPUT_RE = /NoObjectGenerated|NoOutputGenerated|NoContentGenerated|TypeValidation|JSONParse|InvalidResponseData/;

export function classifyAiError(err: unknown): { cause: AiErrorCause; httpStatus: number | null } {
  const chain = errorChain(err);
  if (chain.some((e) => e instanceof AiBudgetError)) return { cause: 'budget', httpStatus: null };
  // Un 200 con cuerpo inválido no es un error HTTP.
  const httpStatus = chain.map(statusOf).find((s) => s !== undefined && s >= 400 && s <= 599) ?? null;
  const cause = (): AiErrorCause => {
    if (httpStatus !== null) {
      if (httpStatus === 408 || httpStatus === 504) return 'timeout';
      if (httpStatus === 429) return 'rate_limit';
      if (httpStatus >= 500) return 'server';
      if (httpStatus === 401 || httpStatus === 403) return 'auth';
      if (httpStatus === 404) return 'model_not_found';
      return 'bad_request';
    }
    // Los AbortSignal del servicio solo se disparan por tiempo.
    if (chain.some((e) => e.name === 'TimeoutError' || e.name === 'AbortError')) return 'timeout';
    if (chain.some((e) => typeof e.name === 'string' && INVALID_OUTPUT_RE.test(e.name))) return 'invalid_output';
    const code = chain.find((e) => typeof e.code === 'string' && TRANSIENT_NETWORK_CODES.has(e.code))?.code;
    if (typeof code === 'string') return /TIMEOUT|TIMEDOUT/.test(code) ? 'timeout' : 'network';
    if (chain.some((e) => typeof e.message === 'string' && TRANSIENT_MESSAGE_RE.test(e.message))) return 'network';
    return 'unknown';
  };
  return { cause: cause(), httpStatus };
}
