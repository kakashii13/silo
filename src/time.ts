import { DateTime } from 'luxon';
import type { ScheduleConfig } from './config.js';
import type { Kind, Scope } from './domain.js';

const WEEKDAYS_ES = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const WEEKDAYS_SHORT_ES = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];

export function nowIn(tz: string, now: Date = new Date()): DateTime {
  return DateTime.fromJSDate(now, { zone: tz });
}

export function weekdayEs(dt: DateTime): string {
  return WEEKDAYS_ES[dt.weekday - 1]!;
}

/**
 * Interpreta una fecha/hora devuelta por el LLM. Acepta:
 *  - "YYYY-MM-DDTHH:mm" (hora local en `tz`, el formato que pedimos)
 *  - "YYYY-MM-DD" (se asume 09:00 local)
 *  - ISO con offset/Z (se respeta el offset)
 * Devuelve null si es vacío o inválido.
 */
export function parseLocalDateTime(value: string | null | undefined, tz: string): Date | null {
  if (!value) return null;
  const s = value.trim();
  if (!s) return null;
  const hasOffset = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
  let dt = hasOffset ? DateTime.fromISO(s, { setZone: true }) : DateTime.fromISO(s, { zone: tz });
  if (!dt.isValid) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) dt = dt.set({ hour: 9, minute: 0 });
  return dt.toJSDate();
}

/** Formato amigable corto: "vie 19/12 10:00" (u "hoy 18:00" / "mañana 09:00"). */
export function formatShort(date: Date, tz: string, now: Date = new Date()): string {
  const dt = DateTime.fromJSDate(date, { zone: tz });
  const today = DateTime.fromJSDate(now, { zone: tz }).startOf('day');
  const diffDays = Math.round(dt.startOf('day').diff(today, 'days').days);
  const hm = dt.toFormat('HH:mm');
  if (diffDays === 0) return `hoy ${hm}`;
  if (diffDays === 1) return `mañana ${hm}`;
  if (diffDays === -1) return `ayer ${hm}`;
  const sameYear = dt.year === today.year;
  return `${WEEKDAYS_SHORT_ES[dt.weekday - 1]} ${dt.toFormat(sameYear ? 'dd/LL' : 'dd/LL/yyyy')} ${hm}`;
}

export type QuickDateOption = 'today18' | 'tom9' | 'mon9' | 'p2h' | 'p1w' | 'none';
export const QUICK_DATE_OPTIONS: readonly QuickDateOption[] = ['today18', 'tom9', 'mon9', 'p2h', 'p1w', 'none'];

export function isQuickDateOption(v: string): v is QuickDateOption {
  return (QUICK_DATE_OPTIONS as readonly string[]).includes(v);
}

/**
 * Resuelve los botones rápidos de fecha.
 *  - today18: hoy 18:00 (si ya pasó, mañana 18:00)
 *  - tom9: mañana 09:00
 *  - mon9: próximo lunes 09:00 (si hoy es lunes, el de la semana que viene)
 *  - p2h: ahora + 2 h
 *  - p1w: `base` (o ahora) + 1 semana
 *  - none: sin fecha
 */
export function resolveQuickDate(option: QuickDateOption, tz: string, now: Date = new Date(), base?: Date | null): Date | null {
  const n = nowIn(tz, now);
  switch (option) {
    case 'today18': {
      let d = n.set({ hour: 18, minute: 0, second: 0, millisecond: 0 });
      if (d <= n) d = d.plus({ days: 1 });
      return d.toJSDate();
    }
    case 'tom9':
      return n.plus({ days: 1 }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 }).toJSDate();
    case 'mon9': {
      const daysUntilMonday = ((8 - n.weekday) % 7) || 7;
      return n.plus({ days: daysUntilMonday }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 }).toJSDate();
    }
    case 'p2h':
      return n.plus({ hours: 2 }).set({ second: 0, millisecond: 0 }).toJSDate();
    case 'p1w': {
      const from = base && base > now ? DateTime.fromJSDate(base, { zone: tz }) : n;
      return from.plus({ weeks: 1 }).set({ second: 0, millisecond: 0 }).toJSDate();
    }
    case 'none':
      return null;
  }
}

