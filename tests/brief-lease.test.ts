import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pathToFileURL } from 'node:url';
import { briefLockKey, pgBriefLease, type Queryable } from '../src/db/brief-lease.js';
import { PgStore } from '../src/db/store.js';
import { runBriefs, readFeed } from '../src/reminders/briefs.js';
import { googleOwner } from '../src/http/google.js';
import { FakeMessenger } from './helpers/fakes.js';
import { silentLogger } from '../src/logger.js';

/**
 * Pruebas del SQL real de la reserva. Necesitan un motor Postgres y se saltean si no hay ninguno:
 *  - SILO_TEST_DATABASE_URL: Postgres descartable (se usa un esquema temporal propio), o
 *  - SILO_TEST_PGLITE: ruta al módulo de @electric-sql/pglite instalado fuera del repo (motor efímero en memoria).
 * Ninguno agrega dependencias al proyecto.
 */
const url = process.env.SILO_TEST_DATABASE_URL;
const pglite = process.env.SILO_TEST_PGLITE;

type Engine = { db: Queryable; other: Queryable; close(): Promise<void> };

async function open(): Promise<Engine> {
  if (url) {
    const pg = (await import('pg')).default;
    const schema = 'brief_lease_' + process.pid + '_' + Date.now();
    const admin = new pg.Pool({ connectionString: url, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const make = () => new pg.Pool({ connectionString: url, max: 4, options: `-c search_path=${schema}` });
    const a = make();
    const b = make();
    await a.query('CREATE TABLE settings (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    return {
      db: a,
      other: b,
      async close() {
        await a.end();
        await b.end();
        await admin.query(`DROP SCHEMA ${schema} CASCADE`);
        await admin.end();
      },
    };
  }
  const { PGlite } = (await import(pathToFileURL(pglite!).href)) as { PGlite: new () => Queryable & { close(): Promise<void> } };
  const db = new PGlite();
  await db.query('CREATE TABLE settings (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  return { db, other: db, close: () => db.close() };
}

describe.skipIf(!url && !pglite)('reserva de resúmenes sobre Postgres real', () => {
  let engine: Engine;
  const now = new Date();
  const value = async (key: string) =>
    ((await engine.db.query('SELECT value FROM settings WHERE key = $1', [key])).rows[0] as { value: unknown } | undefined)?.value ?? null;
  /** Vence la reserva en el reloj de la base (sin depender del reloj del proceso). */
  const expire = (owner: string) =>
    engine.db.query(
      `UPDATE settings SET value = jsonb_set(value, '{until}', to_jsonb(now() - interval '1 second')) WHERE key = $1`,
      [briefLockKey(owner)],
    );

  beforeAll(async () => {
    engine = await open();
  });
  afterAll(async () => engine?.close());
  beforeEach(async () => {
    await engine.db.query('DELETE FROM settings');
  });

  it('solo una toma gana, incluso en paralelo y desde otra conexión', async () => {
    const a = pgBriefLease(engine.db);
    const b = pgBriefLease(engine.other);
    const tokens = await Promise.all(
      Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).acquire('o', 60_000, now)),
    );
    expect(tokens.filter(Boolean)).toHaveLength(1);
    expect(await b.acquire('o', 60_000, now)).toBeNull();
    expect(await a.acquire('otro-dueño', 60_000, now)).toBeTruthy();
  });

  it('toma una reserva vencida según el reloj de la base, o una liberada en formato anterior', async () => {
    const a = pgBriefLease(engine.db);
    const first = await a.acquire('o', 60_000, now);
    await expire('o');
    // El reloj del proceso no importa: aunque diga que aún es "antes", la base decide.
    const second = await a.acquire('o', 60_000, new Date(0));
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    await engine.db.query(`UPDATE settings SET value = 'null'::jsonb WHERE key = $1`, [briefLockKey('o')]);
    expect(await a.acquire('o', 60_000, now)).toBeTruthy();
  });

  it('renueva y libera solo con el token propio y vigente', async () => {
    const a = pgBriefLease(engine.db);
    const mine = (await a.acquire('o', 60_000, now))!;
    expect(await a.renew('o', 'ajeno', 60_000, now)).toBe(false);
    expect(await a.renew('o', mine, 60_000, now)).toBe(true);
    await a.release('o', 'ajeno');
    expect(await value(briefLockKey('o'))).toMatchObject({ token: mine });
    await expire('o');
    expect(await a.renew('o', mine, 60_000, now)).toBe(false);
    const theirs = (await a.acquire('o', 60_000, now))!;
    await a.release('o', mine); // la liberación tardía de la reserva vieja no borra la nueva
    expect(await value(briefLockKey('o'))).toMatchObject({ token: theirs });
    await a.release('o', theirs);
    expect(await value(briefLockKey('o'))).toBeNull();
  });

  it('escribe solo con la reserva vigente y, con guarda, solo si el valor no cambió', async () => {
    const a = pgBriefLease(engine.db);
    const mine = (await a.acquire('o', 60_000, now))!;
    expect(await a.write('o', mine, { s: { n: 1 }, f: 'x' }, now)).toBe(true);
    expect(await value('s')).toEqual({ n: 1 });
    expect(await a.write('o', mine, { f: 'y', s: { n: 2 } }, now, { key: 'f', value: 'x' })).toBe(true);
    expect(await a.write('o', mine, { f: 'z', s: { n: 3 } }, now, { key: 'f', value: 'x' })).toBe(false);
    expect(await a.write('o', mine, { g: 1 }, now, { key: 'ausente', value: null })).toBe(true);
    expect([await value('f'), await value('s')]).toEqual(['y', { n: 2 }]);
    expect(await a.write('o', mine, { s: null }, now)).toBe(true);
    expect(await value('s')).toBeNull();

    await expire('o');
    expect(await a.write('o', mine, { s: { n: 9 } }, now)).toBe(false);
    const theirs = (await a.acquire('o', 60_000, now))!;
    expect(await a.write('o', mine, { s: { n: 9 } }, now)).toBe(false);
    expect(await a.write('o', theirs, { s: { n: 10 } }, now)).toBe(true);
    expect(await value('s')).toEqual({ n: 10 });
    await expect(a.write('o', theirs, { [briefLockKey('o')]: null }, now)).rejects.toThrow();
  });

  describe('runBriefs de punta a punta con PgStore', () => {
    const owner = googleOwner({ method: 'token' });
    beforeEach(() => {
      vi.stubEnv('GOOGLE_TELEGRAM_OWNER', owner);
      vi.stubEnv('GOOGLE_VAULT_KEY', Buffer.alloc(32, 7).toString('base64'));
    });
    afterEach(() => vi.unstubAllEnvs());

    const deps = (messenger: FakeMessenger) => ({
      store: new PgStore(engine.db as never),
      messenger,
      logger: silentLogger,
      chatId: 1,
      // Jueves 09:00 en Buenos Aires; la reserva usa el reloj de la base, no este.
      now: () => new Date('2026-12-17T09:00:00-03:00'),
      schedule: {
        timezone: 'America/Argentina/Buenos_Aires',
        quietHoursStart: '23:00',
        quietHoursEnd: '07:00',
        workHoursStart: '08:00',
        workHoursEnd: '18:00',
        workDays: [1, 2, 3, 4, 5],
      },
    });
    const multipart = Array.from({ length: 6 }, (_, i) => 'Línea ' + i + ' ' + '&'.repeat(560)).join('\n');

    it('entrega web y Telegram, guarda el estado y libera la reserva', async () => {
      const store = new PgStore(engine.db as never);
      await store.setSetting('brief:' + owner, { times: ['09:00'], channel: 'both' });
      const messenger = new FakeMessenger();
      await runBriefs(deps(messenger), { summary: async () => multipart, meetings: async () => [] }, pgBriefLease(engine.db));
      expect(messenger.messages.length).toBeGreaterThan(1);
      expect(await readFeed(store, owner)).toHaveLength(1);
      expect(JSON.stringify(await value('brief-delivery:' + owner))).toContain('"done":true');
      expect(await value(briefLockKey(owner))).toBeNull();
    });

    it('si otra instancia toma la reserva entre fragmentos, no envía más ni pisa su estado', async () => {
      const store = new PgStore(engine.db as never);
      await store.setSetting('brief:' + owner, { times: ['09:00'], channel: 'telegram' });
      const messenger = new FakeMessenger();
      const original = messenger.send.bind(messenger);
      let calls = 0;
      vi.spyOn(messenger, 'send').mockImplementation(async (...args) => {
        const r = await original(...args);
        if (++calls === 1) {
          await expire(owner);
          const other = pgBriefLease(engine.other);
          const theirs = (await other.acquire(owner, 60_000, new Date()))!;
          expect(await other.write(owner, theirs, { ['brief-delivery:' + owner]: { v: 2, items: {}, marca: 'otra' } }, new Date())).toBe(true);
        }
        return r;
      });
      await runBriefs(deps(messenger), { summary: async () => multipart, meetings: async () => [] }, pgBriefLease(engine.db));
      expect(messenger.messages).toHaveLength(1);
      expect(await value('brief-delivery:' + owner)).toEqual({ v: 2, items: {}, marca: 'otra' });
      expect(await value(briefLockKey(owner))).toMatchObject({ token: expect.any(String) });
    });
  });
});
