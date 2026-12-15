// Etiquetas y formato de fechas en la zona horaria del servidor.
import type { Item, Kind, LinkRelation, Priority, QuickDate, Scope, ItemStatus } from './types';

let timezone = 'America/Argentina/Buenos_Aires';
export function setTimezone(tz: string | undefined): void {
  if (tz) timezone = tz;
}

export const KIND_LABELS: Record<Kind, string> = { task: 'Tarea', reminder: 'Recordatorio', idea: 'Idea', note: 'Nota', doc: 'Doc' };
export const SCOPE_LABELS: Record<Scope, string> = { work: 'Trabajo', personal: 'Personal' };
export const STATUS_LABELS: Record<ItemStatus, string> = { open: 'Abierto', needs_review: 'Para revisar', done: 'Hecho', archived: 'Archivado' };
export const PRIORITY_LABELS: Record<Priority, string> = { low: 'Baja', normal: 'Normal', high: 'Alta' };
export const RELATION_LABELS: Record<LinkRelation, string> = { related: 'Relacionado', blocks: 'Bloquea', derived_from: 'Deriva de', part_of: 'Parte de' };
/** Etiqueta vista desde el otro extremo de un vínculo dirigido. */
export const RELATION_LABELS_IN: Record<LinkRelation, string> = { related: 'Relacionado', blocks: 'Bloqueado por', derived_from: 'Origen de', part_of: 'Contiene' };
export const SNOOZE_OPTIONS: Array<[QuickDate, string]> = [
  ['p2h', '+2 horas'],
  ['tom9', 'Mañana 9:00'],
  ['mon9', 'Lunes 9:00'],
  ['p1w', '+1 semana'],
];
export const REVIEW_DATES: Array<[QuickDate, string]> = [
  ['today18', 'Hoy 18h'],
  ['tom9', 'Mañana 9h'],
  ['mon9', 'Lunes 9h'],
  ['none', 'Sin fecha'],
];

const partsFmt = new Map<string, Intl.DateTimeFormat>();
function partsOf(date: Date): Record<string, string> {
  let f = partsFmt.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    partsFmt.set(timezone, f);
  }
  const out: Record<string, string> = {};
  for (const p of f.formatToParts(date)) out[p.type] = p.value;
  return out;
}

function dayKey(date: Date): string {
  const p = partsOf(date);
  return `${p.year}-${p.month}-${p.day}`;
}

export function dayDiff(date: Date, now = new Date()): number {
  return Math.round((Date.parse(`${dayKey(date)}T00:00:00Z`) - Date.parse(`${dayKey(now)}T00:00:00Z`)) / 86_400_000);
}

/** "hoy 18:00", "mañana 09:00", "ayer 10:00", "vie 19/12 10:00". */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = partsOf(d);
  const hm = `${p.hour}:${p.minute}`;
  const diff = dayDiff(d);
  if (diff === 0) return `hoy ${hm}`;
  if (diff === 1) return `mañana ${hm}`;
  if (diff === -1) return `ayer ${hm}`;
  const wd = new Intl.DateTimeFormat('es-AR', { timeZone: timezone, weekday: 'short' }).format(d).replace('.', '');
  const sameYear = p.year === partsOf(new Date()).year;
  return `${wd} ${p.day}/${p.month}${sameYear ? '' : `/${p.year}`} ${hm}`;
}

/** Valor para <input type="datetime-local"> en la zona del servidor. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const p = partsOf(new Date(iso));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Fecha corta para listas: "hoy", "ayer", "12 dic" o "12 dic 2025". */
export function formatDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const diff = dayDiff(d);
  if (diff === 0) return 'hoy';
  if (diff === -1) return 'ayer';
  if (diff === 1) return 'mañana';
  const sameYear = partsOf(d).year === partsOf(new Date()).year;
  return new Intl.DateTimeFormat('es-AR', { timeZone: timezone, day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
    .format(d)
    .replace('.', '');
}

export const itemDate = (item: Pick<Item, 'due_at' | 'remind_at'>): string | null => item.due_at || item.remind_at || null;

export function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** Fragmento de texto plano acotado (para excerpts de búsqueda). */
export function snippet(text: string, max = 200): string {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export function splitList(v: string): string[] {
  return v
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}
