import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { escapeHtml, itemLine, reminderButtons, type Keyboard } from '../bot/format.js';
import type { ScheduleConfig } from '../config.js';
import {
  MAX_REMINDER_ATTEMPTS,
  type DueReminder,
  type DueReminderCursor,
  type Item,
  type Store,
} from '../domain.js';
import type { Messenger } from '../messenger.js';
import { canDeliverReminder, isMuted } from '../time.js';

export { MAX_REMINDER_ATTEMPTS };
export const MUTED_UNTIL_KEY = 'muted_until';
export const REMINDER_LEASE_MS = 2 * 60_000;
export const BASE_RETRY_DELAY_MS = 60_000;
export const MAX_RETRY_DELAY_MS = 15 * 60_000;
export const DUE_REMINDER_PAGE_SIZE = 500;
export const MAX_DUE_SCAN_PAGES = 20;
export const MAX_DELIVERABLE_PER_TICK = 64;

const MAX_PER_MESSAGE = 8;
const MAX_MESSAGE_HTML_LEN = 3800;
const MAX_TITLE_CHARS = 350;
const MAX_SUMMARY_CHARS = 280;
const MAX_SKIPPED_SIBLING_TRACK = 256;
const MAX_DUPES_PER_ITEM = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DispatcherDeps {
  store: Store;
  messenger: Messenger;
  logger: Logger;
  schedule: ScheduleConfig;
  chatId: number;
  now: () => Date;
}

export type ClassifiedSendError = {
  kind: 'rate_limit' | 'payload_invalid' | 'permanent' | 'transient';
  message: string;
  statusCode?: number;
  retryAfterSeconds?: number;
  chatWide?: boolean;
};

type PendingAckEntry = {
  sentAt: Date;
  itemId: string;
  leaseToken: string;
};

/** Registro en memoria por instancia de Store para evitar reenvíos si falla la BD tras enviar a Telegram. */
const pendingSentAcks = new WeakMap<Store, Map<string, PendingAckEntry>>();

function getPendingAckMap(store: Store): Map<string, PendingAckEntry> {
  let map = pendingSentAcks.get(store);
  if (!map) {
    map = new Map();
    pendingSentAcks.set(store, map);
  }
  return map;
}

export async function getMutedUntil(store: Store): Promise<Date | null> {
  const v = await store.getSetting<string>(MUTED_UNTIL_KEY);
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Backoff exponencial por intento (1m, 2m, 4m, 8m, tope 15m), respetando retry_after si es mayor. */
export function computeRetryDelayMs(attemptNumber: number, retryAfterSeconds?: number): number {
  const exp = Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * 2 ** Math.max(0, attemptNumber - 1));
  const retryAfterMs = retryAfterSeconds && retryAfterSeconds > 0 ? Math.ceil(retryAfterSeconds * 1000) : 0;
  return Math.max(exp, retryAfterMs);
}

