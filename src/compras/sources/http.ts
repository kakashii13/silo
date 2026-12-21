// Cliente HTTP para fuentes externas con defensas contra SSRF (portado de nutrify/src/sources/http.js).
// - sólo https y sólo hosts de una lista fija (nunca un host que venga del usuario),
// - redirecciones manuales y sólo hacia hosts de la lista,
// - tiempo máximo, tamaño máximo y respuesta JSON obligatoria.

export class SourceError extends Error {
  constructor(
    message: string,
    readonly code: string = 'error',
  ) {
    super(message);
    this.name = 'SourceError';
  }
}

export const USER_AGENT = 'Mozilla/5.0 (compatible; SiloCompras/0.2; uso personal, consultas a demanda)';
const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 2;

export type Fetcher = typeof globalThis.fetch;

/** Valida una URL saliente contra la lista de hosts permitidos. */
export function assertAllowedUrl(url: string, allowedHosts: string[]): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new SourceError('URL inválida', 'blocked');
  }
  if (u.protocol !== 'https:') throw new SourceError('Sólo se permite https', 'blocked');
  if (u.username || u.password) throw new SourceError('URL con credenciales', 'blocked');
  if (u.port && u.port !== '443') throw new SourceError('Puerto no permitido', 'blocked');
  if (!allowedHosts.includes(u.hostname.toLowerCase())) throw new SourceError(`Host no permitido: ${u.hostname}`, 'blocked');
  return u;
}

async function readCapped(res: Response): Promise<string> {
  const len = Number(res.headers.get('content-length'));
  if (len > MAX_BYTES) throw new SourceError('Respuesta demasiado grande', 'too_large');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new SourceError('Respuesta demasiado grande', 'too_large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

export interface FetchJsonOptions {
  allowedHosts: string[];
  fetcher?: Fetcher;
  timeoutMs?: number;
}

/** GET de JSON a un host permitido. */
export async function fetchJson(url: string, { allowedHosts, fetcher = globalThis.fetch, timeoutMs = TIMEOUT_MS }: FetchJsonOptions): Promise<unknown> {
  let current = assertAllowedUrl(url, allowedHosts);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res: Response;
    try {
      res = await fetcher(current.href, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'application/json', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const err = e as { name?: string };
      throw new SourceError(
        err.name === 'TimeoutError' || err.name === 'AbortError'
          ? 'La tienda no respondió a tiempo'
          : 'No se pudo conectar con la tienda',
        'network',
      );
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new SourceError('Redirección sin destino', 'http');
      current = assertAllowedUrl(new URL(loc, current).href, allowedHosts);
      continue;
    }
    if (res.status === 401 || res.status === 403) throw new SourceError(`La tienda rechazó la consulta (HTTP ${res.status})`, 'forbidden');
    if (res.status === 429) throw new SourceError('La tienda limitó las consultas (HTTP 429). Probá más tarde', 'rate_limited');
    if (res.status !== 200 && res.status !== 206) throw new SourceError(`Respuesta inesperada (HTTP ${res.status})`, 'http');
    const type = res.headers.get('content-type') ?? '';
    if (!/json/i.test(type)) throw new SourceError('La tienda no devolvió JSON', 'format');
    const text = await readCapped(res);
    try {
      return JSON.parse(text);
    } catch {
      throw new SourceError('JSON inválido de la tienda', 'format');
    }
  }
  throw new SourceError('Demasiadas redirecciones', 'http');
}
