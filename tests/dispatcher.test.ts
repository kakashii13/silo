import { describe, expect, it } from 'vitest';
import type { ScheduleConfig } from '../src/config.js';
import { silentLogger } from '../src/logger.js';
import { buildReminderMessages, dispatchReminders, MUTED_UNTIL_KEY } from '../src/reminders/dispatcher.js';
import { backupFilename, backupsToPrune, buildAgendaText, eveningReview, morningBriefing } from '../src/reminders/rituals.js';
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

async function setup(now: Date) {
  const store = new FakeStore();
  const messenger = new FakeMessenger();
  const deps = { store, messenger, logger: silentLogger, schedule, chatId: 42, now: () => now };
  const add = async (title: string, scope: 'work' | 'personal', at: Date) => {
    const item = await store.insertItem({ scope, kind: 'reminder', status: 'open', title, remind_at: at });
    await store.scheduleReminder(item.id, at);
    return item;
  };
  return { store, messenger, deps, add };
}

describe('dispatcher de recordatorios', () => {
  it('agrupa recordatorios simultáneos en un mensaje con botones por ítem', async () => {
    const now = ar('2026-12-15T10:00:00');
    const { store, messenger, deps, add } = await setup(now);
    const a = await add('Llamar a Juan', 'work', ar('2026-12-15T09:59:00'));
    await add('Comprar pan', 'personal', ar('2026-12-15T10:00:00'));
    await add('Futuro', 'personal', ar('2026-12-15T12:00:00'));

    expect(await dispatchReminders(deps)).toBe(2);
    expect(messenger.messages).toHaveLength(1);
    const msg = messenger.messages[0]!;
    expect(msg.text).toContain('2 recordatorios');
    expect(msg.keyboard).toHaveLength(2);
    expect(msg.keyboard![0]!.map((b) => b.text)).toEqual(['1 ✅ Hecho', '⏰ +2h', '📅 Mañana 9h', '📆 +1 sem']);
    expect(store.reminders.find((r) => r.item_id === a.id)!.status).toBe('sent');
    // segunda pasada: nada nuevo
    expect(await dispatchReminders(deps)).toBe(0);
  });

  it('un recordatorio solo usa los 4 botones sin numerar', async () => {
    const now = ar('2026-12-15T10:00:00');
    const { messenger, deps, add } = await setup(now);
    await add('Pagar luz', 'personal', ar('2026-12-15T09:00:00'));
    await dispatchReminders(deps);
    expect(messenger.messages[0]!.keyboard![0]!.map((b) => b.text)).toEqual(['✅ Hecho', '⏰ +2h', '📅 Mañana 9h', '📆 +1 sem']);
  });

  it('los de trabajo esperan al horario laboral; los personales salen', async () => {
    const now = ar('2026-12-19T11:00:00'); // sábado
    const { store, messenger, deps, add } = await setup(now);
    const w = await add('Informe', 'work', ar('2026-12-19T10:00:00'));
    await add('Regar plantas', 'personal', ar('2026-12-19T10:00:00'));
    expect(await dispatchReminders(deps)).toBe(1);
    expect(messenger.messages[0]!.text).toContain('Regar plantas');
    expect(store.reminders.find((r) => r.item_id === w.id)!.status).toBe('scheduled');
  });

  it('/silencio retiene todo hasta que vence', async () => {
    const now = ar('2026-12-15T10:00:00');
    const { store, messenger, deps, add } = await setup(now);
    await add('Algo', 'personal', ar('2026-12-15T09:00:00'));
    await store.setSetting(MUTED_UNTIL_KEY, ar('2026-12-15T12:00:00').toISOString());
    expect(await dispatchReminders(deps)).toBe(0);
    expect(messenger.messages).toHaveLength(0);
  });

  it('entrega recordatorio explícito en horas de silencio (ej. 22:55 → 23:00) salvo /silencio activo', async () => {
    const now = ar('2026-12-14T23:00:00');
    const { store, messenger, deps } = await setup(now);
    const created2255 = ar('2026-12-14T22:55:00');
    const rem = await store.insertItem({ scope: 'personal', kind: 'reminder', status: 'open', title: 'Sacar a Siembra', remind_at: now });
    rem.created_at = created2255;
    rem.updated_at = created2255;
    await store.scheduleReminder(rem.id, now);

    // Tarea diurna de las 20:00 evaluada a las 23:00 queda retenida
    const task = await store.insertItem({ scope: 'personal', kind: 'task', status: 'open', title: 'Leer mail', due_at: ar('2026-12-14T20:00:00') });
    task.created_at = ar('2026-12-14T10:00:00');
    task.updated_at = ar('2026-12-14T10:00:00');
    await store.scheduleReminder(task.id, ar('2026-12-14T20:00:00'));

    expect(await dispatchReminders(deps)).toBe(1);
    expect(messenger.messages).toHaveLength(1);
    expect(messenger.messages[0]!.text).toContain('Sacar a Siembra');
    expect(store.reminders.find((r) => r.item_id === rem.id)!.status).toBe('sent');
    expect(store.reminders.find((r) => r.item_id === task.id)!.status).toBe('scheduled');
  });

  it('/silencio activo bloquea incluso recordatorio de 5 minutos a las 23:00', async () => {
    const now = ar('2026-12-14T23:00:00');
    const { store, messenger, deps } = await setup(now);
    const rem = await store.insertItem({ scope: 'personal', kind: 'reminder', status: 'open', title: 'Sacar a Siembra', remind_at: now });
    rem.created_at = ar('2026-12-14T22:55:00');
    rem.updated_at = ar('2026-12-14T22:55:00');
    await store.scheduleReminder(rem.id, now);
    await store.setSetting(MUTED_UNTIL_KEY, ar('2026-12-14T23:45:00').toISOString());

    expect(await dispatchReminders(deps)).toBe(0);
    expect(messenger.messages).toHaveLength(0);
    expect(store.reminders.find((r) => r.item_id === rem.id)!.status).toBe('scheduled');
  });

  it('parte en varios mensajes si hay muchos', () => {
    const now = ar('2026-12-15T10:00:00');
    const list = Array.from({ length: 10 }, (_, i) => {
      const item = makeItem({ title: `t${i}` });
      return { item, reminder: { id: `r${i}`, item_id: item.id, trigger_at: now, status: 'scheduled' as const, attempts: 0, last_sent_at: null, created_at: now } };
    });
    const msgs = buildReminderMessages(list, TZ, now);
    expect(msgs.map((m) => m.reminderIds.length)).toEqual([8, 2]);
  });
});

