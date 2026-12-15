import { describe, expect, it } from 'vitest';
import type { ScheduleConfig } from '../src/config.js';
import {
  canDeliver,
  formatShort,
  isMuted,
  isQuietHours,
  isWithinWorkHours,
  parseLocalDateTime,
  resolveQuickDate,
} from '../src/time.js';

const TZ = 'America/Argentina/Buenos_Aires'; // UTC-3 sin horario de verano
const cfg: ScheduleConfig = {
  timezone: TZ,
  workHoursStart: '08:30',
  workHoursEnd: '19:30',
  workDays: [1, 2, 3, 4, 5],
  quietHoursStart: '23:00',
  quietHoursEnd: '07:30',
};
/** Helper: hora local de Buenos Aires → Date */
const ar = (isoLocal: string) => new Date(`${isoLocal}-03:00`);

describe('horario laboral', () => {
  it('martes 10:00 está dentro; 08:29 y 19:30 fuera', () => {
    expect(isWithinWorkHours(ar('2026-12-15T10:00:00'), cfg)).toBe(true);
    expect(isWithinWorkHours(ar('2026-12-15T08:29:00'), cfg)).toBe(false);
    expect(isWithinWorkHours(ar('2026-12-15T08:30:00'), cfg)).toBe(true);
    expect(isWithinWorkHours(ar('2026-12-15T19:30:00'), cfg)).toBe(false);
  });

  it('sábado nunca es laboral', () => {
    expect(isWithinWorkHours(ar('2026-12-19T11:00:00'), cfg)).toBe(false);
  });

  it('usa la zona horaria configurada, no UTC', () => {
    // 12:00 UTC = 09:00 en Buenos Aires
    expect(isWithinWorkHours(new Date('2026-12-15T12:00:00Z'), cfg)).toBe(true);
    // 23:00 UTC = 20:00 local → fuera de horario
    expect(isWithinWorkHours(new Date('2026-12-15T23:00:00Z'), cfg)).toBe(false);
  });
});

describe('horas de silencio y /silencio', () => {
  it('rango que cruza medianoche', () => {
    expect(isQuietHours(ar('2026-12-15T23:30:00'), cfg)).toBe(true);
    expect(isQuietHours(ar('2026-12-16T03:00:00'), cfg)).toBe(true);
    expect(isQuietHours(ar('2026-12-16T07:30:00'), cfg)).toBe(false);
    expect(isQuietHours(ar('2026-12-16T15:00:00'), cfg)).toBe(false);
  });

  it('isMuted compara contra ahora', () => {
    const now = ar('2026-12-15T10:00:00');
    expect(isMuted(null, now)).toBe(false);
    expect(isMuted(ar('2026-12-15T12:00:00'), now)).toBe(true);
    expect(isMuted(ar('2026-12-15T09:00:00'), now)).toBe(false);
  });

  it('canDeliver: trabajo sólo en horario laboral, personal salvo de noche, nada si está silenciado', () => {
    const tueMorning = ar('2026-12-15T10:00:00');
    const tueNight = ar('2026-12-15T21:00:00');
    const satNoon = ar('2026-12-19T12:00:00');
    const lateNight = ar('2026-12-16T01:00:00');
    expect(canDeliver('work', tueMorning, cfg)).toBe(true);
    expect(canDeliver('work', tueNight, cfg)).toBe(false);
    expect(canDeliver('work', satNoon, cfg)).toBe(false);
    expect(canDeliver('personal', satNoon, cfg)).toBe(true);
    expect(canDeliver('personal', tueNight, cfg)).toBe(true);
    expect(canDeliver('personal', lateNight, cfg)).toBe(false);
    expect(canDeliver('personal', satNoon, cfg, ar('2026-12-19T13:00:00'))).toBe(false);
  });
});

describe('resolución de fechas', () => {
  it('parseLocalDateTime interpreta hora local en la zona configurada', () => {
    expect(parseLocalDateTime('2026-12-19T10:00', TZ)?.toISOString()).toBe('2026-12-19T13:00:00.000Z');
  });

  it('respeta offsets explícitos y asume 09:00 si sólo hay fecha', () => {
    expect(parseLocalDateTime('2026-12-19T10:00:00Z', TZ)?.toISOString()).toBe('2026-12-19T10:00:00.000Z');
    expect(parseLocalDateTime('2026-12-19', TZ)?.toISOString()).toBe('2026-12-19T12:00:00.000Z');
  });

  it('devuelve null en vacío o inválido', () => {
    expect(parseLocalDateTime(null, TZ)).toBeNull();
    expect(parseLocalDateTime('', TZ)).toBeNull();
    expect(parseLocalDateTime('el viernes', TZ)).toBeNull();
  });

  it('botones rápidos', () => {
    const now = ar('2026-12-15T10:00:00'); // martes
    expect(resolveQuickDate('today18', TZ, now)?.toISOString()).toBe('2026-12-15T21:00:00.000Z');
    expect(resolveQuickDate('tom9', TZ, now)?.toISOString()).toBe('2026-12-16T12:00:00.000Z');
    expect(resolveQuickDate('mon9', TZ, now)?.toISOString()).toBe('2026-12-21T12:00:00.000Z');
    expect(resolveQuickDate('p2h', TZ, now)?.toISOString()).toBe('2026-12-15T15:00:00.000Z');
    expect(resolveQuickDate('p1w', TZ, now)?.toISOString()).toBe('2026-12-22T13:00:00.000Z');
    expect(resolveQuickDate('none', TZ, now)).toBeNull();
  });

  it('"Hoy 18h" pasada las 18 salta a mañana; "Lunes" desde un lunes va al siguiente', () => {
    expect(resolveQuickDate('today18', TZ, ar('2026-12-15T19:00:00'))?.toISOString()).toBe('2026-12-16T21:00:00.000Z');
    expect(resolveQuickDate('mon9', TZ, ar('2026-12-14T08:00:00'))?.toISOString()).toBe('2026-12-21T12:00:00.000Z');
  });

  it('+1 sem se suma a la fecha base futura si existe', () => {
    const now = ar('2026-12-15T10:00:00');
    const base = ar('2026-12-18T09:00:00');
    expect(resolveQuickDate('p1w', TZ, now, base)?.toISOString()).toBe('2026-12-25T12:00:00.000Z');
  });

  it('formatShort usa hoy/mañana y día abreviado', () => {
    const now = ar('2026-12-15T10:00:00');
    expect(formatShort(ar('2026-12-15T18:00:00'), TZ, now)).toBe('hoy 18:00');
    expect(formatShort(ar('2026-12-16T09:00:00'), TZ, now)).toBe('mañana 09:00');
    expect(formatShort(ar('2026-12-18T10:00:00'), TZ, now)).toBe('vie 18/12 10:00');
  });
});
