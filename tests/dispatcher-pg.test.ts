import { GrammyError } from 'grammy';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleConfig } from '../src/config.js';
import type { Pool } from '../src/db/pool.js';
import { PgStore } from '../src/db/store.js';
import { REMINDER_DISPATCH_STATE_KEY } from '../src/domain.js';
import { silentLogger } from '../src/logger.js';
import { dispatchReminders, MUTED_UNTIL_KEY, REMINDER_LEASE_MS } from '../src/reminders/dispatcher.js';
import { FakeMessenger } from './helpers/fakes.js';

/**
 * Pruebas de integración del dispatcher y PgStore contra PostgreSQL real usando dos conexiones
 * independientes (storeA / storeB). Opt-in vía SILO_TEST_DATABASE_URL (igual que tests/brief-lease.test.ts).
 */
const url = process.env.SILO_TEST_DATABASE_URL;

const TZ = 'America/Argentina/Buenos_Aires';
const schedule: ScheduleConfig = {
  timezone: TZ,
  workHoursStart: '08:30',
  workHoursEnd: '19:30',
  workDays: [1, 2, 3, 4, 5],
  quietHoursStart: '23:00',
  quietHoursEnd: '07:30',
};
const ar = (isoLocal: string) => new Date(`${isoLocal}-03:00`);
const plusMs = (d: Date, ms: number) => new Date(d.getTime() + ms);

type PgEngine = {
  poolA: Pool;
  poolB: Pool;
  storeA: PgStore;
  storeB: PgStore;
  reset(): Promise<void>;
  close(): Promise<void>;
};

