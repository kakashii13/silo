import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { GrammyError } from 'grammy';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { ScheduleConfig } from '../src/config.js';
import type { Pool, PoolClient } from '../src/db/pool.js';
import { PgStore } from '../src/db/store.js';
import { MAX_REMINDER_ATTEMPTS, REMINDER_DISPATCH_STATE_KEY, type Item, type Reminder } from '../src/domain.js';
import { silentLogger } from '../src/logger.js';
import {
  BASE_RETRY_DELAY_MS,
  buildReminderMessages,
  classifySendError,
  computeRetryDelayMs,
  dispatchReminders,
  MUTED_UNTIL_KEY,
  REMINDER_LEASE_MS,
} from '../src/reminders/dispatcher.js';
import { FakeMessenger, FakeStore, makeItem } from './helpers/fakes.js';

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

function createClock(initial: Date) {
  let current = initial;
  return {
    now: () => current,
    set: (d: Date) => {
      current = d;
    },
    advanceMs: (ms: number) => {
      current = new Date(current.getTime() + ms);
      return current;
    },
  };
}

async function setup(initialNow: Date) {
  const clock = createClock(initialNow);
  const store = new FakeStore();
  const messenger = new FakeMessenger();
  const deps = { store, messenger, logger: silentLogger, schedule, chatId: 42, now: clock.now };
  const add = async (title: string, scope: 'work' | 'personal', at: Date, kind: 'reminder' | 'task' = 'reminder') => {
    const item = await store.insertItem({
      scope,
      kind,
      status: 'open',
      title,
      remind_at: at,
      ...(kind === 'task' ? { due_at: at } : {}),
    });
    const reminder = await store.scheduleReminder(item.id, at);
    return { item, reminder };
  };
  return { clock, store, messenger, deps, add };
}

function telegramError(errorCode: number, description: string, retryAfter?: number) {
  const err = new Error(`Call to 'sendMessage' failed! (${errorCode}: ${description})`) as Error & {
    error_code: number;
    description: string;
    parameters?: { retry_after?: number };
  };
  err.error_code = errorCode;
  err.description = description;
  if (retryAfter !== undefined) {
    err.parameters = { retry_after: retryAfter };
  }
  return err;
}