describe('rituales', () => {
  it('briefing matutino separa Trabajo y Personal y cuenta needs_review', async () => {
    const now = ar('2026-12-15T08:30:00');
    const { store, messenger, deps } = await setup(now);
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Daily', due_at: ar('2026-12-15T10:00:00') });
    await store.insertItem({ scope: 'personal', kind: 'task', status: 'open', title: 'Vencida', due_at: ar('2026-12-14T10:00:00') });
    await store.insertItem({ scope: 'personal', kind: 'note', status: 'needs_review', title: 'Dudosa' });
    expect(await morningBriefing(deps)).toBe(true);
    const text = messenger.messages[0]!.text;
    expect(text).toContain('Buen día');
    expect(text).toContain('💼 <b>Trabajo</b>');
    expect(text).toMatch(/⚠️ .*Vencida/);
    expect(text).toContain('1 para revisar');
  });

  it('el fin de semana el briefing omite Trabajo', () => {
    const text = buildAgendaText({ title: 'x', items: [], includeWork: false, reviewCount: 0, timezone: TZ, now: new Date() });
    expect(text).not.toContain('Trabajo');
    expect(text).toContain('Personal');
  });

  it('cierre nocturno sólo escribe si hay needs_review del día', async () => {
    const now = ar('2026-12-15T19:00:00');
    const { store, messenger, deps } = await setup(now);
    expect(await eveningReview(deps)).toBe(false);
    expect(messenger.messages).toHaveLength(0);
    await store.insertItem({ scope: 'personal', kind: 'note', status: 'needs_review', title: 'Dudosa' });
    // FakeStore fecha created_at el 2026-12-15 12:00Z (09:00 local) → cuenta como "de hoy"
    expect(await eveningReview(deps)).toBe(true);
    expect(messenger.messages[0]!.text).toContain('/revisar');
  });

  it('backups: nombre por fecha local y retención de 14', () => {
    expect(backupFilename(new Date('2026-12-15T02:00:00Z'), TZ)).toBe('silo-2026-12-14.json');
    const files = Array.from({ length: 16 }, (_, i) => `silo-2026-12-${String(i + 1).padStart(2, '0')}.json`).concat(['otro.txt']);
    expect(backupsToPrune(files, 14)).toEqual(['silo-2026-12-01.json', 'silo-2026-12-02.json']);
  });
});