async function openPgEngine(connectionString: string): Promise<PgEngine> {
  const pg = (await import('pg')).default;
  const schema = `reminder_pg_${process.pid}_${Date.now()}`;
  const admin = new pg.Pool({ connectionString, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);

  const makePool = () =>
    new pg.Pool({
      connectionString,
      max: 4,
      options: `-c search_path=${schema}`,
    });

  const poolA = makePool();
  const poolB = makePool();

  await poolA.query(`
    CREATE TABLE raw_captures (
      id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source               TEXT NOT NULL DEFAULT 'telegram',
      external_message_ids TEXT[] NOT NULL DEFAULT '{}',
      raw_text             TEXT,
      forwarded_meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
      status               TEXT NOT NULL DEFAULT 'pending',
      error_message        TEXT,
      retry_count          INT NOT NULL DEFAULT 0,
      created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
      processed_at         TIMESTAMPTZ
    );

    CREATE TABLE projects (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      scope       TEXT NOT NULL CHECK (scope IN ('work', 'personal')),
      name        TEXT NOT NULL,
      slug        TEXT NOT NULL UNIQUE,
      description TEXT,
      aliases     TEXT[] NOT NULL DEFAULT '{}',
      is_active   BOOLEAN NOT NULL DEFAULT true,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE items (
      id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      capture_id              UUID REFERENCES raw_captures (id) ON DELETE SET NULL,
      scope                   TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('work', 'personal')),
      kind                    TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('task', 'reminder', 'idea', 'note', 'doc')),
      status                  TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'archived', 'needs_review')),
      title                   TEXT NOT NULL,
      summary                 TEXT,
      body_md                 TEXT,
      project_id              UUID REFERENCES projects (id) ON DELETE SET NULL,
      tags                    TEXT[] NOT NULL DEFAULT '{}',
      people                  TEXT[] NOT NULL DEFAULT '{}',
      priority                TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
      due_at                  TIMESTAMPTZ,
      remind_at               TIMESTAMPTZ,
      confidence              REAL,
      telegram_chat_id        BIGINT,
      telegram_receipt_msg_id BIGINT,
      created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE reminders (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id      UUID NOT NULL REFERENCES items (id) ON DELETE CASCADE,
      trigger_at   TIMESTAMPTZ NOT NULL,
      status       TEXT NOT NULL DEFAULT 'scheduled'
                   CHECK (status IN ('scheduled', 'sent', 'snoozed', 'done', 'cancelled')),
      attempts     INT NOT NULL DEFAULT 0,
      last_sent_at TIMESTAMPTZ,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX reminders_status_trigger_idx ON reminders (status, trigger_at);
    CREATE INDEX reminders_item_idx ON reminders (item_id);

    CREATE TABLE settings (
      key        TEXT PRIMARY KEY,
      value      JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  return {
    poolA,
    poolB,
    storeA: new PgStore(poolA),
    storeB: new PgStore(poolB),
    async reset() {
      await poolA.query('TRUNCATE reminders, items, projects, raw_captures, settings RESTART IDENTITY CASCADE');
    },
    async close() {
      await poolA.end();
      await poolB.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}

describe.skipIf(!url)('PgStore y dispatcher de recordatorios sobre Postgres real (2 conexiones)', () => {
  let engine: PgEngine;

  beforeAll(async () => {
    engine = await openPgEngine(url!);
  });

  afterAll(async () => {
    await engine?.close();
  });

  beforeEach(async () => {
    await engine.reset();
  });

  async function readReminderRow(id: string) {
    const { rows } = await engine.poolA.query<{
      id: string;
      status: string;
      attempts: number;
      trigger_at: Date;
      last_sent_at: Date | null;
    }>('SELECT id::text, status, attempts, trigger_at, last_sent_at FROM reminders WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  async function readDispatchState() {
    return engine.storeA.getSetting<{
      reminders: Record<
        string,
        {
          itemId?: string;
          ownerToken?: string;
          leaseToken?: string;
          leaseUntil?: string;
          nextRetryAt?: string;
          lastError?: string;
          permanentFailure?: boolean;
        }
      >;
    }>(REMINDER_DISPATCH_STATE_KEY);
  }

  it('serializa claims concurrentes entre dos conexiones sin entregas duplicadas', async () => {
    const t0 = ar('2026-12-15T10:00:00');
    const item1 = await engine.storeA.insertItem({
      scope: 'personal',
      kind: 'reminder',
      status: 'open',
      title: 'Concurrente 1',
      remind_at: t0,
    });
    const rem1 = await engine.storeA.scheduleReminder(item1.id, t0);
    const item2 = await engine.storeB.insertItem({
      scope: 'work',
      kind: 'reminder',
      status: 'open',
      title: 'Concurrente 2',
      remind_at: t0,
    });
    const rem2 = await engine.storeB.scheduleReminder(item2.id, t0);

    const claims = await Promise.all(
      Array.from({ length: 8 }, (_, idx) => {
        const store = idx % 2 === 0 ? engine.storeA : engine.storeB;
        return store.claimReminders([rem1.id, rem2.id], `worker-${idx}`, t0, REMINDER_LEASE_MS);
      }),
    );

    const nonEmpty = claims.filter((c) => c.length > 0);
    expect(nonEmpty).toHaveLength(1);
    expect(nonEmpty[0]!.map((d) => d.reminder.id).sort()).toEqual([rem1.id, rem2.id].sort());
  });

  it('impide que markRemindersSent o failReminders tardíos en conexión A pisen a conexión B o a pospuestos', async () => {
    const t0 = ar('2026-12-15T10:00:00');
    const item = await engine.storeA.insertItem({
      scope: 'personal',
      kind: 'reminder',
      status: 'open',
      title: 'Reserva disputada PG',
      remind_at: t0,
    });
    const rem = await engine.storeA.scheduleReminder(item.id, t0);

    // Conexión A toma la reserva por 60s
    expect(await engine.storeA.claimReminders([rem.id], 'conn-a', t0, 60_000)).toHaveLength(1);

    // Vence la reserva de A y conexión B toma la nueva reserva
    const tAfterExpiry = plusMs(t0, 61_000);
    expect(await engine.storeB.claimReminders([rem.id], 'conn-b', tAfterExpiry, 120_000)).toHaveLength(1);

    // Confirmación y fallo tardíos de A NO pisan la reserva activa de B
    await engine.storeA.markRemindersSent([rem.id], tAfterExpiry, 'conn-a');
    await engine.storeA.failReminders([rem.id], {
      at: tAfterExpiry,
      nextRetryAt: plusMs(tAfterExpiry, 30_000),
      permanent: true,
      error: 'fallo-obsoleto-a',
      leaseToken: 'conn-a',
    });

    expect(await readReminderRow(rem.id)).toMatchObject({ status: 'scheduled', attempts: 0 });
    expect((await readDispatchState())?.reminders[rem.id]?.leaseToken).toBe('conn-b');

    // Conexión B libera posponiendo por rate limit (ya no queda leaseToken activo, pero el estado es de B)
    const deferUntil = plusMs(tAfterExpiry, 180_000);
    await engine.storeB.releaseReminders([rem.id], 'conn-b', tAfterExpiry, deferUntil);
    expect((await readDispatchState())?.reminders[rem.id]?.leaseToken).toBeUndefined();
    expect((await readDispatchState())?.reminders[rem.id]?.nextRetryAt).toBe(deferUntil.toISOString());

    // Incluso sin reserva activa ("ya no existe reserva"), A sigue bloqueado para fallar o confirmar
    await engine.storeA.failReminders([rem.id], {
      at: plusMs(t0, 10_000),
      nextRetryAt: plusMs(t0, 20_000),
      permanent: true,
      error: 'fallo-sin-reserva-a',
      leaseToken: 'conn-a',
    });
    await engine.storeA.markRemindersSent([rem.id], tAfterExpiry, 'conn-a');

    expect(await readReminderRow(rem.id)).toMatchObject({ status: 'scheduled', attempts: 0 });
    expect((await readDispatchState())?.reminders[rem.id]?.nextRetryAt).toBe(deferUntil.toISOString());
    expect((await readDispatchState())?.reminders[rem.id]?.permanentFailure).toBeUndefined();

    // Pasado deferUntil, conexión B reclama, envía y si en paralelo se pospone a futuro in-place o nuevo snoozed, no lo pisa
    const tReady = plusMs(deferUntil, 1_000);
    expect(await engine.storeB.claimReminders([rem.id], 'conn-b-2', tReady, 120_000)).toHaveLength(1);
    const futureSnooze = await engine.storeA.scheduleReminder(item.id, plusMs(tReady, 3_600_000), 'snoozed');
    await engine.storeB.markRemindersSent([rem.id], tReady, 'conn-b-2');

    expect(await readReminderRow(rem.id)).toMatchObject({ status: 'cancelled' });
    expect(await readReminderRow(futureSnooze.id)).toMatchObject({ status: 'snoozed', attempts: 0 });
  });

  it('pagina en SQL real con timestamps de microsegundos sobre >500 laborales retenidos y entrega el 501+ elegible', async () => {
    const saturday = ar('2026-12-19T11:00:00');
    const workTrigger = ar('2026-12-19T09:00:00');
    const personalTrigger = ar('2026-12-19T10:30:00');

    // Insertamos 520 ítems laborales retenidos con timestamps en microsegundos (incluyendo colisiones dentro del mismo ms)
    await engine.poolA.query(
      `WITH ins_items AS (
         INSERT INTO items (scope, kind, status, title, remind_at, created_at, updated_at)
         SELECT 'work', 'reminder', 'open', 'Retenido PG ' || g, $1::timestamptz,
                $1::timestamptz + (g * interval '100 microseconds'),
                $1::timestamptz + (g * interval '100 microseconds')
           FROM generate_series(1, 520) AS g
         RETURNING id, created_at
       )
       INSERT INTO reminders (item_id, trigger_at, status, created_at)
       SELECT id, $1::timestamptz, 'scheduled', created_at FROM ins_items`,
      [workTrigger],
    );

    const pItem1 = await engine.storeA.insertItem({
      scope: 'personal',
      kind: 'reminder',
      status: 'open',
      title: 'Personal PG 521',
      remind_at: personalTrigger,
    });
    const pRem1 = await engine.storeA.scheduleReminder(pItem1.id, personalTrigger);

    const pItem2 = await engine.storeB.insertItem({
      scope: 'personal',
      kind: 'reminder',
      status: 'open',
      title: 'Personal PG 522',
      remind_at: personalTrigger,
    });
    const pRem2 = await engine.storeB.scheduleReminder(pItem2.id, personalTrigger);

    const messenger = new FakeMessenger();
    const sent = await dispatchReminders({
      store: engine.storeA,
      messenger,
      logger: silentLogger,
      schedule,
      chatId: 99,
      now: () => saturday,
    });

    expect(sent).toBe(2);
    expect(messenger.messages).toHaveLength(1);
    expect(messenger.messages[0]!.text).toContain('Personal PG 521');
    expect(messenger.messages[0]!.text).toContain('Personal PG 522');
    expect(await readReminderRow(pRem1.id)).toMatchObject({ status: 'sent', attempts: 1 });
    expect(await readReminderRow(pRem2.id)).toMatchObject({ status: 'sent', attempts: 1 });

    const { rows: retainedCounts } = await engine.poolB.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM reminders WHERE status = 'scheduled' AND attempts = 0`,
    );
    expect(Number(retainedCounts[0]!.n)).toBe(520);
  });

  it('coordina dos instancias reales (storeA y storeB) ante split 400, cambio de reserva y /silencio', async () => {
    let current = ar('2026-12-15T10:00:00');
    const itemA = await engine.storeA.insertItem({
      scope: 'personal',
      kind: 'reminder',
      status: 'open',
      title: 'Sobrevive al split',
      remind_at: current,
    });
    const remA = await engine.storeA.scheduleReminder(itemA.id, current);

    const itemB = await engine.storeA.insertItem({
      scope: 'personal',
      kind: 'reminder',
      status: 'open',
      title: 'Tomado por instancia B',
      remind_at: current,
    });
    const remB = await engine.storeA.scheduleReminder(itemB.id, current);

    const itemC = await engine.storeA.insertItem({
      scope: 'personal',
      kind: 'reminder',
      status: 'open',
      title: 'Silenciado tras primer individual',
      remind_at: current,
    });
    const remC = await engine.storeA.scheduleReminder(itemC.id, current);

    const messengerA = new FakeMessenger();
    let call = 0;
    vi.spyOn(messengerA, 'send').mockImplementation(async (chatId, text, keyboard) => {
      call += 1;
      if (call === 1) {
        // Durante el fallo 400 del lote agrupado, forzamos vencimiento solo de remB en BD y conexión B lo reclama
        await engine.poolB.query(
          `UPDATE settings
              SET value = jsonb_set(value, ARRAY['reminders', $2::text, 'leaseUntil'], to_jsonb(($3::timestamptz)::text))
            WHERE key = $1`,
          [REMINDER_DISPATCH_STATE_KEY, remB.id, plusMs(current, -1_000).toISOString()],
        );
        const stolen = await engine.storeB.claimReminders([remB.id], 'instance-b-token', current, REMINDER_LEASE_MS);
        expect(stolen).toHaveLength(1);

        throw new GrammyError(
          'sendMessage failed',
          { ok: false, error_code: 400, description: 'Bad Request: BUTTON_DATA_INVALID' },
          'sendMessage',
          { chat_id: chatId, text },
        );
      }
      // Se entrega el primer individual (`itemA`), e inmediatamente desde conexión B entra /silencio
      const msgId = 5000 + call;
      messengerA.messages.push({ chatId, messageId: msgId, text, ...(keyboard ? { keyboard } : {}), edited: false });
      current = plusMs(current, 2_000);
      await engine.storeB.setSetting(MUTED_UNTIL_KEY, plusMs(current, 30 * 60_000).toISOString());
      return msgId;
    });

    const sentByA = await dispatchReminders({
      store: engine.storeA,
      messenger: messengerA,
      logger: silentLogger,
      schedule,
      chatId: 77,
      now: () => current,
    });

    expect(sentByA).toBe(1);
    expect(messengerA.messages).toHaveLength(1);
    expect(messengerA.messages[0]!.text).toContain('Sobrevive al split');

    expect(await readReminderRow(remA.id)).toMatchObject({ status: 'sent', attempts: 1 });
    expect(await readReminderRow(remB.id)).toMatchObject({ status: 'scheduled', attempts: 0 });
    expect(await readReminderRow(remC.id)).toMatchObject({ status: 'scheduled', attempts: 0 });
    expect((await readDispatchState())?.reminders[remB.id]?.leaseToken).toBe('instance-b-token');
  });
});
