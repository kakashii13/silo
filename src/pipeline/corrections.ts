import type { Logger } from 'pino';
import { buildEditPrompt } from '../ai/prompts.js';
import type { EditPatch } from '../ai/schemas.js';
import type { AiService } from '../ai/service.js';
import {
  dateMenuKeyboard,
  itemDate,
  kindMenuKeyboard,
  receiptKeyboard,
  receiptText,
  type CallbackAction,
  type Keyboard,
} from '../bot/format.js';
import type { Item, ItemPatch, Store } from '../domain.js';
import type { Messenger } from '../messenger.js';
import { parseLocalDateTime, resolveQuickDate } from '../time.js';
import { resolveProject } from './process-capture.js';
import { syncReminder } from './reminders.js';

export interface CorrectionDeps {
  store: Store;
  messenger: Messenger;
  logger: Logger;
  config: { timezone: string; confidenceThreshold: number };
  now: () => Date;
}

/** Campos cuyo cambio se registra en `corrections` para aprendizaje few-shot. */
const TRACKED_FIELDS: ReadonlyArray<keyof ItemPatch> = [
  'scope',
  'kind',
  'status',
  'title',
  'priority',
  'project_id',
  'due_at',
  'remind_at',
  'tags',
];

function serialize(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.join(',');
  return String(v);
}

function sameValue(a: unknown, b: unknown): boolean {
  return serialize(a) === serialize(b);
}

/**
 * Aplica un cambio a un ítem, registra cada campo modificado en `corrections`
 * y re-sincroniza el recordatorio si cambió fecha/estado/tipo.
 */
export async function applyItemChange(
  deps: Pick<CorrectionDeps, 'store' | 'now'>,
  item: Item,
  patch: ItemPatch,
  options: { rawSnippet?: string | null; reminderStatus?: 'scheduled' | 'snoozed' } = {},
): Promise<{ item: Item; changed: Array<keyof ItemPatch> }> {
  const effective: ItemPatch = {};
  const changed: Array<keyof ItemPatch> = [];
  for (const [key, value] of Object.entries(patch) as Array<[keyof ItemPatch, unknown]>) {
    if (value === undefined) continue;
    if (!sameValue(item[key], value)) {
      (effective as Record<string, unknown>)[key] = value;
      changed.push(key);
    }
  }
  if (changed.length === 0) return { item, changed };

  const updated = await deps.store.updateItem(item.id, effective);
  const snippet = options.rawSnippet ?? (await snippetFor(deps.store, item));
  for (const field of changed) {
    if (!TRACKED_FIELDS.includes(field)) continue;
    await deps.store.addCorrection({
      item_id: item.id,
      raw_snippet: snippet,
      field,
      old_value: serialize(item[field]),
      new_value: serialize(updated[field]),
    });
  }
  if (changed.some((f) => f === 'due_at' || f === 'remind_at' || f === 'status' || f === 'kind')) {
    if (updated.status === 'done') await deps.store.completeReminders(updated.id);
    else await syncReminder(deps.store, updated, deps.now(), options.reminderStatus ?? 'scheduled');
  }
  return { item: updated, changed };
}

async function snippetFor(store: Store, item: Item): Promise<string> {
  if (item.capture_id) {
    const cap = await store.getCapture(item.capture_id);
    if (cap?.raw_text) return cap.raw_text.slice(0, 200);
  }
  return item.title.slice(0, 200);
}

export type CallbackOutcome = {
  toast: string;
  /** Qué mostrar en el mensaje donde se tocó el botón. */
  render?: { type: 'receipt'; item: Item } | { type: 'keyboard'; keyboard: Keyboard } | { type: 'reminderResolved'; item: Item; label: string };
};