export const QUICK_DATE_LABELS: Record<QuickDateOption, string> = {
  today18: 'Hoy 18h',
  tom9: 'Mañana 9h',
  mon9: 'Lunes 9h',
  p2h: '+2h',
  p1w: '+1 sem',
  none: 'Sin fecha',
};

// ---------------------------------------------------------------------------
// Horario laboral, horas de silencio y /silencio
// ---------------------------------------------------------------------------

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** ¿`minute` (minutos desde medianoche) cae en [start, end)? Soporta rangos que cruzan medianoche. */
function inRange(minute: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function isWorkDay(date: Date, cfg: ScheduleConfig): boolean {
  return cfg.workDays.includes(nowIn(cfg.timezone, date).weekday);
}

export function isWithinWorkHours(date: Date, cfg: ScheduleConfig): boolean {
  const dt = nowIn(cfg.timezone, date);
  if (!cfg.workDays.includes(dt.weekday)) return false;
  return inRange(dt.hour * 60 + dt.minute, minutesOf(cfg.workHoursStart), minutesOf(cfg.workHoursEnd));
}

export function isQuietHours(date: Date, cfg: ScheduleConfig): boolean {
  const dt = nowIn(cfg.timezone, date);
  return inRange(dt.hour * 60 + dt.minute, minutesOf(cfg.quietHoursStart), minutesOf(cfg.quietHoursEnd));
}

export function isMuted(mutedUntil: Date | null | undefined, now: Date): boolean {
  return Boolean(mutedUntil && mutedUntil.getTime() > now.getTime());
}

/**
 * ¿Se puede entregar ahora un recordatorio de este ámbito?
 *  - /silencio activo → no
 *  - trabajo → sólo en días y horario laboral
 *  - personal → cualquier momento salvo horas de silencio nocturnas
 */
export function canDeliver(scope: Scope, now: Date, cfg: ScheduleConfig, mutedUntil?: Date | null): boolean {
  if (isMuted(mutedUntil, now)) return false;
  if (scope === 'work') return isWithinWorkHours(now, cfg);
  return !isQuietHours(now, cfg);
}

const SHORT_HORIZON_MS = 2 * 60 * 60_000;
const MAX_EXPLICIT_LATE_MS = 30 * 60_000;

export interface ReminderDeliveryTarget {
  scope: Scope;
  kind: Kind;
  triggerAt: Date;
  referenceAt: Date;
}

/**
 * Evalúa si un recordatorio puntual puede entregarse ahora:
 *  - `/silencio` activo bloquea todo.
 *  - Si `canDeliver` lo permite, sale de inmediato.
 *  - Si `kind === 'reminder'` y no excede 30 min de atraso:
 *      · horizonte corto (`<= 2h` desde creación/actualización) sale incluso en silencio/fuera de horario,
 *      · `personal` con hora objetivo dentro de `quietHours` sale a su hora.
 */
export function canDeliverReminder(
  target: ReminderDeliveryTarget,
  now: Date,
  cfg: ScheduleConfig,
  mutedUntil?: Date | null,
): boolean {
  if (isMuted(mutedUntil, now)) return false;
  if (canDeliver(target.scope, now, cfg, mutedUntil)) return true;
  if (target.kind !== 'reminder') return false;

  const latenessMs = now.getTime() - target.triggerAt.getTime();
  if (latenessMs > MAX_EXPLICIT_LATE_MS) return false;

  const horizonMs = target.triggerAt.getTime() - target.referenceAt.getTime();
  if (horizonMs >= 0 && horizonMs <= SHORT_HORIZON_MS) return true;

  if (target.scope === 'personal' && isQuietHours(target.triggerAt, cfg)) return true;
  return false;
}

export function startOfDay(date: Date, tz: string): Date {
  return nowIn(tz, date).startOf('day').toJSDate();
}

export function endOfDay(date: Date, tz: string): Date {
  return nowIn(tz, date).endOf('day').toJSDate();
}

/** Formato de fecha para la URL de Google Calendar (UTC, YYYYMMDDTHHmmssZ). */
export function gcalDate(date: Date): string {
  return DateTime.fromJSDate(date, { zone: 'utc' }).toFormat("yyyyLLdd'T'HHmmss'Z'");
}
