// Cliente HTTP de la API (/api). Siempre manda X-Requested-With (CSRF) y cookies same-origin.
import type { BulkPatch, BulkResult, BulkSnapshot, Item, ItemPatch } from './types';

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

/** El API acepta hasta 100 ítems por lote: los lotes más grandes se parten y se suman. */
const BULK_CHUNK = 100;

function chunks<T>(list: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += BULK_CHUNK) out.push(list.slice(i, i + BULK_CHUNK));
  return out;
}

function mergeBulk(results: BulkResult[]): BulkResult {
  return {
    updated: results.reduce((n, r) => n + r.updated, 0),
    items: results.flatMap((r) => r.items),
    previous: results.flatMap((r) => r.previous),
    unchanged: results.reduce((n, r) => n + r.unchanged, 0),
    notFound: results.flatMap((r) => r.notFound),
  };
}

export async function bulkPatch(ids: string[], patch: BulkPatch): Promise<BulkResult> {
  const results: BulkResult[] = [];
  for (const part of chunks([...new Set(ids)])) results.push(await api<BulkResult>('/items/bulk', { method: 'PATCH', body: { ids: part, patch } }));
  return mergeBulk(results);
}

/** Deshacer: restaura scope, tipo, estado, prioridad, proyecto y etiquetas de cada ítem. */
export async function bulkRestore(previous: BulkSnapshot[]): Promise<BulkResult> {
  const results: BulkResult[] = [];
  for (const part of chunks(previous)) results.push(await api<BulkResult>('/items/bulk', { method: 'PATCH', body: { restore: part } }));
  return mergeBulk(results);
}