/** Resuelve un callback inline. `isReceiptMessage` distingue recibos de mensajes de recordatorio. */
export async function handleCallbackAction(
  deps: CorrectionDeps,
  action: CallbackAction,
  context: { messageId?: number } = {},
): Promise<CallbackOutcome> {
  const { store, config } = deps;
  const item = await store.getItem(action.itemId);
  if (!item) return { toast: 'Ese ítem ya no existe' };
  const now = deps.now();
  const isReceipt = context.messageId !== undefined && context.messageId === item.telegram_receipt_msg_id;
  const confirmIfReview = (p: ItemPatch): ItemPatch => (item.status === 'needs_review' ? { ...p, status: 'open', confidence: 1 } : p);

  switch (action.action) {
    case 'toggleScope': {
      const r = await applyItemChange(deps, item, { scope: item.scope === 'work' ? 'personal' : 'work', confidence: 1 });
      return { toast: r.item.scope === 'work' ? '💼 Trabajo' : '🏠 Personal', render: { type: 'receipt', item: r.item } };
    }
    case 'setScope': {
      const r = await applyItemChange(deps, item, confirmIfReview({ scope: action.scope }));
      return { toast: action.scope === 'work' ? '💼 Trabajo' : '🏠 Personal', render: { type: 'receipt', item: r.item } };
    }
    case 'kindMenu':
      return { toast: 'Elegí el tipo', render: { type: 'keyboard', keyboard: kindMenuKeyboard(item.id) } };
    case 'setKind': {
      const r = await applyItemChange(deps, item, { kind: action.kind });
      return { toast: 'Tipo actualizado', render: { type: 'receipt', item: r.item } };
    }
    case 'dateMenu':
      return { toast: 'Elegí la fecha', render: { type: 'keyboard', keyboard: dateMenuKeyboard(item.id) } };
    case 'setDate': {
      const date = resolveQuickDate(action.option, config.timezone, now, itemDate(item));
      const r = await applyItemChange(deps, item, confirmIfReview({ due_at: date, remind_at: date }));
      return { toast: date ? '⏰ Fecha actualizada' : 'Sin fecha', render: { type: 'receipt', item: r.item } };
    }
    case 'snooze': {
      const date = resolveQuickDate(action.option, config.timezone, now, null);
      const patch: ItemPatch = { remind_at: date };
      if (item.due_at && date && item.due_at < date) patch.due_at = date;
      const r = await applyItemChange(deps, item, patch, { reminderStatus: 'snoozed' });
      return isReceipt
        ? { toast: '⏰ Pospuesto', render: { type: 'receipt', item: r.item } }
        : { toast: '⏰ Pospuesto', render: { type: 'reminderResolved', item: r.item, label: '⏰ pospuesto' } };
    }
    case 'done': {
      const r = await applyItemChange(deps, item, { status: 'done' });
      return isReceipt
        ? { toast: '✅ ¡Hecho!', render: { type: 'receipt', item: r.item } }
        : { toast: '✅ ¡Hecho!', render: { type: 'reminderResolved', item: r.item, label: '✅ hecho' } };
    }
    case 'delete': {
      const r = await applyItemChange(deps, item, { status: 'archived' });
      return { toast: '🗑️ Eliminado', render: { type: 'receipt', item: r.item } };
    }
    case 'undo': {
      const r = await applyItemChange(deps, item, { status: 'open' });
      return { toast: '↩️ Restaurado', render: { type: 'receipt', item: r.item } };
    }
    case 'confirm': {
      const r = await applyItemChange(deps, item, { status: 'open', confidence: 1 });
      return { toast: '👍 Confirmado', render: { type: 'receipt', item: r.item } };
    }
    case 'back':
      return { toast: '↩️', render: { type: 'receipt', item } };
  }
}

/** Edita el recibo original de un ítem (si existe) con su estado actual. */
export async function refreshReceipt(deps: CorrectionDeps, item: Item, notice?: string): Promise<void> {
  if (!item.telegram_chat_id || !item.telegram_receipt_msg_id) return;
  const projects = await deps.store.listProjects(false);
  const opts = {
    timezone: deps.config.timezone,
    confidenceThreshold: deps.config.confidenceThreshold,
    project: projects.find((p) => p.id === item.project_id) ?? null,
    now: deps.now(),
    ...(notice ? { notice } : {}),
  };
  try {
    await deps.messenger.edit(item.telegram_chat_id, item.telegram_receipt_msg_id, receiptText(item, opts), receiptKeyboard(item, opts));
  } catch (err) {
    deps.logger.warn({ err, itemId: item.id }, 'No se pudo editar el recibo');
  }
}

/** Convierte la salida del LLM de edición en un ItemPatch concreto. */
export function editPatchToItemPatch(
  patch: EditPatch,
  item: Item,
  ctx: { timezone: string; projects: Parameters<typeof resolveProject>[1] },
): ItemPatch {
  const out: ItemPatch = {};
  if (patch.scope) out.scope = patch.scope;
  if (patch.kind) out.kind = patch.kind;
  if (patch.title?.trim()) out.title = patch.title.trim().slice(0, 200);
  if (patch.priority) out.priority = patch.priority;
  if (patch.status) out.status = patch.status;
  if (patch.tags) out.tags = patch.tags.map((t) => t.replace(/^#/, '').toLowerCase());
  if (patch.project_slug) {
    const p = resolveProject(patch.project_slug, ctx.projects);
    if (p) out.project_id = p.id;
  }
  const date = (v: string | null): Date | null | undefined => {
    if (v == null) return undefined;
    if (v.trim().toLowerCase() === 'none') return null;
    return parseLocalDateTime(v, ctx.timezone) ?? undefined;
  };
  const due = date(patch.due_at);
  const remind = date(patch.remind_at);
  if (due !== undefined) out.due_at = due;
  if (remind !== undefined) out.remind_at = remind;
  // Si sólo movieron la fecha de una tarea/recordatorio, el aviso acompaña al vencimiento.
  if (due !== undefined && remind === undefined && (item.kind === 'task' || item.kind === 'reminder' || out.kind === 'reminder')) {
    out.remind_at = due;
  }
  if (patch.note?.trim()) out.body_md = [item.body_md, patch.note.trim()].filter(Boolean).join('\n\n');
  // Una edición explícita del usuario resuelve la revisión pendiente.
  if (item.status === 'needs_review' && !out.status) {
    out.status = 'open';
    out.confidence = 1;
  }
  return out;
}

/** Edición conversacional: el usuario responde a un recibo con instrucciones en lenguaje natural. */
export async function applyReplyEdit(
  deps: CorrectionDeps & { ai: AiService },
  item: Item,
  instruction: string,
): Promise<{ item: Item; changed: Array<keyof ItemPatch> }> {
  const projects = await deps.store.listProjects(true);
  const { system, user } = buildEditPrompt({ now: deps.now(), timezone: deps.config.timezone, item, projects, instruction });
  const patch = await deps.ai.interpretEdit({ system, user });
  const itemPatch = editPatchToItemPatch(patch, item, { timezone: deps.config.timezone, projects });
  const result = await applyItemChange(deps, item, itemPatch, { rawSnippet: instruction.slice(0, 200) });
  if (result.changed.length > 0) await refreshReceipt(deps, result.item);
  return result;
}
