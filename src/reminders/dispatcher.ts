import type { Logger } from 'pino';
import { escapeHtml, itemLine, reminderButtons, type Keyboard } from '../bot/format.js';
import type { ScheduleConfig } from '../config.js';
import type { DueReminder, Store } from '../domain.js';
import type { Messenger } from '../messenger.js';
import { canDeliverReminder } from '../time.js';

export const MUTED_UNTIL_KEY = 'muted_until';
const MAX_PER_MESSAGE = 8;

export interface DispatcherDeps {
  store: Store;
  messenger: Messenger;
  logger: Logger;
  schedule: ScheduleConfig;
  chatId: number;
  now: () => Date;
}

export async function getMutedUntil(store: Store): Promise<Date | null> {
  const v = await store.getSetting<string>(MUTED_UNTIL_KEY);
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Filtra recordatorios entregables ahora (horario laboral, silencio nocturno, /silencio) y deduplica por ítem. */
export function selectDeliverable(due: DueReminder[], now: Date, schedule: ScheduleConfig, mutedUntil: Date | null): DueReminder[] {
  const seen = new Set<string>();
  return due.filter((d) => {
    if (seen.has(d.item.id)) return false;
    const referenceAt = new Date(Math.max(d.item.created_at.getTime(), d.item.updated_at.getTime()));
    if (!canDeliverReminder({ scope: d.item.scope, kind: d.item.kind, triggerAt: d.reminder.trigger_at, referenceAt }, now, schedule, mutedUntil)) {
      return false;
    }
    seen.add(d.item.id);
    return true;
  });
}

/** Arma el/los mensajes agrupados de recordatorios. */
export function buildReminderMessages(list: DueReminder[], timezone: string, now: Date): Array<{ text: string; keyboard: Keyboard; reminderIds: string[] }> {
  const out: Array<{ text: string; keyboard: Keyboard; reminderIds: string[] }> = [];
  for (let i = 0; i < list.length; i += MAX_PER_MESSAGE) {
    const chunk = list.slice(i, i + MAX_PER_MESSAGE);
    if (chunk.length === 1) {
      const { item, reminder } = chunk[0]!;
      const body = item.summary && item.summary !== item.title ? `\n<i>${escapeHtml(item.summary.slice(0, 280))}</i>` : '';
      out.push({
        text: `⏰ <b>Recordatorio</b>\n${itemLine(item, timezone, now)}${body}`,
        keyboard: [reminderButtons(item.id)],
        reminderIds: [reminder.id],
      });
    } else {
      const lines = chunk.map((d, idx) => itemLine(d.item, timezone, now, idx + 1));
      out.push({
        text: `⏰ <b>${chunk.length} recordatorios</b>\n${lines.join('\n')}`,
        keyboard: chunk.map((d, idx) => reminderButtons(d.item.id, `${idx + 1}`)),
        reminderIds: chunk.map((d) => d.reminder.id),
      });
    }
  }
  return out;
}

/** Job cada minuto: dispara recordatorios vencidos agrupados en un solo mensaje. */
export async function dispatchReminders(deps: DispatcherDeps): Promise<number> {
  const now = deps.now();
  const due = await deps.store.listDueReminders(now);
  if (due.length === 0) return 0;
  const mutedUntil = await getMutedUntil(deps.store);
  const deliverable = selectDeliverable(due, now, deps.schedule, mutedUntil);
  if (deliverable.length === 0) return 0;

  let sent = 0;
  for (const msg of buildReminderMessages(deliverable, deps.schedule.timezone, now)) {
    await deps.messenger.send(deps.chatId, msg.text, msg.keyboard);
    await deps.store.markRemindersSent(msg.reminderIds, now);
    sent += msg.reminderIds.length;
  }
  // Duplicados del mismo ítem que no se mostraron: los damos por enviados también.
  const shown = new Set(deliverable.map((d) => d.reminder.id));
  const dupes = due.filter((d) => !shown.has(d.reminder.id) && deliverable.some((x) => x.item.id === d.item.id)).map((d) => d.reminder.id);
  await deps.store.markRemindersSent(dupes, now);
  deps.logger.info({ sent }, 'Recordatorios enviados');
  return sent;
}
