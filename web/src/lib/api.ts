// Cliente HTTP de la API (/api). Siempre manda X-Requested-With (CSRF) y cookies same-origin.
import type { Item, ItemPatch } from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();
/** Se dispara cuando la API responde 401 (sesión vencida / sin login). */
export function onUnauthorized(fn: Listener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'fetch', Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? 'GET',
      headers,
      credentials: 'same-origin',
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
  } catch {
    throw new ApiError('Sin conexión con Silo', 0);
  }
  let data: unknown = {};
  try {
    data = await res.json();
  } catch {
    /* sin cuerpo JSON */
  }
  if (res.status === 401 && !path.startsWith('/auth/')) {
    for (const fn of unauthorizedListeners) fn();
    throw new ApiError('Sesión vencida', 401);
  }
  if (!res.ok) {
    const msg = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : `Error ${res.status}`;
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '' && v !== false) sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export type PatchResult = { item: Item; changed: string[]; gcalUrl: string | null };

export function patchItem(id: string, body: ItemPatch): Promise<PatchResult> {
  return api<PatchResult>(`/items/${encodeURIComponent(id)}`, { method: 'PATCH', body });
}