function clipText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** Limpia mensajes de error para evitar volcar payloads privados, tags con texto del usuario o tokens. */
export function sanitizeErrorText(raw: string): string {
  let clean = raw.replace(/\s+/g, ' ').trim();
  clean = clean.replace(/bot\d+:[A-Za-z0-9_-]+/gi, 'bot[redactado]');
  clean = clean.replace(/Bearer\s+\S+/gi, 'Bearer [redactado]');
  clean = clean.replace(/\b(tag|entity)\s+"[^"]*"/gi, '$1 "[redactado]"');
  if (/["']?(?:text|chat_id|reply_markup|caption|callback_data)["']?\s*[:=]/i.test(clean)) {
    const jsonIdx = clean.indexOf('{');
    clean = jsonIdx >= 0 ? `${clean.slice(0, jsonIdx).trim()} [payload redactado]`.trim() : '[payload redactado]';
  }
  return clipText(clean || 'Error', 200);
}

function safeErrorLogFields(err: unknown, info?: ClassifiedSendError): Record<string, unknown> {
  const obj = typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : undefined;
  const errorName = err instanceof Error && err.name ? err.name : 'Error';
  const fields: Record<string, unknown> = { errorName };
  if (typeof obj?.method === 'string') fields.telegramMethod = obj.method;
  if (typeof obj?.code === 'string') fields.errorCode = obj.code;
  if (info) {
    fields.errorKind = info.kind;
    if (info.statusCode !== undefined) fields.statusCode = info.statusCode;
    if (info.retryAfterSeconds !== undefined) fields.retryAfterSeconds = info.retryAfterSeconds;
    fields.reason = info.message;
  } else {
    const rawMsg = err instanceof Error ? err.message : typeof err === 'string' ? err : 'Error';
    fields.reason = sanitizeErrorText(rawMsg);
  }
  return fields;
}

/** Clasifica errores de envío de Telegram / red para decidir reintento, aislamiento o descarte. */
export function classifySendError(err: unknown): ClassifiedSendError {
  const obj = typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : undefined;
  const rawCode = obj?.error_code ?? obj?.statusCode ?? obj?.status;
  const statusCode = typeof rawCode === 'number' && Number.isFinite(rawCode) ? rawCode : undefined;
  const description = typeof obj?.description === 'string' ? obj.description : undefined;
  const errMsg = err instanceof Error ? err.message : typeof err === 'string' ? err : 'Send error';
  const rawSource = description ?? errMsg;
  const sanitized = sanitizeErrorText(rawSource);
  const message = statusCode !== undefined && description ? `Telegram ${statusCode}: ${sanitized}` : sanitized;

  const params = typeof obj?.parameters === 'object' && obj.parameters !== null ? (obj.parameters as Record<string, unknown>) : undefined;
  const rawRetryAfter = params?.retry_after ?? obj?.retry_after ?? obj?.retryAfter;
  let retryAfterSeconds =
    typeof rawRetryAfter === 'number' && Number.isFinite(rawRetryAfter) && rawRetryAfter > 0 ? rawRetryAfter : undefined;
  if (retryAfterSeconds === undefined) {
    const match = /retry after (\d+)/i.exec(rawSource);
    if (match?.[1]) retryAfterSeconds = Number(match[1]);
  }

  if (statusCode === 429 || /too many requests/i.test(message)) {
    return {
      kind: 'rate_limit',
      message,
      ...(statusCode !== undefined ? { statusCode } : {}),
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      chatWide: true,
    };
  }

  if (statusCode !== undefined && statusCode >= 400 && statusCode < 500 && statusCode !== 408) {
    const chatWide400 = /chat not found|peer_id_invalid|chat_write_forbidden|user is deactivated|bot was kicked|bot was blocked/i.test(
      message,
    );
    if (statusCode === 400 && !chatWide400) {
      return { kind: 'payload_invalid', message, statusCode };
    }
    return {
      kind: 'permanent',
      message,
      statusCode,
      chatWide: statusCode === 401 || statusCode === 403 || chatWide400,
    };
  }

  return {
    kind: 'transient',
    message,
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}

/** Filtra recordatorios entregables ahora (horario laboral, silencio nocturno, /silencio) y deduplica por ítem. */
export function selectDeliverable(due: DueReminder[], now: Date, schedule: ScheduleConfig, mutedUntil: Date | null): DueReminder[] {
  const seenItems = new Set<string>();
  const seenReminders = new Set<string>();
  const nowMs = now.getTime();
  return due.filter((d) => {
    if (seenItems.has(d.item.id) || seenReminders.has(d.reminder.id)) return false;
    if (d.reminder.status !== 'scheduled' && d.reminder.status !== 'snoozed') return false;
    if (d.reminder.attempts >= MAX_REMINDER_ATTEMPTS) return false;
    if (d.reminder.trigger_at.getTime() > nowMs) return false;
    if (d.item.status !== 'open' && d.item.status !== 'needs_review') return false;
    const referenceAt = new Date(Math.max(d.item.created_at.getTime(), d.item.updated_at.getTime()));
    if (!canDeliverReminder({ scope: d.item.scope, kind: d.item.kind, triggerAt: d.reminder.trigger_at, referenceAt }, now, schedule, mutedUntil)) {
      return false;
    }
    seenItems.add(d.item.id);
    seenReminders.add(d.reminder.id);
    return true;
  });
}

function safeItemForFormat(item: Item): Item {
  return item.title.length > MAX_TITLE_CHARS ? { ...item, title: clipText(item.title, MAX_TITLE_CHARS) } : item;
}

type BuiltReminderChunk = {
  entries: DueReminder[];
  text: string;
  keyboard: Keyboard;
  reminderIds: string[];
};

function formatReminderChunk(chunk: DueReminder[], timezone: string, now: Date): BuiltReminderChunk {
  if (chunk.length === 1) {
    const entry = chunk[0]!;
    const safeItem = safeItemForFormat(entry.item);
    const rawSummary = entry.item.summary && entry.item.summary !== entry.item.title ? clipText(entry.item.summary, MAX_SUMMARY_CHARS) : '';
    const body = rawSummary ? `\n<i>${escapeHtml(rawSummary)}</i>` : '';
    return {
      entries: chunk,
      text: `⏰ <b>Recordatorio</b>\n${itemLine(safeItem, timezone, now)}${body}`,
      keyboard: [reminderButtons(entry.item.id)],
      reminderIds: [entry.reminder.id],
    };
  }
  const lines = chunk.map((d, idx) => itemLine(safeItemForFormat(d.item), timezone, now, idx + 1));
  return {
    entries: chunk,
    text: `⏰ <b>${chunk.length} recordatorios</b>\n${lines.join('\n')}`,
    keyboard: chunk.map((d, idx) => reminderButtons(d.item.id, `${idx + 1}`)),
    reminderIds: chunk.map((d) => d.reminder.id),
  };
}

function buildReminderChunks(list: DueReminder[], timezone: string, now: Date): BuiltReminderChunk[] {
  const out: BuiltReminderChunk[] = [];
  let current: DueReminder[] = [];
  for (const entry of list) {
    if (current.length >= MAX_PER_MESSAGE) {
      out.push(formatReminderChunk(current, timezone, now));
      current = [entry];
      continue;
    }
    const candidate = [...current, entry];
    if (current.length > 0 && formatReminderChunk(candidate, timezone, now).text.length > MAX_MESSAGE_HTML_LEN) {
      out.push(formatReminderChunk(current, timezone, now));
      current = [entry];
      continue;
    }
    current = candidate;
  }
  if (current.length > 0) {
    out.push(formatReminderChunk(current, timezone, now));
  }
  return out;
}

/** Arma el/los mensajes agrupados de recordatorios. */
export function buildReminderMessages(list: DueReminder[], timezone: string, now: Date): Array<{ text: string; keyboard: Keyboard; reminderIds: string[] }> {
  return buildReminderChunks(list, timezone, now).map(({ text, keyboard, reminderIds }) => ({
    text,
    keyboard,
    reminderIds,
  }));
}

async function flushPendingSentAcks(deps: DispatcherDeps): Promise<void> {
  const pending = pendingSentAcks.get(deps.store);
  if (!pending || pending.size === 0) return;

  const buckets = new Map<string, { sentAt: Date; leaseToken: string; ids: string[] }>();
  for (const [id, info] of pending) {
    const key = `${info.leaseToken}|${info.sentAt.getTime()}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.ids.push(id);
    else buckets.set(key, { sentAt: info.sentAt, leaseToken: info.leaseToken, ids: [id] });
  }

  for (const { sentAt, leaseToken, ids } of buckets.values()) {
    try {
      await deps.store.markRemindersSent(ids, sentAt, leaseToken);
      for (const id of ids) pending.delete(id);
    } catch (err) {
      deps.logger.warn(
        { ...safeErrorLogFields(err), reminderIds: ids },
        'Sigue pendiente persistir recordatorios ya enviados a Telegram',
      );
    }
  }
}

function isAlreadyPendingAck(store: Store, d: DueReminder): boolean {
  const pending = pendingSentAcks.get(store);
  return Boolean(pending && pending.has(d.reminder.id));
}

async function confirmChunkSent(
  deps: DispatcherDeps,
  entries: DueReminder[],
  duplicateReminders: DueReminder[],
  sentAt: Date,
  leaseToken: string,
): Promise<void> {
  const pending = getPendingAckMap(deps.store);
  const all = [...entries, ...duplicateReminders];
  const allIds: string[] = [];
  for (const d of all) {
    allIds.push(d.reminder.id);
    pending.set(d.reminder.id, { sentAt, itemId: d.item.id, leaseToken });
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await deps.store.markRemindersSent(allIds, sentAt, leaseToken);
      for (const id of allIds) pending.delete(id);
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  deps.logger.error(
    { ...safeErrorLogFields(lastErr), reminderIds: allIds },
    'Recordatorio entregado en Telegram pero falló markRemindersSent; se reconciliará sin reenviar',
  );
}

async function recordChunkFailure(
  deps: DispatcherDeps,
  entries: DueReminder[],
  duplicatesByItemId: Map<string, DueReminder[]>,
  info: ClassifiedSendError,
  failedAt: Date,
  leaseToken: string,
): Promise<void> {
  const permanent = info.kind === 'permanent' || info.kind === 'payload_invalid';
  const groups = new Map<string, { ids: string[]; nextRetryAt: Date | null; permanent: boolean }>();

  for (const entry of entries) {
    const nextAttempt = entry.reminder.attempts + 1;
    const isExhausted = permanent || nextAttempt >= MAX_REMINDER_ATTEMPTS;
    const delayMs = isExhausted ? 0 : computeRetryDelayMs(nextAttempt, info.retryAfterSeconds);
    const nextRetryAt = isExhausted ? null : new Date(failedAt.getTime() + delayMs);
    const key = isExhausted ? 'perm' : String(nextRetryAt!.getTime());

    let group = groups.get(key);
    if (!group) {
      group = { ids: [], nextRetryAt, permanent: isExhausted };
      groups.set(key, group);
    }
    group.ids.push(entry.reminder.id);
    const dupes = duplicatesByItemId.get(entry.item.id) ?? [];
    for (const dup of dupes) {
      group.ids.push(dup.reminder.id);
    }
  }

  for (const group of groups.values()) {
    await deps.store.failReminders(group.ids, {
      at: failedAt,
      nextRetryAt: group.nextRetryAt,
      error: info.message,
      permanent: group.permanent,
      leaseToken,
    });
  }
}

function computeRateLimitDeferUntil(
  failedAt: Date,
  retryAfterSeconds: number | undefined,
  current: Date | undefined,
): Date {
  const deferMs =
    retryAfterSeconds && retryAfterSeconds > 0
      ? Math.max(1_000, Math.ceil(retryAfterSeconds * 1000))
      : BASE_RETRY_DELAY_MS;
  const candidate = new Date(failedAt.getTime() + deferMs);
  return current && current.getTime() > candidate.getTime() ? current : candidate;
}

function groupDuplicatesByItem(allDue: DueReminder[], selected: DueReminder[]): Map<string, DueReminder[]> {
  const selectedIds = new Set(selected.map((d) => d.reminder.id));
  const selectedItems = new Set(selected.map((d) => d.item.id));
  const map = new Map<string, DueReminder[]>();
  for (const d of allDue) {
    if (selectedIds.has(d.reminder.id) || !selectedItems.has(d.item.id)) continue;
    const list = map.get(d.item.id);
    if (list) list.push(d);
    else map.set(d.item.id, [d]);
  }
  return map;
}

function compareDueCursor(a: DueReminderCursor, b: DueReminderCursor): number {
  const tDiff = a.triggerAt.getTime() - b.triggerAt.getTime();
  if (tDiff !== 0) return tDiff;
  const cDiff = a.createdAt.getTime() - b.createdAt.getTime();
  if (cDiff !== 0) return cDiff;
  const aId = a.id.toLowerCase();
  const bId = b.id.toLowerCase();
  return aId < bId ? -1 : aId > bId ? 1 : 0;
}

function cursorOf(d: DueReminder): DueReminderCursor {
  return {
    triggerAt: d.reminder.trigger_at,
    createdAt: d.reminder.created_at,
    id: d.reminder.id,
  };
}

/**
 * Pagina recordatorios vencidos con cursor estable (trigger_at, created_at, id) hasta reunir elegibles,
 * acotando páginas y memoria para evitar tanto inanición tras >500 retenidos como loops o carga ilimitada.
 */
async function scanDeliverableReminders(
  deps: DispatcherDeps,
  now: Date,
  mutedUntil: Date | null,
): Promise<{ deliverable: DueReminder[]; dupesByItem: Map<string, DueReminder[]> }> {
  const deliverable: DueReminder[] = [];
  const dupesByItem = new Map<string, DueReminder[]>();
  const earlierSkippedByItem = new Map<string, DueReminder[]>();
  const seenDeliverableItems = new Set<string>();
  const seenReminders = new Set<string>();
  let cursor: DueReminderCursor | undefined;

  for (let page = 0; page < MAX_DUE_SCAN_PAGES; page++) {
    const rawPage = await deps.store.listDueReminders(now, {
      limit: DUE_REMINDER_PAGE_SIZE,
      ...(cursor ? { after: cursor } : {}),
    });
    if (rawPage.length === 0) break;

    const nextCursor = cursorOf(rawPage[rawPage.length - 1]!);
    if (cursor && compareDueCursor(nextCursor, cursor) <= 0) {
      break;
    }

    for (const d of rawPage) {
      if (cursor && compareDueCursor(cursorOf(d), cursor) <= 0) continue;
      if (seenReminders.has(d.reminder.id)) continue;
      seenReminders.add(d.reminder.id);
      if (isAlreadyPendingAck(deps.store, d)) continue;

      if (seenDeliverableItems.has(d.item.id)) {
        const list = dupesByItem.get(d.item.id);
        if (list) {
          if (list.length < MAX_DUPES_PER_ITEM) list.push(d);
        } else {
          dupesByItem.set(d.item.id, [d]);
        }
        continue;
      }

      if (deliverable.length >= MAX_DELIVERABLE_PER_TICK) {
        continue;
      }

      if (selectDeliverable([d], now, deps.schedule, mutedUntil).length > 0) {
        deliverable.push(d);
        seenDeliverableItems.add(d.item.id);
        const earlier = earlierSkippedByItem.get(d.item.id);
        if (earlier && earlier.length > 0) {
          dupesByItem.set(d.item.id, earlier);
          earlierSkippedByItem.delete(d.item.id);
        }
      } else {
        const existingSkipped = earlierSkippedByItem.get(d.item.id);
        if (existingSkipped) {
          if (existingSkipped.length < 4) existingSkipped.push(d);
        } else if (earlierSkippedByItem.size < MAX_SKIPPED_SIBLING_TRACK) {
          earlierSkippedByItem.set(d.item.id, [d]);
        }
      }
    }

    cursor = nextCursor;
    if (rawPage.length < DUE_REMINDER_PAGE_SIZE) break;
    if (deliverable.length >= MAX_DELIVERABLE_PER_TICK) break;
  }

  return { deliverable, dupesByItem };
}

/**
 * Revalida reserva vigente (renewOnly), estado actual en BD, /silencio y reloj antes de enviar
 * tras cualquier intento previo (siguiente lote, división de lote o fallback individual).
 */
async function revalidateBeforeSend(
  deps: DispatcherDeps,
  targetEntries: DueReminder[],
  dupesMap: Map<string, DueReminder[]>,
  leaseToken: string,
  remainingClaimedIds: Set<string>,
): Promise<{ deliverable: DueReminder[]; dupesByItem: Map<string, DueReminder[]>; checkedAt: Date }> {
  const checkedAt = deps.now();
  const idsToCheck: string[] = [];
  for (const entry of targetEntries) {
    idsToCheck.push(entry.reminder.id);
    for (const dup of dupesMap.get(entry.item.id) ?? []) {
      idsToCheck.push(dup.reminder.id);
    }
  }
  if (idsToCheck.length === 0) {
    return { deliverable: [], dupesByItem: new Map(), checkedAt };
  }

  const refreshed = await deps.store.claimReminders(idsToCheck, leaseToken, checkedAt, REMINDER_LEASE_MS, {
    renewOnly: true,
  });
  const refreshedSet = new Set(refreshed.map((d) => d.reminder.id));
  for (const id of idsToCheck) {
    if (!refreshedSet.has(id)) remainingClaimedIds.delete(id);
  }
  if (refreshed.length === 0) {
    return { deliverable: [], dupesByItem: new Map(), checkedAt };
  }

  const currentMuted = await getMutedUntil(deps.store);
  const deliverable = selectDeliverable(refreshed, checkedAt, deps.schedule, currentMuted);
  const dupesByItem = groupDuplicatesByItem(refreshed, deliverable);

  const keptIds = new Set<string>();
  for (const d of deliverable) {
    keptIds.add(d.reminder.id);
    for (const dup of dupesByItem.get(d.item.id) ?? []) {
      keptIds.add(dup.reminder.id);
    }
  }
  const toReleaseNow = refreshed.map((d) => d.reminder.id).filter((id) => !keptIds.has(id));
  if (toReleaseNow.length > 0) {
    for (const id of toReleaseNow) remainingClaimedIds.delete(id);
    await deps.store.releaseReminders(toReleaseNow, leaseToken, checkedAt).catch((err) => {
      deps.logger.warn(safeErrorLogFields(err), 'No se pudo liberar reserva tras revalidación');
    });
  }

  return { deliverable, dupesByItem, checkedAt };
}

async function deliverMinimalFallback(
  deps: DispatcherDeps,
  entry: DueReminder,
  entryDupes: DueReminder[],
  priorPayloadError: ClassifiedSendError,
  leaseToken: string,
  remainingClaimedIds: Set<string>,
): Promise<{ sent: boolean; abortBatch?: boolean; deferUntil?: Date }> {
  const revalidated = await revalidateBeforeSend(
    deps,
    [entry],
    new Map([[entry.item.id, entryDupes]]),
    leaseToken,
    remainingClaimedIds,
  );
  if (revalidated.deliverable.length === 0) {
    return { sent: false };
  }

  const freshEntry = revalidated.deliverable[0]!;
  const freshDupes = revalidated.dupesByItem.get(freshEntry.item.id) ?? [];
  const clearClaimed = () => {
    remainingClaimedIds.delete(freshEntry.reminder.id);
    for (const d of freshDupes) remainingClaimedIds.delete(d.reminder.id);
  };

  const markupErr = /button_data_invalid|reply_markup|inline keyboard|callback_data/i.test(priorPayloadError.message);
  const keyboard = !markupErr && UUID_RE.test(freshEntry.item.id) ? [reminderButtons(freshEntry.item.id)] : undefined;
  const safeText = `⏰ <b>Recordatorio</b>\n• ${escapeHtml(clipText(freshEntry.item.title || 'Recordatorio', 200))}`;

  try {
    await deps.messenger.send(deps.chatId, safeText, keyboard);
    const sentAt = deps.now();
    await confirmChunkSent(deps, [freshEntry], freshDupes, sentAt, leaseToken);
    clearClaimed();
    return { sent: true };
  } catch (fallbackErr) {
    const failedAt = deps.now();
    const fallbackInfo = classifySendError(fallbackErr);
    await recordChunkFailure(
      deps,
      [freshEntry],
      new Map([[freshEntry.item.id, freshDupes]]),
      fallbackInfo,
      failedAt,
      leaseToken,
    );
    clearClaimed();
    deps.logger.error(
      { ...safeErrorLogFields(fallbackErr, fallbackInfo), reminderId: freshEntry.reminder.id },
      'Falló envío de recordatorio individual y su respaldo',
    );
    if (fallbackInfo.kind === 'rate_limit') {
      return {
        sent: false,
        abortBatch: true,
        deferUntil: computeRateLimitDeferUntil(failedAt, fallbackInfo.retryAfterSeconds, undefined),
      };
    }
    return { sent: false, abortBatch: Boolean(fallbackInfo.chatWide) };
  }
}

async function deliverSplitIndividualEntry(
  deps: DispatcherDeps,
  entry: DueReminder,
  dupesMap: Map<string, DueReminder[]>,
  leaseToken: string,
  remainingClaimedIds: Set<string>,
): Promise<{ sent: boolean; abortBatch?: boolean; deferUntil?: Date }> {
  const revalidated = await revalidateBeforeSend(deps, [entry], dupesMap, leaseToken, remainingClaimedIds);
  if (revalidated.deliverable.length === 0) {
    return { sent: false };
  }

  const freshEntry = revalidated.deliverable[0]!;
  const freshDupes = revalidated.dupesByItem.get(freshEntry.item.id) ?? [];
  const clearClaimed = () => {
    remainingClaimedIds.delete(freshEntry.reminder.id);
    for (const d of freshDupes) remainingClaimedIds.delete(d.reminder.id);
  };

  const singleChunk = formatReminderChunk([freshEntry], deps.schedule.timezone, revalidated.checkedAt);
  try {
    await deps.messenger.send(deps.chatId, singleChunk.text, singleChunk.keyboard);
    const sentAt = deps.now();
    await confirmChunkSent(deps, [freshEntry], freshDupes, sentAt, leaseToken);
    clearClaimed();
    return { sent: true };
  } catch (err) {
    const info = classifySendError(err);
    if (info.kind === 'payload_invalid') {
      return deliverMinimalFallback(deps, freshEntry, freshDupes, info, leaseToken, remainingClaimedIds);
    }

    const failedAt = deps.now();
    await recordChunkFailure(deps, [freshEntry], new Map([[freshEntry.item.id, freshDupes]]), info, failedAt, leaseToken);
    clearClaimed();
    if (info.kind === 'rate_limit') {
      deps.logger.warn(
        { ...safeErrorLogFields(err, info), reminderId: freshEntry.reminder.id },
        'Rate limit en recordatorio',
      );
      return {
        sent: false,
        abortBatch: true,
        deferUntil: computeRateLimitDeferUntil(failedAt, info.retryAfterSeconds, undefined),
      };
    }
    if (info.kind === 'permanent') {
      deps.logger.error(
        { ...safeErrorLogFields(err, info), reminderId: freshEntry.reminder.id },
        'Fallo permanente al enviar recordatorio',
      );
      return { sent: false, abortBatch: Boolean(info.chatWide) };
    }
    deps.logger.warn(
      { ...safeErrorLogFields(err, info), reminderId: freshEntry.reminder.id, attempt: freshEntry.reminder.attempts + 1 },
      'Falló envío de recordatorio; se reintentará',
    );
    return { sent: false };
  }
}

/** Job cada minuto: dispara recordatorios vencidos agrupados con claim atómico, aislamiento y reintentos. */
export async function dispatchReminders(deps: DispatcherDeps): Promise<number> {
  await flushPendingSentAcks(deps);

  const now = deps.now();
  const mutedUntil = await getMutedUntil(deps.store);
  if (isMuted(mutedUntil, now)) return 0;

  const { deliverable: initialDeliverable, dupesByItem: initialDupes } = await scanDeliverableReminders(
    deps,
    now,
    mutedUntil,
  );
  if (initialDeliverable.length === 0) return 0;

  const candidateIds: string[] = [];
  for (const d of initialDeliverable) {
    candidateIds.push(d.reminder.id);
    for (const dup of initialDupes.get(d.item.id) ?? []) {
      candidateIds.push(dup.reminder.id);
    }
  }

  const leaseToken = randomUUID();
  const claimNow = deps.now();
  const claimed = await deps.store.claimReminders(candidateIds, leaseToken, claimNow, REMINDER_LEASE_MS);
  if (claimed.length === 0) return 0;

  const remainingClaimedIds = new Set(claimed.map((d) => d.reminder.id));
  let rateLimitDeferUntil: Date | undefined;
  let sent = 0;

  try {
    const postClaimNow = deps.now();
    const postClaimMuted = await getMutedUntil(deps.store);
    let pendingEntries = selectDeliverable(claimed, postClaimNow, deps.schedule, postClaimMuted);
    let currentDupesMap = groupDuplicatesByItem(claimed, pendingEntries);

    const initialKeptIds = new Set<string>();
    for (const d of pendingEntries) {
      initialKeptIds.add(d.reminder.id);
      for (const dup of currentDupesMap.get(d.item.id) ?? []) {
        initialKeptIds.add(dup.reminder.id);
      }
    }
    const initialSkippedIds = claimed.map((d) => d.reminder.id).filter((id) => !initialKeptIds.has(id));
    if (initialSkippedIds.length > 0) {
      for (const id of initialSkippedIds) remainingClaimedIds.delete(id);
      await deps.store.releaseReminders(initialSkippedIds, leaseToken, postClaimNow).catch((err) => {
        deps.logger.warn(safeErrorLogFields(err), 'No se pudo liberar reserva inicial filtrada');
      });
    }

    let currentChunkNow = postClaimNow;
    let isFirstSend = true;

    while (pendingEntries.length > 0) {
      if (!isFirstSend) {
        const revalidated = await revalidateBeforeSend(
          deps,
          pendingEntries,
          currentDupesMap,
          leaseToken,
          remainingClaimedIds,
        );
        pendingEntries = revalidated.deliverable;
        currentDupesMap = revalidated.dupesByItem;
        currentChunkNow = revalidated.checkedAt;
        if (pendingEntries.length === 0) break;
      }
      isFirstSend = false;

      const chunks = buildReminderChunks(pendingEntries, deps.schedule.timezone, currentChunkNow);
      const msg = chunks[0]!;
      const handledItems = new Set(msg.entries.map((e) => e.item.id));
      pendingEntries = pendingEntries.filter((e) => !handledItems.has(e.item.id));

      const msgDupes: DueReminder[] = [];
      for (const entry of msg.entries) {
        for (const dup of currentDupesMap.get(entry.item.id) ?? []) {
          msgDupes.push(dup);
        }
      }
      const markHandled = (entriesToClear: DueReminder[], dupesToClear: DueReminder[]) => {
        for (const e of entriesToClear) remainingClaimedIds.delete(e.reminder.id);
        for (const d of dupesToClear) remainingClaimedIds.delete(d.reminder.id);
      };

      let abortRemaining = false;

      try {
        await deps.messenger.send(deps.chatId, msg.text, msg.keyboard);
        const sentAt = deps.now();
        await confirmChunkSent(deps, msg.entries, msgDupes, sentAt, leaseToken);
        markHandled(msg.entries, msgDupes);
        sent += msg.entries.length;
      } catch (err) {
        const info = classifySendError(err);

        if (info.kind === 'payload_invalid' && msg.entries.length > 1) {
          deps.logger.warn(
            { ...safeErrorLogFields(err, info), count: msg.entries.length },
            'Falló mensaje agrupado por formato; enviando recordatorios por separado',
          );
          for (const entry of msg.entries) {
            const res = await deliverSplitIndividualEntry(
              deps,
              entry,
              currentDupesMap,
              leaseToken,
              remainingClaimedIds,
            );
            if (res.sent) sent += 1;
            if (res.deferUntil) {
              rateLimitDeferUntil =
                rateLimitDeferUntil && rateLimitDeferUntil.getTime() > res.deferUntil.getTime()
                  ? rateLimitDeferUntil
                  : res.deferUntil;
            }
            if (res.abortBatch) {
              abortRemaining = true;
              break;
            }
          }
        } else if (info.kind === 'payload_invalid' && msg.entries.length === 1) {
          const res = await deliverMinimalFallback(
            deps,
            msg.entries[0]!,
            msgDupes,
            info,
            leaseToken,
            remainingClaimedIds,
          );
          if (res.sent) sent += 1;
          if (res.deferUntil) {
            rateLimitDeferUntil =
              rateLimitDeferUntil && rateLimitDeferUntil.getTime() > res.deferUntil.getTime()
                ? rateLimitDeferUntil
                : res.deferUntil;
          }
          if (res.abortBatch) {
            abortRemaining = true;
          }
        } else {
          const failedAt = deps.now();
          await recordChunkFailure(deps, msg.entries, currentDupesMap, info, failedAt, leaseToken);
          markHandled(msg.entries, msgDupes);
          if (info.kind === 'rate_limit') {
            rateLimitDeferUntil = computeRateLimitDeferUntil(failedAt, info.retryAfterSeconds, rateLimitDeferUntil);
            deps.logger.warn(
              { ...safeErrorLogFields(err, info), reminderIds: msg.reminderIds },
              'Rate limit de Telegram al enviar recordatorios; posponiendo resto del lote',
            );
            abortRemaining = true;
          } else if (info.kind === 'permanent') {
            deps.logger.error(
              { ...safeErrorLogFields(err, info), reminderIds: msg.reminderIds },
              'Fallo permanente al enviar recordatorios; no se reintentará',
            );
            if (info.chatWide) abortRemaining = true;
          } else {
            deps.logger.warn(
              { ...safeErrorLogFields(err, info), reminderIds: msg.reminderIds },
              'Falló envío de recordatorios; se reintentará con backoff',
            );
          }
        }
      }

      if (abortRemaining) break;
    }
  } finally {
    if (remainingClaimedIds.size > 0) {
      await deps.store.releaseReminders([...remainingClaimedIds], leaseToken, deps.now(), rateLimitDeferUntil).catch((err) => {
        deps.logger.warn(safeErrorLogFields(err), 'No se pudo liberar el lease de recordatorios pendientes');
      });
    }
  }

  if (sent > 0) {
    deps.logger.info({ sent }, 'Recordatorios enviados');
  }
  return sent;
}
