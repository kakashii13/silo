import { randomUUID } from 'node:crypto';
import type { Store } from '../domain.js';

/**
 * Reserva por dueño para los resúmenes programados. Garantiza que, entre instancias, solo quien tiene
 * la reserva vigente escriba el estado de entregas y el feed.
 *
 * Las operaciones devuelven `false`/`null` cuando la reserva no es propia o venció; quien llama debe
 * abandonar la corrida sin escribir nada más.
 */
export interface BriefLease {
  /** Toma la reserva si está libre o vencida. Devuelve el token propio o `null`. */
  acquire(owner: string, ttlMs: number, now: Date): Promise<string | null>;
  /** Extiende la reserva solo si sigue siendo propia y vigente. */
  renew(owner: string, token: string, ttlMs: number, now: Date): Promise<boolean>;
  /**
   * Escribe ajustes solo si la reserva sigue siendo propia y vigente. Con `guard`, además exige que ese
   * ajuste conserve el valor leído antes (comparar-y-escribir; ausente equivale a `null`).
   */
  write(
    owner: string,
    token: string,
    entries: Record<string, unknown>,
    now: Date,
    guard?: { key: string; value: unknown },
  ): Promise<boolean>;
  /** Libera solo la reserva propia. */
  release(owner: string, token: string): Promise<void>;
}

export const briefLockKey = (owner: string) => 'brief-lock:' + owner;

/** Lo mínimo de `pg.Pool` que se usa (también lo cumple un motor de prueba como PGlite). */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/**
 * Reserva atómica sobre la tabla `settings` (key PK, value jsonb, updated_at). Cada operación es una
 * única sentencia condicional y usa el reloj de la base (`now()`), no el del proceso: así no importa
 * la deriva entre instancias. No mantiene conexiones abiertas entre sentencias (ni durante la red).
 *
 * `write` bloquea la fila de la reserva (FOR UPDATE) solo durante su propia sentencia: una toma
 * concurrente espera y, al revés, si otra instancia tomó la reserva antes, la condición falla y no se
 * escribe nada.
 */
export function pgBriefLease(db: Queryable): BriefLease {
  return {
    async acquire(owner, ttlMs) {
      const token = randomUUID();
      const { rows } = await db.query(
        `INSERT INTO settings (key, value, updated_at)
         VALUES ($1, jsonb_build_object('token', $2::text, 'until', now() + $3::int * interval '1 millisecond'), now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
         WHERE jsonb_typeof(settings.value) IS DISTINCT FROM 'object'
            OR settings.value->>'token' IS NULL
            OR settings.value->>'until' IS NULL
            OR (settings.value->>'until')::timestamptz <= now()
         RETURNING key`,
        [briefLockKey(owner), token, Math.round(ttlMs)],
      );
      return rows.length ? token : null;
    },
    async renew(owner, token, ttlMs) {
      const { rows } = await db.query(
        `UPDATE settings
            SET value = jsonb_build_object('token', $2::text, 'until', now() + $3::int * interval '1 millisecond'),
                updated_at = now()
          WHERE key = $1 AND jsonb_typeof(value) = 'object'
            AND value->>'token' = $2::text
            AND (value->>'until')::timestamptz > now()
         RETURNING key`,
        [briefLockKey(owner), token, Math.round(ttlMs)],
      );
      return rows.length > 0;
    },
    async write(owner, token, entries, _now, guard) {
      const keys = Object.keys(entries);
      if (!keys.length) return true;
      if (keys.includes(briefLockKey(owner))) throw new Error('No se puede escribir la reserva');
      const { rows } = await db.query(
        `WITH lease AS (
           SELECT 1 FROM settings
            WHERE key = $1 AND jsonb_typeof(value) = 'object'
              AND value->>'token' = $2::text
              AND (value->>'until')::timestamptz > now()
            FOR UPDATE
         ), guarded AS (
           SELECT 1 WHERE $4::text IS NULL
              OR COALESCE((SELECT value FROM settings WHERE key = $4::text FOR UPDATE), 'null'::jsonb) = $5::jsonb
         )
         INSERT INTO settings (key, value, updated_at)
         SELECT e.key, e.value, now() FROM jsonb_each($3::jsonb) AS e, lease, guarded
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
         RETURNING key`,
        [
          briefLockKey(owner),
          token,
          JSON.stringify(entries),
          guard ? guard.key : null,
          guard ? JSON.stringify(guard.value ?? null) : 'null',
        ],
      );
      return rows.length === keys.length;
    },
    async release(owner, token) {
      await db.query(
        `DELETE FROM settings WHERE key = $1 AND jsonb_typeof(value) = 'object' AND value->>'token' = $2::text`,
        [briefLockKey(owner), token],
      );
    },
  };
}

type Lock = { token: string; until: string };

/**
 * Variante sobre `Store` (get/set sin atomicidad) para pruebas y entornos sin Postgres directo.
 * Usa el reloj del proceso; la relectura reduce la ventana de carrera pero no la elimina.
 * En producción `index.ts` inyecta `pgBriefLease`.
 */
export function storeBriefLease(store: Store): BriefLease {
  const valid = async (owner: string, token: string, now: Date) => {
    const current = await store.getSetting<Lock>(briefLockKey(owner));
    return current?.token === token && Date.parse(current.until) > now.getTime();
  };
  return {
    async acquire(owner, ttlMs, now) {
      const current = await store.getSetting<Lock>(briefLockKey(owner));
      if (current && Date.parse(current.until) > now.getTime()) return null;
      const token = randomUUID();
      await store.setSetting(briefLockKey(owner), { token, until: new Date(now.getTime() + ttlMs).toISOString() });
      return (await store.getSetting<Lock>(briefLockKey(owner)))?.token === token ? token : null;
    },
    async renew(owner, token, ttlMs, now) {
      if (!(await valid(owner, token, now))) return false;
      await store.setSetting(briefLockKey(owner), { token, until: new Date(now.getTime() + ttlMs).toISOString() });
      return true;
    },
    async write(owner, token, entries, now, guard) {
      if (!(await valid(owner, token, now))) return false;
      if (guard && JSON.stringify((await store.getSetting(guard.key)) ?? null) !== JSON.stringify(guard.value ?? null))
        return false;
      for (const [key, value] of Object.entries(entries)) await store.setSetting(key, value);
      return true;
    },
    async release(owner, token) {
      if ((await store.getSetting<Lock>(briefLockKey(owner)))?.token === token)
        await store.setSetting(briefLockKey(owner), null);
    },
  };
}
