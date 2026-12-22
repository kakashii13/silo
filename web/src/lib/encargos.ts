// Lógica pura de Encargos (sin DOM ni React): rutas de la API, estados, refresco y formulario.
// Los tipos salen del contrato compartido; se importan sólo como tipos para no sumar código del servidor al bundle.
import type {
  CompareConstraints,
  CompareResult,
  Encargo,
  EncargoArea,
  EncargoStatus,
  EncargoSummary,
  RankedOffer,
} from '../../../src/encargos/types.js';

export type { CompareConstraints, CompareResult, Encargo, EncargoArea, EncargoStatus, EncargoSummary, RankedOffer };
export type EncargoAction = 'cancel' | 'retry' | 'answer' | 'edit';
export type Currency = 'ARS' | 'USD';
export type Tone = 'neutral' | 'accent' | 'warn' | 'danger' | 'ok';

export function encargosPath(area: EncargoArea, id?: string, action?: EncargoAction): string {
  return `/encargos${id === undefined ? '' : `/${encodeURIComponent(id)}`}${action ? `/${action}` : ''}?scope=${area}`;
}

export const encargoHref = (e: { area: EncargoArea; id: string }): string => `#encargos/${e.area}/${encodeURIComponent(e.id)}`;

/** Ámbitos que se consultan según el filtro. La API exige uno por pedido: "Todo" son dos consultas separadas. */
export function areasFor(scope: EncargoArea | 'all'): EncargoArea[] {
  return scope === 'all' ? ['personal', 'work'] : [scope];
}

// ---------------------------------------------------------------------------
// Estados
// ---------------------------------------------------------------------------

export const STATUS_META: Record<EncargoStatus, { label: string; tone: Tone; active: boolean }> = {
  pending: { label: 'En cola', tone: 'neutral', active: true },
  running: { label: 'En curso', tone: 'accent', active: true },
  waiting: { label: 'Necesita tu respuesta', tone: 'warn', active: false },
  verifying: { label: 'Verificando', tone: 'accent', active: true },
  done: { label: 'Completado', tone: 'ok', active: false },
  blocked: { label: 'Bloqueado', tone: 'warn', active: false },
  failed: { label: 'Falló', tone: 'danger', active: false },
  cancelled: { label: 'Cancelado', tone: 'neutral', active: false },
};

/** Nota del encargo, salvo cuando solo repite el estado. */
export function noteOf(e: Pick<EncargoSummary, 'note' | 'status'>): string | null {
  return e.note && e.status !== 'waiting' && e.note !== STATUS_META[e.status].label ? e.note : null;
}

export const canCancel = (s: EncargoStatus): boolean => STATUS_META[s].active || s === 'waiting';
export const canRetry = (s: EncargoStatus): boolean => s === 'failed' || s === 'blocked';
export const canEdit = (s: EncargoStatus): boolean => s !== 'cancelled';

const ACTIVE_MS = 3_000;
/** En espera sólo puede cambiar si se responde desde otro canal. */
const WAITING_MS = 15_000;
const MAX_BACKOFF_MS = 60_000;

/** Milisegundos hasta el próximo refresco, o null si ya no hace falta. */
export function refreshDelay(statuses: EncargoStatus[]): number | null {
  if (statuses.some((s) => STATUS_META[s].active)) return ACTIVE_MS;
  return statuses.includes('waiting') ? WAITING_MS : null;
}

/** Espera creciente ante cortes o errores del servidor; null si repetir el pedido no lo va a arreglar (4xx). */
export function errorDelay(httpStatus: number, failures: number): number | null {
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 429) return null;
  return Math.min(MAX_BACKOFF_MS, ACTIVE_MS * 2 ** Math.max(1, failures));
}

/** Más reciente primero. */
export function byUpdated<T extends Pick<EncargoSummary, 'updatedAt'>>(items: T[]): T[] {
  return [...items].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

// ---------------------------------------------------------------------------
// Formulario
// ---------------------------------------------------------------------------

export const SPEC_FIELDS: Array<{ key: string; label: string; placeholder: string }> = [
  { key: 'modelo', label: 'Modelo', placeholder: 'MacBook Air M4' },
  { key: 'ram', label: 'RAM', placeholder: '24 GB' },
  { key: 'disco', label: 'Disco', placeholder: '512 GB' },
  { key: 'pantalla', label: 'Pantalla', placeholder: '13"' },
];
const SPEC_LABELS = new Map(SPEC_FIELDS.map((f) => [f.key, f.label]));
export const specLabel = (key: string): string => SPEC_LABELS.get(key) ?? key.charAt(0).toUpperCase() + key.slice(1);

export type EncargoDraft = { goal: string; maxPrice: string; currency: '' | Currency; specs: Record<string, string> };

export const NEW_DRAFT: EncargoDraft = { goal: 'Buscame una MacBook y compará precios', maxPrice: '', currency: '', specs: {} };

export function toDraft(goal: string, c: CompareConstraints): EncargoDraft {
  return {
    goal,
    maxPrice: c.maxPrice === undefined ? '' : String(c.maxPrice).replace('.', ','),
    currency: c.currency ?? '',
    specs: { ...c.required },
  };
}

/** Acepta "1.500.000", "1500000", "1.500,50" y "1500.50". null si no es un precio positivo. */
export function parsePrice(text: string): number | null {
  const t = text.replace(/[\s$]/g, '');
  let plain: string;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(t)) plain = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d+([.,]\d{1,2})?$/.test(t)) plain = t.replace(',', '.');
  else return null;
  const n = Number(plain);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export type DraftResult = { ok: true; body: { goal: string; constraints: CompareConstraints } } | { ok: false; error: string };

export function fromDraft(d: EncargoDraft): DraftResult {
  const goal = d.goal.trim();
  if (!goal) return { ok: false, error: 'Contá qué querés que compare.' };
  const constraints: CompareConstraints = {};
  if (d.maxPrice.trim()) {
    const price = parsePrice(d.maxPrice);
    if (price === null) return { ok: false, error: 'El precio máximo no es válido. Ejemplo: 1.500.000' };
    if (!d.currency) return { ok: false, error: 'Elegí la moneda del precio máximo.' };
    constraints.maxPrice = price;
  }
  if (d.currency) constraints.currency = d.currency;
  const required = Object.fromEntries(
    Object.entries(d.specs)
      .map(([k, v]) => [k, v.trim()] as const)
      .filter(([, v]) => v),
  );
  if (Object.keys(required).length) constraints.required = required;
  return { ok: true, body: { goal, constraints } };
}

// ---------------------------------------------------------------------------
// Resultado
// ---------------------------------------------------------------------------

export function formatPrice(n: number, currency: Currency): string {
  const digits = Number.isInteger(n) ? 0 : 2;
  const num = new Intl.NumberFormat('es-AR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
  return `${currency === 'USD' ? 'US$' : '$'} ${num}`;
}

/** Ante la duda es demo: sólo un `false` explícito habilita a presentar los precios como reales. */
export const isDemo = (r: CompareResult): boolean => r.demo !== false;

export function shippingText(o: Pick<RankedOffer, 'shipping' | 'currency'>): string {
  if (o.shipping === null) return 'Envío sin informar';
  return o.shipping === 0 ? 'Envío gratis' : `Envío ${formatPrice(o.shipping, o.currency)}`;
}

export function stockText(inStock: boolean | null): string {
  return inStock === null ? 'Stock sin confirmar' : inStock ? 'En stock' : 'Sin stock';
}