describe('fiabilidad del dispatcher de recordatorios individuales', () => {
  describe('fallos de envío y reintento con backoff', () => {
    it('registra intentos fallidos con backoff exponencial y entrega cuando Telegram se recupera', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const { reminder } = await add('Pagar expensas', 'personal', ar('2026-12-15T09:59:00'));

      let calls = 0;
      vi.spyOn(messenger, 'send').mockImplementation(async (chatId, text, keyboard) => {
        calls += 1;
        if (calls <= 2) throw new Error('ETIMEDOUT Telegram API');
        messenger.messages.push({ chatId, messageId: 1000 + calls, text, ...(keyboard ? { keyboard } : {}), edited: false });
        return 1000 + calls;
      });

      // Intento 1 falla en t0: no lanza excepción, no marca sent, attempts = 1
      expect(await dispatchReminders(deps)).toBe(0);
      const afterFirst = store.reminders.find((r) => r.id === reminder.id)!;
      expect(afterFirst.status).toBe('scheduled');
      expect(afterFirst.attempts).toBe(1);
      expect(afterFirst.last_sent_at).toBeNull();

      // +30s: todavía en backoff (1m), no golpea a Telegram
      clock.advanceMs(30_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(calls).toBe(1);

      // +30s (t0 + 1m): reintenta y vuelve a fallar -> attempts = 2, backoff pasa a 2m
      clock.advanceMs(30_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(calls).toBe(2);
      expect(store.reminders.find((r) => r.id === reminder.id)!.attempts).toBe(2);

      // +1m (t0 + 2m): aún dentro del backoff de 2m del 2º intento
      clock.advanceMs(60_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(calls).toBe(2);

      // +1m (t0 + 3m): vence backoff de 2m, 3er intento tiene éxito
      const tSuccess = clock.advanceMs(60_000);
      expect(await dispatchReminders(deps)).toBe(1);
      expect(calls).toBe(3);
      expect(messenger.messages).toHaveLength(1);
      const finalRem = store.reminders.find((r) => r.id === reminder.id)!;
      expect(finalRem.status).toBe('sent');
      expect(finalRem.attempts).toBe(3);
      expect(finalRem.last_sent_at?.toISOString()).toBe(tSuccess.toISOString());

      // Pasada siguiente: no reenvía
      clock.advanceMs(60_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(calls).toBe(3);
    });

    it('corta los reintentos automáticos al alcanzar MAX_REMINDER_ATTEMPTS pero permite reprogramar', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const { item, reminder } = await add('Llamar al banco', 'work', t0);

      const sendSpy = vi.spyOn(messenger, 'send').mockRejectedValue(telegramError(503, 'Service Unavailable'));

      for (let attempt = 1; attempt <= MAX_REMINDER_ATTEMPTS; attempt++) {
        expect(await dispatchReminders(deps)).toBe(0);
        expect(sendSpy).toHaveBeenCalledTimes(attempt);
        clock.advanceMs(computeRetryDelayMs(attempt));
      }

      const exhausted = store.reminders.find((r) => r.id === reminder.id)!;
      expect(exhausted.status).toBe('scheduled');
      expect(exhausted.attempts).toBe(MAX_REMINDER_ATTEMPTS);
      expect(exhausted.last_sent_at).toBeNull();

      // Aunque pase una hora más, no vuelve a reintentar el recordatorio agotado
      clock.advanceMs(60 * 60_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(sendSpy).toHaveBeenCalledTimes(MAX_REMINDER_ATTEMPTS);

      // Si el usuario pospone/reprograma el ítem, el nuevo recordatorio sí se entrega
      sendSpy.mockRestore();
      const newTrigger = plusMs(clock.now(), 60_000);
      await store.scheduleReminder(item.id, newTrigger, 'snoozed');
      clock.set(newTrigger);
      expect(await dispatchReminders(deps)).toBe(1);
      expect(messenger.messages).toHaveLength(1);
    });

    it('respeta retry_after en 429 y difiere lotes restantes sin consumir sus intentos', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const created: Array<{ item: Item; reminder: Reminder }> = [];
      for (let i = 0; i < 10; i++) {
        created.push(await add(`Ítem ${i}`, 'personal', t0));
      }

      const sendSpy = vi.spyOn(messenger, 'send').mockRejectedValueOnce(telegramError(429, 'Too Many Requests: retry after 180', 180));

      // Primer tick: el primer lote de 8 recibe 429 (retry_after 180s); el segundo lote de 2 ni se intenta
      expect(await dispatchReminders(deps)).toBe(0);
      expect(sendSpy).toHaveBeenCalledTimes(1);

      const firstChunkAttempts = created.slice(0, 8).map((c) => store.reminders.find((r) => r.id === c.reminder.id)!.attempts);
      const secondChunkAttempts = created.slice(8).map((c) => store.reminders.find((r) => r.id === c.reminder.id)!.attempts);
      expect(firstChunkAttempts).toEqual(new Array(8).fill(1));
      expect(secondChunkAttempts).toEqual([0, 0]);

      // A los +60s (1m), sigue diferido por los 180s de retry_after (para ambos lotes)
      clock.advanceMs(60_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(sendSpy).toHaveBeenCalledTimes(1);

      // A los +180s totales, ambos lotes salen y se marcan enviados
      clock.advanceMs(120_000);
      expect(await dispatchReminders(deps)).toBe(10);
      expect(messenger.messages).toHaveLength(2);
    });

    it('aísla un fallo 400 de formato en un lote agrupado y rescata o descarta solo el problemático', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const good1 = await add('Comprar leche', 'personal', t0);
      const badItem = await store.insertItem({
        scope: 'personal',
        kind: 'reminder',
        status: 'open',
        title: 'Recordatorio con botón roto',
        remind_at: t0,
      });
      const badRem = await store.scheduleReminder(badItem.id, t0);
      const good2 = await add('Sacar basura', 'personal', t0);

      vi.spyOn(messenger, 'send').mockImplementation(async (chatId, text, keyboard) => {
        // Simula que Telegram rechaza con 400 cualquier teclado que contenga badItem.id
        const hasBadButton = keyboard?.some((row) =>
          row.some((btn) => 'callback_data' in btn && btn.callback_data.includes(badItem.id)),
        );
        if (hasBadButton) {
          throw telegramError(400, 'Bad Request: BUTTON_DATA_INVALID');
        }
        const msgId = 2000 + messenger.messages.length;
        messenger.messages.push({ chatId, messageId: msgId, text, ...(keyboard ? { keyboard } : {}), edited: false });
        return msgId;
      });

      // El lote agrupado de 3 falla con 400, se divide en individuales, good1 y good2 salen con botones
      // y badItem se rescata mediante el respaldo mínimo sin el teclado rechazado.
      expect(await dispatchReminders(deps)).toBe(3);
      expect(messenger.messages).toHaveLength(3);
      expect(store.reminders.find((r) => r.id === good1.reminder.id)!.status).toBe('sent');
      expect(store.reminders.find((r) => r.id === badRem.id)!.status).toBe('sent');
      expect(store.reminders.find((r) => r.id === good2.reminder.id)!.status).toBe('sent');

      clock.advanceMs(60_000);
      expect(await dispatchReminders(deps)).toBe(0);
    });

    it('no reintenta errores 4xx permanentes a nivel chat (403 bot bloqueado / 400 chat not found)', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const { reminder } = await add('Turno médico', 'personal', t0);

      const sendSpy = vi.spyOn(messenger, 'send').mockRejectedValue(telegramError(403, 'Forbidden: bot was blocked by the user'));

      expect(await dispatchReminders(deps)).toBe(0);
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(store.reminders.find((r) => r.id === reminder.id)!.attempts).toBe(1);
      expect(store.reminders.find((r) => r.id === reminder.id)!.status).toBe('scheduled');

      clock.advanceMs(5 * 60_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('fallos parciales entre lotes, persistencia post-envío y duplicados', () => {
    it('si el lote 1 se envía y el lote 2 falla, limpia los duplicados del lote 1 y solo reintenta el lote 2', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const items: Array<{ item: Item; reminder: Reminder }> = [];
      for (let i = 0; i < 10; i++) {
        items.push(await add(`Tarea ${i}`, 'personal', t0));
      }
      // Inyectamos un recordatorio duplicado vencido para el primer ítem (lote 1)
      const dupeOnFirst: Reminder = {
        id: randomUUID(),
        item_id: items[0]!.item.id,
        trigger_at: ar('2026-12-15T09:58:00'),
        status: 'scheduled',
        attempts: 0,
        last_sent_at: null,
        created_at: t0,
      };
      store.reminders.push(dupeOnFirst);

      const origSend = messenger.send.bind(messenger);
      let callCount = 0;
      vi.spyOn(messenger, 'send').mockImplementation(async (chatId, text, keyboard) => {
        callCount += 1;
        if (callCount === 2) throw new Error('Corte de red en lote 2');
        return origSend(chatId, text, keyboard);
      });

      // Primer tick: lote 1 (8 ítems) sale OK; lote 2 (2 ítems) falla
      expect(await dispatchReminders(deps)).toBe(8);
      expect(messenger.messages).toHaveLength(1);
      expect(store.reminders.find((r) => r.id === dupeOnFirst.id)!.status).toBe('sent');
      for (const entry of items.slice(0, 8)) {
        expect(store.reminders.find((r) => r.id === entry.reminder.id)!.status).toBe('sent');
      }
      for (const entry of items.slice(8)) {
        expect(store.reminders.find((r) => r.id === entry.reminder.id)!.status).toBe('scheduled');
      }

      // Al minuto siguiente, solo se envían los 2 pendientes del lote 2; cero duplicados del lote 1
      clock.advanceMs(BASE_RETRY_DELAY_MS);
      expect(await dispatchReminders(deps)).toBe(2);
      expect(messenger.messages).toHaveLength(2);
      expect(messenger.messages[1]!.text).toContain('2 recordatorios');
      expect(messenger.messages[1]!.text).not.toContain('Tarea 0');
    });

    it('no duplica el mensaje en Telegram si markRemindersSent falla tras haber enviado y reconcilia luego', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const { reminder } = await add('Enviar factura', 'work', t0);

      let dbDown = true;
      const origMark = store.markRemindersSent.bind(store);
      vi.spyOn(store, 'markRemindersSent').mockImplementation(async (ids, at, token) => {
        if (dbDown) throw new Error('Connection terminated unexpectedly');
        return origMark(ids, at, token);
      });

      // Tick 1: Telegram envía 1 mensaje, pero la BD falla al confirmar (incluso en el reintento inmediato)
      expect(await dispatchReminders(deps)).toBe(1);
      expect(messenger.messages).toHaveLength(1);
      expect(store.reminders.find((r) => r.id === reminder.id)!.status).toBe('scheduled');

      // Tick 2 (BD sigue caída para escritura): NO vuelve a enviar a Telegram
      clock.advanceMs(60_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(messenger.messages).toHaveLength(1);

      // Tick 3 (BD se recupera): reconcilia status = 'sent' sin enviar otro mensaje
      dbDown = false;
      clock.advanceMs(60_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(messenger.messages).toHaveLength(1);
      expect(store.reminders.find((r) => r.id === reminder.id)!.status).toBe('sent');
    });

    it('deduplica múltiples filas scheduled/snoozed del mismo ítem en un único envío', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { store, messenger, deps } = await setup(t0);
      const item = await store.insertItem({
        scope: 'personal',
        kind: 'reminder',
        status: 'open',
        title: 'Tomar vitamina',
        remind_at: t0,
      });
      // Simulamos 3 filas activas simultáneas para el mismo ítem (ej. legado o carrera previa)
      const r1: Reminder = {
        id: randomUUID(),
        item_id: item.id,
        trigger_at: ar('2026-12-15T09:50:00'),
        status: 'scheduled',
        attempts: 0,
        last_sent_at: null,
        created_at: t0,
      };
      const r2: Reminder = {
        id: randomUUID(),
        item_id: item.id,
        trigger_at: ar('2026-12-15T09:55:00'),
        status: 'snoozed',
        attempts: 0,
        last_sent_at: null,
        created_at: t0,
      };
      const r3: Reminder = {
        id: randomUUID(),
        item_id: item.id,
        trigger_at: t0,
        status: 'scheduled',
        attempts: 0,
        last_sent_at: null,
        created_at: t0,
      };
      store.reminders.push(r1, r2, r3);

      expect(await dispatchReminders(deps)).toBe(1);
      expect(messenger.messages).toHaveLength(1);
      expect(store.reminders.every((r) => r.status === 'sent')).toBe(true);
      expect(await dispatchReminders(deps)).toBe(0);
    });
  });

  describe('concurrencia, recuperación de leases y carreras con usuario', () => {
    it('ejecuciones concurrentes de dispatchReminders no envían recordatorios duplicados', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { store, messenger, deps, add } = await setup(t0);
      await add('Revisar contrato', 'work', t0);
      await add('Comprar café', 'personal', t0);

      const origSend = messenger.send.bind(messenger);
      vi.spyOn(messenger, 'send').mockImplementation(async (chatId, text, keyboard) => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return origSend(chatId, text, keyboard);
      });

      const [resA, resB, resC] = await Promise.all([
        dispatchReminders(deps),
        dispatchReminders(deps),
        dispatchReminders(deps),
      ]);

      expect(resA + resB + resC).toBe(2);
      expect([resA, resB, resC].filter((n) => n > 0)).toEqual([2]);
      expect(messenger.messages).toHaveLength(1);
      expect(store.reminders.every((r) => r.status === 'sent')).toBe(true);
    });

    it('recupera y entrega un recordatorio cuando expira el lease de un worker caído', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const { reminder } = await add('Renovar dominio', 'personal', t0);

      // Simulamos un worker previo que reclamó el lease y murió antes de enviar
      const claimed = await store.claimReminders([reminder.id], 'dead-worker-token', t0, REMINDER_LEASE_MS);
      expect(claimed).toHaveLength(1);

      // Mientras el lease está vigente, otro tick no duplica
      clock.advanceMs(30_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(messenger.messages).toHaveLength(0);

      // Una vez vencido REMINDER_LEASE_MS, el siguiente tick lo reclama y entrega
      clock.advanceMs(REMINDER_LEASE_MS);
      expect(await dispatchReminders(deps)).toBe(1);
      expect(messenger.messages).toHaveLength(1);
      expect(store.reminders.find((r) => r.id === reminder.id)!.status).toBe('sent');
    });

    it('conserva backoff y conteo de intentos tras un reinicio de proceso (estado persistido)', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { store, messenger, deps, add } = await setup(t0);
      const { reminder } = await add('Backup externo', 'personal', t0);

      vi.spyOn(messenger, 'send').mockRejectedValueOnce(new Error('502 Bad Gateway'));
      expect(await dispatchReminders(deps)).toBe(0);

      // Simulamos reinicio en frío clonando solo lo persistido en BD (items, reminders, settings JSON)
      const restartedStore = new FakeStore();
      for (const [id, item] of store.items) restartedStore.items.set(id, { ...item });
      restartedStore.reminders = store.reminders.map((r) => ({ ...r }));
      for (const [k, v] of store.settings) {
        restartedStore.settings.set(k, JSON.parse(JSON.stringify(v)));
      }

      const restartedMessenger = new FakeMessenger();
      const clock2 = createClock(plusMs(t0, 20_000)); // +20s: aún dentro del backoff de 60s
      const restartedDeps = {
        store: restartedStore,
        messenger: restartedMessenger,
        logger: silentLogger,
        schedule,
        chatId: 42,
        now: clock2.now,
      };

      expect(await dispatchReminders(restartedDeps)).toBe(0);
      expect(restartedMessenger.messages).toHaveLength(0);

      // Al cumplirse el minuto completo desde t0, el nuevo proceso entrega el recordatorio
      clock2.set(plusMs(t0, BASE_RETRY_DELAY_MS));
      expect(await dispatchReminders(restartedDeps)).toBe(1);
      expect(restartedMessenger.messages).toHaveLength(1);
      expect(restartedStore.reminders.find((r) => r.id === reminder.id)!.attempts).toBe(2);
    });

    it('no pisa done/cancelled ni toca un snooze futuro si el usuario actúa mientras send está en vuelo', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { store, messenger, deps, add } = await setup(t0);
      const doneTarget = await add('Cerrar ticket', 'work', t0);
      const snoozeTarget = await add('Responder correo', 'work', t0);
      const futureAt = ar('2026-12-15T12:00:00');

      const origSend = messenger.send.bind(messenger);
      vi.spyOn(messenger, 'send').mockImplementation(async (chatId, text, keyboard) => {
        // Mientras el mensaje viaja a Telegram, el usuario completa uno y pospone el otro +2h
        await store.updateItem(doneTarget.item.id, { status: 'done' });
        await store.completeReminders(doneTarget.item.id);
        await store.scheduleReminder(snoozeTarget.item.id, futureAt, 'snoozed');
        return origSend(chatId, text, keyboard);
      });

      expect(await dispatchReminders(deps)).toBe(2);
      expect(store.reminders.find((r) => r.id === doneTarget.reminder.id)!.status).toBe('done');
      expect(store.reminders.find((r) => r.id === snoozeTarget.reminder.id)!.status).toBe('cancelled');
      const snoozedActive = store.activeReminders(snoozeTarget.item.id);
      expect(snoozedActive).toHaveLength(1);
      expect(snoozedActive[0]!.status).toBe('snoozed');
      expect(snoozedActive[0]!.trigger_at.toISOString()).toBe(futureAt.toISOString());
    });

    it('descarta ítems del lote 2 que el usuario completó o silenció mientras se enviaba el lote 1', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { store, messenger, deps, add } = await setup(t0);
      const all: Array<{ item: Item; reminder: Reminder }> = [];
      for (let i = 0; i < 10; i++) {
        all.push(await add(`Ítem lote ${i}`, 'personal', t0));
      }

      const origSend = messenger.send.bind(messenger);
      let firstSent = false;
      vi.spyOn(messenger, 'send').mockImplementation(async (chatId, text, keyboard) => {
        const id = await origSend(chatId, text, keyboard);
        if (!firstSent) {
          firstSent = true;
          // Durante el envío del lote 1, el usuario completa el ítem 8 (del lote 2)
          await store.updateItem(all[8]!.item.id, { status: 'done' });
          await store.completeReminders(all[8]!.item.id);
        }
        return id;
      });

      // Se envían los 8 del lote 1 + solo el ítem 9 del lote 2 = 9 en total
      expect(await dispatchReminders(deps)).toBe(9);
      expect(messenger.messages).toHaveLength(2);
      expect(messenger.messages[1]!.text).toContain('Ítem lote 9');
      expect(messenger.messages[1]!.text).not.toContain('Ítem lote 8');
      expect(store.reminders.find((r) => r.id === all[8]!.reminder.id)!.status).toBe('done');
    });
  });

  describe('preservación de horarios, silencios y no inanición', () => {
    it('no consume intentos ni aplica backoff mientras un recordatorio espera horario laboral o /silencio', async () => {
      const saturday = ar('2026-12-19T11:00:00');
      const { clock, store, messenger, deps, add } = await setup(saturday);
      const workRem = await add('Preparar demo', 'work', ar('2026-12-19T10:00:00'));

      // Varias pasadas en sábado: no envía ni incrementa attempts
      expect(await dispatchReminders(deps)).toBe(0);
      clock.advanceMs(60_000);
      expect(await dispatchReminders(deps)).toBe(0);
      expect(store.reminders.find((r) => r.id === workRem.reminder.id)!.attempts).toBe(0);

      // Lunes 08:30 con /silencio activo hasta las 09:30: sigue sin enviar ni quemar intentos
      const monday0830 = ar('2026-12-21T08:30:00');
      clock.set(monday0830);
      await store.setSetting(MUTED_UNTIL_KEY, ar('2026-12-21T09:30:00').toISOString());
      expect(await dispatchReminders(deps)).toBe(0);
      expect(store.reminders.find((r) => r.id === workRem.reminder.id)!.attempts).toBe(0);

      // Lunes 09:31 (venció /silencio, dentro de horario laboral): se entrega limpio en el intento 1
      clock.set(ar('2026-12-21T09:31:00'));
      expect(await dispatchReminders(deps)).toBe(1);
      expect(messenger.messages).toHaveLength(1);
      const delivered = store.reminders.find((r) => r.id === workRem.reminder.id)!;
      expect(delivered.status).toBe('sent');
      expect(delivered.attempts).toBe(1);
    });

    it('recordatorio explícito nocturno que falla a las 23:00 se reintenta y sale a las 23:01', async () => {
      const t2300 = ar('2026-12-14T23:00:00');
      const { clock, store, messenger, deps } = await setup(t2300);
      const created2255 = ar('2026-12-14T22:55:00');
      const item = await store.insertItem({
        scope: 'personal',
        kind: 'reminder',
        status: 'open',
        title: 'Apagar horno',
        remind_at: t2300,
        created_at: created2255,
      });
      const rem = await store.scheduleReminder(item.id, t2300);

      const origSend = messenger.send.bind(messenger);
      vi.spyOn(messenger, 'send')
        .mockRejectedValueOnce(new Error('Fallo de red puntual'))
        .mockImplementation(origSend);

      expect(await dispatchReminders(deps)).toBe(0);
      expect(store.reminders.find((r) => r.id === rem.id)!.attempts).toBe(1);

      // 23:01 sigue dentro del margen explícito de 30m en horas de silencio
      clock.advanceMs(BASE_RETRY_DELAY_MS);
      expect(await dispatchReminders(deps)).toBe(1);
      expect(messenger.messages).toHaveLength(1);
      expect(messenger.messages[0]!.text).toContain('Apagar horno');
      expect(store.reminders.find((r) => r.id === rem.id)!.status).toBe('sent');
    });

    it('65 recordatorios laborales retenidos en sábado no provocan inanición de uno personal vencido', async () => {
      const saturday = ar('2026-12-19T11:00:00');
      const { messenger, deps, add } = await setup(saturday);
      for (let i = 0; i < 65; i++) {
        await add(`Trabajo retenido ${i}`, 'work', ar('2026-12-19T09:00:00'));
      }
      await add('Comprar verduras', 'personal', ar('2026-12-19T10:30:00'));

      expect(await dispatchReminders(deps)).toBe(1);
      expect(messenger.messages).toHaveLength(1);
      expect(messenger.messages[0]!.text).toContain('Comprar verduras');
    });

    it('recorta títulos largos antes de escapar HTML y divide lotes largos bajo 3800 caracteres', () => {
      const now = ar('2026-12-15T10:00:00');
      const heavyTitle = `${'A & B <C> '.repeat(80)}fin`;
      const list = Array.from({ length: 8 }, (_, idx) => {
        const item = makeItem({ title: `${idx}-${heavyTitle}`, summary: `${'Detalle & nota '.repeat(30)}` });
        return {
          item,
          reminder: {
            id: randomUUID(),
            item_id: item.id,
            trigger_at: now,
            status: 'scheduled' as const,
            attempts: 0,
            last_sent_at: null,
            created_at: now,
          },
        };
      });
      const messages = buildReminderMessages(list, TZ, now);
      expect(messages.length).toBeGreaterThan(1);
      for (const msg of messages) {
        expect(msg.text.length).toBeLessThanOrEqual(3800);
        // Sin entidades truncadas ni tags desbalanceados
        expect(msg.text.split('<b>').length).toBe(msg.text.split('</b>').length);
        expect(msg.text.split('<i>').length).toBe(msg.text.split('</i>').length);
      }
    });

    it('clasifica correctamente códigos de error de envío', () => {
      expect(classifySendError(telegramError(429, 'Too Many Requests: retry after 45', 45))).toMatchObject({
        kind: 'rate_limit',
        retryAfterSeconds: 45,
      });
      expect(classifySendError(telegramError(400, "Bad Request: can't parse entities"))).toMatchObject({
        kind: 'payload_invalid',
        statusCode: 400,
      });
      expect(classifySendError(telegramError(400, 'Bad Request: chat not found'))).toMatchObject({
        kind: 'permanent',
        chatWide: true,
      });
      expect(classifySendError(telegramError(502, 'Bad Gateway'))).toMatchObject({
        kind: 'transient',
        statusCode: 502,
      });
    });
  });

  describe('contrato SQL transaccional de PgStore para recordatorios', () => {
    function createMockPg() {
      const queries: Array<{ sql: string; params: unknown[] }> = [];
      let settingsJson: unknown = undefined;
      const itemId = randomUUID();
      const remId = randomUUID();
      const now = ar('2026-12-15T10:00:00');
      let remStatus: Reminder['status'] = 'scheduled';
      let remAttempts = 0;

      const client: Partial<PoolClient> = {
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          const normalized = sql.replace(/\s+/g, ' ').trim();
          queries.push({ sql: normalized, params });

          if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
            return { rows: [] };
          }
          if (normalized.startsWith('SELECT pg_advisory_xact_lock')) {
            return { rows: [] };
          }
          if (normalized.startsWith('SELECT id FROM items WHERE id = $1 FOR UPDATE')) {
            return { rows: [{ id: params[0] }] };
          }
          if (normalized.startsWith('INSERT INTO reminders')) {
            return {
              rows: [
                {
                  id: remId,
                  item_id: params[0],
                  trigger_at: params[1],
                  status: params[2],
                  attempts: 0,
                  last_sent_at: null,
                  created_at: now,
                },
              ],
            };
          }
          if (normalized.startsWith('SELECT value FROM settings WHERE key = $1')) {
            return { rows: settingsJson !== undefined ? [{ value: settingsJson }] : [] };
          }
          if (normalized.startsWith('INSERT INTO settings')) {
            settingsJson = JSON.parse(params[1] as string);
            return { rows: [] };
          }
          if (normalized.startsWith('SELECT id::text AS id FROM reminders WHERE id = ANY')) {
            return { rows: remStatus === 'scheduled' || remStatus === 'snoozed' ? [{ id: remId }] : [] };
          }
          if (normalized.startsWith('SELECT r.*, row_to_json(i_cols) AS item FROM reminders r')) {
            if (remStatus !== 'scheduled' && remStatus !== 'snoozed') return { rows: [] };
            return {
              rows: [
                {
                  id: remId,
                  item_id: itemId,
                  trigger_at: now.toISOString(),
                  status: remStatus,
                  attempts: remAttempts,
                  last_sent_at: null,
                  created_at: now.toISOString(),
                  item: {
                    ...makeItem({ id: itemId, title: 'Prueba PG' }),
                    created_at: now.toISOString(),
                    updated_at: now.toISOString(),
                    due_at: null,
                    remind_at: now.toISOString(),
                  },
                },
              ],
            };
          }
          if (normalized.startsWith('UPDATE reminders SET attempts = attempts + 1')) {
            if (remStatus !== 'scheduled' && remStatus !== 'snoozed') return { rows: [] };
            remAttempts += 1;
            return { rows: [{ id: remId, item_id: itemId, attempts: remAttempts }] };
          }
          if (normalized.startsWith("UPDATE reminders SET status = 'sent'")) {
            if (normalized.includes('WHERE item_id = ANY')) {
              return { rows: [] };
            }
            if (remStatus !== 'scheduled' && remStatus !== 'snoozed') return { rows: [] };
            remStatus = 'sent';
            remAttempts += 1;
            return { rows: [{ id: remId, item_id: itemId }] };
          }
          return { rows: [] };
        }) as unknown as PoolClient['query'],
        release: vi.fn(),
      };

      const pool: Partial<Pool> = {
        connect: vi.fn(async () => client as PoolClient) as unknown as Pool['connect'],
        query: client.query as unknown as Pool['query'],
      };

      return {
        pgStore: new PgStore(pool as Pool),
        queries,
        itemId,
        remId,
        now,
        getSettings: () => settingsJson as { reminders: Record<string, Record<string, unknown>> } | undefined,
        setRemStatus: (s: Reminder['status']) => {
          remStatus = s;
        },
        getRemStatus: () => remStatus,
        getRemAttempts: () => remAttempts,
      };
    }

    it('serializa scheduleReminder con FOR UPDATE sobre items y coordina claim/fail/markSent con advisory lock', async () => {
      const mock = createMockPg();

      await mock.pgStore.scheduleReminder(mock.itemId, mock.now, 'scheduled');
      expect(mock.queries.some((q) => q.sql.includes('SELECT id FROM items WHERE id = $1 FOR UPDATE'))).toBe(true);

      // Claim toma advisory lock y persiste lease en settings[reminder_dispatch_state]
      const claimed = await mock.pgStore.claimReminders([mock.remId], 'worker-1', mock.now, 120_000);
      expect(claimed).toHaveLength(1);
      expect(mock.queries.some((q) => q.sql.includes('SELECT pg_advisory_xact_lock(727275, 1)'))).toBe(true);
      expect(mock.getSettings()?.reminders[mock.remId]?.leaseToken).toBe('worker-1');

      // Otro worker no puede reclamar mientras el lease de worker-1 está activo
      const blocked = await mock.pgStore.claimReminders([mock.remId], 'worker-2', plusMs(mock.now, 10_000), 120_000);
      expect(blocked).toHaveLength(0);

      // Falla transitoria libera lease, incrementa attempts y agenda nextRetryAt
      const retryAt = plusMs(mock.now, 60_000);
      await mock.pgStore.failReminders([mock.remId], {
        at: mock.now,
        nextRetryAt: retryAt,
        error: 'timeout',
        leaseToken: 'worker-1',
      });
      expect(mock.getRemAttempts()).toBe(1);
      expect(mock.getSettings()?.reminders[mock.remId]?.leaseToken).toBeUndefined();
      expect(mock.getSettings()?.reminders[mock.remId]?.nextRetryAt).toBe(retryAt.toISOString());

      // Pasado nextRetryAt, worker-2 puede reclamar y confirmar envío (limpiando el estado)
      const reclaimed = await mock.pgStore.claimReminders([mock.remId], 'worker-2', retryAt, 120_000);
      expect(reclaimed).toHaveLength(1);
      await mock.pgStore.markRemindersSent([mock.remId], retryAt, 'worker-2');
      expect(mock.getRemStatus()).toBe('sent');
      expect(mock.getSettings()?.reminders[mock.remId]).toBeUndefined();

      // listDueReminders filtra con LEFT JOIN settings y LIMIT 500
      await mock.pgStore.listDueReminders(retryAt);
      const listSql = mock.queries.find((q) => q.sql.includes('LEFT JOIN settings s ON s.key = $3'));
      expect(listSql).toBeDefined();
      expect(listSql!.sql).toContain('LIMIT 500');
      expect(listSql!.params[2]).toBe(REMINDER_DISPATCH_STATE_KEY);
    });

    it('PgStore.markRemindersSent no sobrescribe un recordatorio que pasó a done mientras se enviaba', async () => {
      const mock = createMockPg();
      await mock.pgStore.claimReminders([mock.remId], 'worker-1', mock.now, 120_000);
      mock.setRemStatus('done');
      await mock.pgStore.markRemindersSent([mock.remId], mock.now, 'worker-1');
      expect(mock.getRemStatus()).toBe('done');
      expect(mock.getRemAttempts()).toBe(0);
    });
  });

  describe('regresiones de segunda iteración: fencing de leases, paginación, revalidación y privacidad de logs', () => {
    it('markRemindersSent y failReminders rechazan tokens obsoletos o sin reserva sin pisar al nuevo dueño', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { store, add } = await setup(t0);
      const { reminder } = await add('Renovar seguro', 'personal', t0);

      // Sin reserva previa, ningún token puede confirmar ni fallar
      await store.failReminders([reminder.id], {
        at: t0,
        nextRetryAt: plusMs(t0, 60_000),
        error: 'sin-reserva',
        leaseToken: 'stale-token',
      });
      await store.markRemindersSent([reminder.id], t0, 'stale-token');
      expect(store.reminders.find((r) => r.id === reminder.id)!.attempts).toBe(0);
      expect(store.reminders.find((r) => r.id === reminder.id)!.status).toBe('scheduled');

      // Worker 1 reclama, su lease vence y Worker 2 toma la reserva
      await store.claimReminders([reminder.id], 'worker-1', t0, 60_000);
      const tExpired = plusMs(t0, 61_000);

      // Con lease ya vencido (antes siquiera de que Worker 2 reclame), failReminders rechaza a worker-1
      await store.failReminders([reminder.id], {
        at: tExpired,
        nextRetryAt: plusMs(tExpired, 60_000),
        error: 'fallo-tardio-w1',
        leaseToken: 'worker-1',
      });
      expect(store.reminders.find((r) => r.id === reminder.id)!.attempts).toBe(0);

      // Worker 2 reclama la reserva
      const claimedByW2 = await store.claimReminders([reminder.id], 'worker-2', tExpired, 120_000);
      expect(claimedByW2).toHaveLength(1);

      // Confirmación tardía de worker-1 NO marca sent ni borra la reserva activa de worker-2
      await store.markRemindersSent([reminder.id], tExpired, 'worker-1');
      expect(store.reminders.find((r) => r.id === reminder.id)!.status).toBe('scheduled');
      const stateWhileW2Active = await store.getSetting<{ reminders: Record<string, { leaseToken?: string }> }>(
        REMINDER_DISPATCH_STATE_KEY,
      );
      expect(stateWhileW2Active?.reminders[reminder.id]?.leaseToken).toBe('worker-2');

      // Worker 2 falla con 429 (retry_after 300s): ya NO queda leaseToken activo, pero el estado es de worker-2
      const w2RetryAt = plusMs(tExpired, 300_000);
      await store.failReminders([reminder.id], {
        at: tExpired,
        nextRetryAt: w2RetryAt,
        error: 'Telegram 429',
        leaseToken: 'worker-2',
      });
      expect(store.reminders.find((r) => r.id === reminder.id)!.attempts).toBe(1);

      // Fallo o confirmación tardía de worker-1 cuando ya no existe reserva activa NO pisa nextRetryAt ni attempts
      await store.failReminders([reminder.id], {
        at: plusMs(t0, 10_000), // incluso si worker-1 traía un timestamp viejo previo a su vencimiento
        nextRetryAt: plusMs(t0, 20_000),
        permanent: true,
        error: 'permanente-falso-w1',
        leaseToken: 'worker-1',
      });
      await store.markRemindersSent([reminder.id], tExpired, 'worker-1');

      const afterStaleCalls = store.reminders.find((r) => r.id === reminder.id)!;
      expect(afterStaleCalls.status).toBe('scheduled');
      expect(afterStaleCalls.attempts).toBe(1);
      const stateAfterStale = await store.getSetting<{
        reminders: Record<string, { nextRetryAt?: string; permanentFailure?: boolean }>;
      }>(REMINDER_DISPATCH_STATE_KEY);
      expect(stateAfterStale?.reminders[reminder.id]?.nextRetryAt).toBe(w2RetryAt.toISOString());
      expect(stateAfterStale?.reminders[reminder.id]?.permanentFailure).toBeUndefined();
    });

    it('preserva reconciliación tras corte largo de BD sin reenviar y sin pisar pospuestos ni nuevo dueño', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const first = await add('Pagar alquiler', 'personal', t0);
      const second = await add('Llamar dentista', 'personal', t0);

      let failMarkSent = true;
      const origMark = store.markRemindersSent.bind(store);
      vi.spyOn(store, 'markRemindersSent').mockImplementation(async (ids, at, token) => {
        if (failMarkSent) throw new Error('DB write outage');
        return origMark(ids, at, token);
      });

      // Tick 1: se envían ambos en 1 mensaje, pero markRemindersSent falla
      expect(await dispatchReminders(deps)).toBe(2);
      expect(messenger.messages).toHaveLength(1);

      // Mientras la confirmación sigue pendiente:
      // 1) El usuario pospone `second` dentro de la ventana de gracia (trigger_at <= sentAt) -> nuevo reminder snoozed
      const snoozedRecent = await store.scheduleReminder(second.item.id, ar('2026-12-15T09:59:30'), 'snoozed');
      // 2) Pasan 5 minutos (> REMINDER_LEASE_MS = 2m), la BD vuelve y nadie más reclamó `first`
      clock.advanceMs(5 * 60_000);
      failMarkSent = false;

      // Tick 2: reconcilia `first` a 'sent' aunque su leaseUntil haya vencido, y entrega el nuevo snoozed `snoozedRecent`
      expect(await dispatchReminders(deps)).toBe(1);
      expect(store.reminders.find((r) => r.id === first.reminder.id)!.status).toBe('sent');
      expect(store.reminders.find((r) => r.id === second.reminder.id)!.status).toBe('cancelled');
      expect(store.reminders.find((r) => r.id === snoozedRecent.id)!.status).toBe('sent');
      expect(messenger.messages).toHaveLength(2);
      expect(messenger.messages[1]!.text).toContain('Llamar dentista');
      expect(messenger.messages[1]!.text).not.toContain('Pagar alquiler');
    });

    it('pagina con cursor estable más allá de 500 laborales retenidos sin inanición ni loop infinito', async () => {
      const saturday = ar('2026-12-19T11:00:00');
      const { store, messenger, deps, add } = await setup(saturday);

      for (let i = 0; i < 525; i++) {
        await add(`Laboral retenido ${i}`, 'work', ar('2026-12-19T09:00:00'));
      }
      const p1 = await add('Personal elegible 526', 'personal', ar('2026-12-19T10:30:00'));
      const p2 = await add('Personal elegible 527', 'personal', ar('2026-12-19T10:35:00'));

      const origList = store.listDueReminders.bind(store);
      const listSpy = vi.spyOn(store, 'listDueReminders');
      expect(await dispatchReminders(deps)).toBe(2);
      expect(listSpy).toHaveBeenCalledTimes(2);
      expect(messenger.messages).toHaveLength(1);
      expect(messenger.messages[0]!.text).toContain('Personal elegible 526');
      expect(messenger.messages[0]!.text).toContain('Personal elegible 527');
      expect(store.reminders.find((r) => r.id === p1.reminder.id)!.status).toBe('sent');
      expect(store.reminders.find((r) => r.id === p2.reminder.id)!.status).toBe('sent');
      expect(store.reminders.filter((r) => r.status === 'scheduled')).toHaveLength(525);

      // Si un Store defectuoso ignorara `options.after` y devolviera siempre la misma página de 500,
      // el guard de progreso de cursor corta en la 2ª llamada sin loop infinito.
      listSpy.mockImplementation(async (now) => origList(now, { limit: 500 }));
      expect(await dispatchReminders(deps)).toBe(0);
      expect(listSpy).toHaveBeenCalledTimes(4); // 2 previas + 2 del intento con cursor estancado
    });

    it('revalida reserva, estado, /silencio y reloj antes de envíos individuales tras dividir lote y antes de fallback', async () => {
      const t0 = ar('2026-12-15T19:29:00'); // 1 minuto antes del fin de horario laboral (19:30)
      const { clock, store, messenger, deps, add } = await setup(t0);

      const brokenPersonal = await add('Personal con markup roto', 'personal', t0);
      const doneDuringSplit = await add('Completado en vuelo', 'personal', t0);
      const stolenDuringSplit = await add('Reclamado por otro worker', 'personal', t0);
      const workLate = await add('Laboral que cruza 19:30', 'work', ar('2026-12-15T17:00:00'), 'task');

      let sendCall = 0;
      vi.spyOn(messenger, 'send').mockImplementation(async (chatId, text, keyboard) => {
        sendCall += 1;
        if (sendCall === 1) {
          // Falla el lote agrupado con 400; durante ese intento ocurren cambios concurrentes:
          await store.updateItem(doneDuringSplit.item.id, { status: 'done' });
          await store.completeReminders(doneDuringSplit.item.id);

          // Simulamos que el lease de `stolenDuringSplit` fue tomado por otro worker en BD
          const rawState = (await store.getSetting<{ reminders: Record<string, Record<string, unknown>> }>(
            REMINDER_DISPATCH_STATE_KEY,
          ))!;
          rawState.reminders[stolenDuringSplit.reminder.id] = {
            itemId: stolenDuringSplit.item.id,
            ownerToken: 'other-worker',
            leaseToken: 'other-worker',
            leaseUntil: plusMs(t0, 300_000).toISOString(),
            updatedAt: t0.toISOString(),
          };
          await store.setSetting(REMINDER_DISPATCH_STATE_KEY, rawState);

          // El reloj avanza 90s (19:30:30 -> fuera de horario laboral para `workLate`, aún dentro del lease de 2m)
          clock.advanceMs(90_000);
          throw telegramError(400, 'Bad Request: BUTTON_DATA_INVALID');
        }
        if (sendCall === 2) {
          // Intento individual completo de `brokenPersonal` también falla con 400 -> irá a fallback mínimo
          throw telegramError(400, 'Bad Request: BUTTON_DATA_INVALID');
        }
        const msgId = 3000 + sendCall;
        messenger.messages.push({ chatId, messageId: msgId, text, ...(keyboard ? { keyboard } : {}), edited: false });
        return msgId;
      });

      // Solo `brokenPersonal` se rescata por fallback; `doneDuringSplit`, `stolenDuringSplit` y `workLate` se omiten
      expect(await dispatchReminders(deps)).toBe(1);
      expect(messenger.messages).toHaveLength(1);
      expect(messenger.messages[0]!.text).toContain('Personal con markup roto');
      expect(store.reminders.find((r) => r.id === brokenPersonal.reminder.id)!.status).toBe('sent');
      expect(store.reminders.find((r) => r.id === doneDuringSplit.reminder.id)!.status).toBe('done');
      expect(store.reminders.find((r) => r.id === stolenDuringSplit.reminder.id)!.status).toBe('scheduled');
      expect(store.reminders.find((r) => r.id === stolenDuringSplit.reminder.id)!.attempts).toBe(0);
      expect(store.reminders.find((r) => r.id === workLate.reminder.id)!.status).toBe('scheduled');
      expect(store.reminders.find((r) => r.id === workLate.reminder.id)!.attempts).toBe(0);
    });

    it('cancela el fallback mínimo de un ítem único si durante el primer 400 entra /silencio o vence la reserva', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, store, messenger, deps, add } = await setup(t0);
      const first = await add('Único silenciado en vuelo', 'personal', t0);

      let calls = 0;
      const sendSpy = vi.spyOn(messenger, 'send').mockImplementation(async () => {
        calls += 1;
        // Mientras falla el primer envío con 400, el usuario activa /silencio
        await store.setSetting(MUTED_UNTIL_KEY, plusMs(t0, 30 * 60_000).toISOString());
        throw telegramError(400, "Bad Request: can't parse entities");
      });

      expect(await dispatchReminders(deps)).toBe(0);
      expect(calls).toBe(1); // No intenta el 2º envío de fallback porque /silencio entró antes
      expect(store.reminders.find((r) => r.id === first.reminder.id)!.attempts).toBe(0);

      // Quitamos /silencio y probamos vencimiento de reserva durante el primer 400
      await store.setSetting(MUTED_UNTIL_KEY, null);
      sendSpy.mockImplementation(async () => {
        calls += 1;
        clock.advanceMs(REMINDER_LEASE_MS + 5_000);
        throw telegramError(400, "Bad Request: can't parse entities");
      });

      expect(await dispatchReminders(deps)).toBe(0);
      expect(calls).toBe(2); // Tampoco envía fallback tras vencer su propia reserva
      expect(store.reminders.find((r) => r.id === first.reminder.id)!.attempts).toBe(0);
    });

    it('aplica retry_after desde la hora efectiva del error (no desde el inicio del tick)', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const { clock, messenger, deps, add } = await setup(t0);
      for (let i = 0; i < 10; i++) {
        await add(`Ítem demorado ${i}`, 'personal', t0);
      }

      const origSend = messenger.send.bind(messenger);
      let calls = 0;
      vi.spyOn(messenger, 'send').mockImplementation(async (chatId, text, keyboard) => {
        calls += 1;
        if (calls === 1) {
          // La llamada HTTP tarda 25s antes de devolver 429 con retry_after = 60s -> vence en t0 + 85s
          clock.advanceMs(25_000);
          throw telegramError(429, 'Too Many Requests: retry after 60', 60);
        }
        return origSend(chatId, text, keyboard);
      });

      expect(await dispatchReminders(deps)).toBe(0);
      expect(calls).toBe(1);

      // En t0 + 70s (45s después del error efectivo) aún faltan 15s de retry_after para ambos lotes
      clock.set(plusMs(t0, 70_000));
      expect(await dispatchReminders(deps)).toBe(0);
      expect(calls).toBe(1);

      // En t0 + 85s (60s exactos desde la hora efectiva del error) salen ambos lotes
      clock.set(plusMs(t0, 85_000));
      expect(await dispatchReminders(deps)).toBe(10);
      expect(messenger.messages).toHaveLength(2);
    });

    it('no registra payloads privados, tags del usuario ni tokens de bot en logs ni en settings ante errores de Telegram', async () => {
      const t0 = ar('2026-12-15T10:00:00');
      const logLines: string[] = [];
      const dest = new Writable({
        write(chunk, _enc, cb) {
          logLines.push(String(chunk));
          cb();
        },
      });
      const captureLogger = pino({ level: 'debug' }, dest);
      const store = new FakeStore();
      const messenger = new FakeMessenger();
      const deps = { store, messenger, logger: captureLogger, schedule, chatId: 424242, now: () => t0 };

      const secretTitle = 'SECRETO_CLINICO_CONFIDENCIAL_98765';
      const secretCallback = 'CALLBACK_PRIVADO_98765';
      const secretBotToken = '123456789:AAH_SUPER_SECRET_BOT_TOKEN';
      const secretTag = 'ETIQUETA_PRIVADA_USUARIO';

      const item1 = await store.insertItem({
        scope: 'personal',
        kind: 'reminder',
        status: 'open',
        title: secretTitle,
        remind_at: t0,
      });
      await store.scheduleReminder(item1.id, t0);
      const item2 = await store.insertItem({
        scope: 'personal',
        kind: 'reminder',
        status: 'open',
        title: 'Segundo privado',
        remind_at: t0,
      });
      await store.scheduleReminder(item2.id, t0);

      let step = 0;
      vi.spyOn(messenger, 'send').mockImplementation(async () => {
        step += 1;
        if (step === 1) {
          throw new GrammyError(
            `Call to 'sendMessage' failed at https://api.telegram.org/bot${secretBotToken}/sendMessage`,
            {
              ok: false,
              error_code: 400,
              description: `Bad Request: can't parse entities: Unsupported start tag "${secretTag}" at byte offset 10`,
            },
            'sendMessage',
            {
              chat_id: 424242,
              text: `⏰ Recordatorio ${secretTitle}`,
              reply_markup: { inline_keyboard: [[{ text: 'Hecho', callback_data: secretCallback }]] },
            },
          );
        }
        throw new Error(
          `POST https://api.telegram.org/bot${secretBotToken}/sendMessage failed with body {"chat_id":424242,"text":"${secretTitle}"}`,
        );
      });

      expect(await dispatchReminders(deps)).toBe(0);

      const allLogs = logLines.join('\n');
      const persistedState = JSON.stringify(await store.getSetting(REMINDER_DISPATCH_STATE_KEY));

      expect(allLogs.length).toBeGreaterThan(0);
      for (const forbidden of [secretTitle, secretCallback, secretBotToken, secretTag, '424242']) {
        expect(allLogs).not.toContain(forbidden);
        expect(persistedState).not.toContain(forbidden);
      }
    });
  });
});
