import type { Item, ReminderStatus, Store } from '../domain.js';

/** Margen para aceptar fechas "recién pasadas" (ej. "recordame en un minuto"). */
const GRACE_MS = 5 * 60_000;

/** Momento en que debería sonar el recordatorio de un ítem, o null si no corresponde. */
export function reminderTriggerFor(item: Pick<Item, 'kind' | 'status' | 'due_at' | 'remind_at'>, now: Date): Date | null {
  if (item.status !== 'open' && item.status !== 'needs_review') return null;
  const trigger = item.remind_at ?? (item.kind === 'task' || item.kind === 'reminder' ? item.due_at : null);
  if (!trigger) return null;
  if (trigger.getTime() < now.getTime() - GRACE_MS) return null;
  return trigger;
}

/** Alinea la tabla reminders con el estado actual del ítem. */
export async function syncReminder(store: Store, item: Item, now: Date, status: ReminderStatus = 'scheduled'): Promise<Date | null> {
  const trigger = reminderTriggerFor(item, now);
  if (trigger) {
    await store.scheduleReminder(item.id, trigger, status);
  } else {
    await store.cancelReminders(item.id);
  }
  return trigger;
}
