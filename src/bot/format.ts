import type { FeedbackReason } from '../ai/feedback.js';
import type { Item, Kind, Project, Scope } from '../domain.js';
import type { EncargoArea } from '../encargos/types.js';
import { formatShort, gcalDate, isQuickDateOption, QUICK_DATE_LABELS, type QuickDateOption } from '../time.js';

export type Button = { text: string; callback_data: string } | { text: string; url: string };
export type Keyboard = Button[][];

export const KIND_LABELS: Record<Kind, string> = {
  task: '📌 Tarea',
  reminder: '⏰ Recordatorio',
  idea: '💡 Idea',
  note: '📝 Nota',
  doc: '📄 Doc',
};

export const SCOPE_LABELS: Record<Scope, string> = { work: '💼 Trabajo', personal: '🏠 Personal' };

const KIND_CODES: Record<string, Kind> = { t: 'task', r: 'reminder', i: 'idea', n: 'note', d: 'doc' };
const KIND_TO_CODE: Record<Kind, string> = { task: 't', reminder: 'r', idea: 'i', note: 'n', doc: 'd' };
const REASON_CODES: Record<string, FeedbackReason> = { i: 'incorrect', c: 'incomplete', s: 'sources', l: 'slow', t: 'style' };
const REASON_TO_CODE: Record<FeedbackReason, string> = { incorrect: 'i', incomplete: 'c', sources: 's', slow: 'l', style: 't' };
export const FEEDBACK_REASON_LABELS: Record<FeedbackReason, string> = {
  incorrect: 'Incorrecta',
  incomplete: 'Incompleta',
  sources: 'Fuentes',
  slow: 'Lenta',
  style: 'Formato',
};

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// Callback data (máx. 64 bytes en Telegram)
// ---------------------------------------------------------------------------

export type CallbackAction =
  | { action: 'toggleScope'; itemId: string }
  | { action: 'setScope'; scope: Scope; itemId: string }
  | { action: 'kindMenu'; itemId: string }
  | { action: 'setKind'; kind: Kind; itemId: string }
  | { action: 'dateMenu'; itemId: string }
  | { action: 'setDate'; option: QuickDateOption; itemId: string }
  | { action: 'snooze'; option: QuickDateOption; itemId: string }
  | { action: 'done'; itemId: string }
  | { action: 'delete'; itemId: string }
  | { action: 'undo'; itemId: string }
  | { action: 'confirm'; itemId: string }
  | { action: 'back'; itemId: string };

export type FeedbackCallbackAction = {
  action: 'feedback';
  rating: 'up' | 'down';
  reason?: FeedbackReason;
  taskId: string;
};

/** Botones de un pedido de encargo que espera el ámbito. */
export type DraftCallbackAction = { action: 'resolve'; area: EncargoArea; draftId: string } | { action: 'discard'; draftId: string };

export const cb = {
  toggleScope: (id: string) => `s:${id}`,
  setScope: (scope: Scope, id: string) => `sc:${scope === 'work' ? 'w' : 'p'}:${id}`,
  kindMenu: (id: string) => `k:${id}`,
  setKind: (kind: Kind, id: string) => `kk:${KIND_TO_CODE[kind]}:${id}`,
  dateMenu: (id: string) => `d:${id}`,
  setDate: (opt: QuickDateOption, id: string) => `dd:${opt}:${id}`,
  snooze: (opt: QuickDateOption, id: string) => `sz:${opt}:${id}`,
  done: (id: string) => `ok:${id}`,
  delete: (id: string) => `x:${id}`,
  undo: (id: string) => `u:${id}`,
  confirm: (id: string) => `rv:${id}`,
  back: (id: string) => `b:${id}`,
  feedbackUp: (id: string) => `f:u:${id}`,
  feedbackDown: (id: string) => `f:d:${id}`,
  feedbackReason: (reason: FeedbackReason, id: string) => `f:r:${REASON_TO_CODE[reason]}:${id}`,
  draftArea: (area: EncargoArea, id: string) => `e:${area === 'work' ? 'w' : 'p'}:${id}`,
  draftDiscard: (id: string) => `e:x:${id}`,
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseCallback(data: string | undefined | null): CallbackAction | null {
  if (!data) return null;
  const parts = data.split(':');
  const itemId = parts[parts.length - 1] ?? '';
  if (!UUID_RE.test(itemId)) return null;
  const [tag, arg] = parts;
  switch (tag) {
    case 's':
      return { action: 'toggleScope', itemId };
    case 'sc':
      return arg === 'w' || arg === 'p' ? { action: 'setScope', scope: arg === 'w' ? 'work' : 'personal', itemId } : null;
    case 'k':
      return { action: 'kindMenu', itemId };
    case 'kk': {
      const kind = arg ? KIND_CODES[arg] : undefined;
      return kind ? { action: 'setKind', kind, itemId } : null;
    }
    case 'd':
      return { action: 'dateMenu', itemId };
    case 'dd':
      return arg && isQuickDateOption(arg) ? { action: 'setDate', option: arg, itemId } : null;
    case 'sz':
      return arg && isQuickDateOption(arg) ? { action: 'snooze', option: arg, itemId } : null;
    case 'ok':
      return { action: 'done', itemId };
    case 'x':
      return { action: 'delete', itemId };
    case 'u':
      return { action: 'undo', itemId };
    case 'rv':
      return { action: 'confirm', itemId };
    case 'b':
      return { action: 'back', itemId };
    default:
      return null;
  }
}

export function parseFeedbackCallback(data: string | undefined | null): FeedbackCallbackAction | null {
  if (!data || !data.startsWith('f:')) return null;
  const parts = data.split(':');
  const taskId = parts[parts.length - 1] ?? '';
  if (!UUID_RE.test(taskId)) return null;
  const kind = parts[1];
  if (kind === 'u' && parts.length === 3) return { action: 'feedback', rating: 'up', taskId };
  if (kind === 'd' && parts.length === 3) return { action: 'feedback', rating: 'down', taskId };
  if (kind === 'r' && parts.length === 4) {
    const reason = parts[2] ? REASON_CODES[parts[2]] : undefined;
    return reason ? { action: 'feedback', rating: 'down', reason, taskId } : null;
  }
  return null;
}

export function parseDraftCallback(data: string | undefined | null): DraftCallbackAction | null {
  const [tag, arg, draftId = '', ...rest] = (data ?? '').split(':');
  if (tag !== 'e' || rest.length || !UUID_RE.test(draftId)) return null;
  if (arg === 'p' || arg === 'w') return { action: 'resolve', area: arg === 'w' ? 'work' : 'personal', draftId };
  return arg === 'x' ? { action: 'discard', draftId } : null;
}

export function draftKeyboard(draftId: string): Keyboard {
  return [
    [
      { text: SCOPE_LABELS.personal, callback_data: cb.draftArea('personal', draftId) },
      { text: SCOPE_LABELS.work, callback_data: cb.draftArea('work', draftId) },
    ],
    [{ text: '✖️ Cancelar', callback_data: cb.draftDiscard(draftId) }],
  ];
}

export function feedbackKeyboard(
  taskId: string,
  state?: { rating?: 'up' | 'down'; reason?: FeedbackReason | null; chooseReason?: boolean },
): Keyboard {
  if (state?.chooseReason) {
    return [
      [
        { text: FEEDBACK_REASON_LABELS.incorrect, callback_data: cb.feedbackReason('incorrect', taskId) },
        { text: FEEDBACK_REASON_LABELS.incomplete, callback_data: cb.feedbackReason('incomplete', taskId) },
        { text: FEEDBACK_REASON_LABELS.sources, callback_data: cb.feedbackReason('sources', taskId) },
      ],
      [
        { text: FEEDBACK_REASON_LABELS.slow, callback_data: cb.feedbackReason('slow', taskId) },
        { text: FEEDBACK_REASON_LABELS.style, callback_data: cb.feedbackReason('style', taskId) },
        { text: '👍', callback_data: cb.feedbackUp(taskId) },
      ],
    ];
  }
  if (state?.rating === 'up') {
    return [[{ text: '👍 ✓', callback_data: cb.feedbackUp(taskId) }, { text: '👎', callback_data: cb.feedbackDown(taskId) }]];
  }
  if (state?.rating === 'down' && state.reason) {
    return [
      [
        { text: `👎 · ${FEEDBACK_REASON_LABELS[state.reason]}`, callback_data: cb.feedbackDown(taskId) },
        { text: '👍', callback_data: cb.feedbackUp(taskId) },
      ],
    ];
  }
  return [[{ text: '👍', callback_data: cb.feedbackUp(taskId) }, { text: '👎', callback_data: cb.feedbackDown(taskId) }]];
}

// ---------------------------------------------------------------------------
// Recibos
// ---------------------------------------------------------------------------

export interface ReceiptOptions {
  timezone: string;
  confidenceThreshold: number;
  project?: Pick<Project, 'name'> | null;
  now?: Date;
  /** Texto extra (ej. aviso de privado o audio sin transcribir). */
  notice?: string;
}

export function itemDate(item: Pick<Item, 'due_at' | 'remind_at'>): Date | null {
  return item.due_at ?? item.remind_at ?? null;
}

export function needsDate(item: Pick<Item, 'kind' | 'due_at' | 'remind_at'>): boolean {
  return (item.kind === 'task' || item.kind === 'reminder') && !item.due_at && !item.remind_at;
}

export function isLowConfidence(item: Pick<Item, 'confidence'>, threshold: number): boolean {
  return (item.confidence ?? 0) < threshold;
}

export function buildGcalUrl(item: Pick<Item, 'title' | 'summary' | 'due_at' | 'remind_at'>, timezone: string): string | null {
  const start = itemDate(item);
  if (!start) return null;
  const end = new Date(start.getTime() + 30 * 60_000);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: item.title,
    dates: `${gcalDate(start)}/${gcalDate(end)}`,
    details: (item.summary ?? '').slice(0, 500),
    ctz: timezone,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function receiptText(item: Item, opts: ReceiptOptions): string {
  const now = opts.now ?? new Date();
  const title = escapeHtml(item.title);
  let head: string;
  switch (item.status) {
    case 'done':
      head = `✔️ <s>${title}</s>`;
      break;
    case 'archived':
      head = `🗑️ <s>${title}</s> · eliminado`;
      break;
    case 'needs_review':
      head = `🟡 <b>${title}</b>\n<i>Guardado para revisar — confirmá con un toque:</i>`;
      break;
    default:
      head = `✅ <b>${title}</b>`;
  }
  const meta: string[] = [SCOPE_LABELS[item.scope], KIND_LABELS[item.kind]];
  if (opts.project) meta.push(`🗂 ${escapeHtml(opts.project.name)}`);
  const date = itemDate(item);
  if (date) meta.push(`🗓 ${formatShort(date, opts.timezone, now)}`);
  if (item.priority === 'high') meta.push('🔥 alta');

  const lines = [head, meta.join(' · ')];
  const extras: string[] = [];
  if (item.tags.length) extras.push(item.tags.map((t) => `#${escapeHtml(t.replace(/\s+/g, '_'))}`).join(' '));
  if (item.people.length) extras.push(`👤 ${escapeHtml(item.people.join(', '))}`);
  if (extras.length) lines.push(extras.join(' · '));
  if (item.summary && item.summary.trim() !== item.title.trim() && item.summary.length <= 280 && item.status !== 'archived') {
    lines.push(`<i>${escapeHtml(item.summary)}</i>`);
  }
  if (opts.notice) lines.push(opts.notice);
  return lines.join('\n');
}

export function receiptKeyboard(item: Item, opts: ReceiptOptions): Keyboard {
  const id = item.id;
  if (item.status === 'archived') return [[{ text: '↩️ Deshacer', callback_data: cb.undo(id) }]];
  if (item.status === 'done') return [[{ text: '↩️ Reabrir', callback_data: cb.undo(id) }]];

  if (item.status === 'needs_review') {
    const rows: Keyboard = [];
    const low = isLowConfidence(item, opts.confidenceThreshold);
    const nd = needsDate(item);
    if (low || !nd) {
      rows.push([
        { text: SCOPE_LABELS.work, callback_data: cb.setScope('work', id) },
        { text: SCOPE_LABELS.personal, callback_data: cb.setScope('personal', id) },
      ]);
    }
    if (nd) {
      rows.push(
        (['today18', 'tom9', 'mon9', 'none'] as const).map((o) => ({ text: QUICK_DATE_LABELS[o], callback_data: cb.setDate(o, id) })),
      );
    }
    rows.push([
      { text: '📌 Tipo', callback_data: cb.kindMenu(id) },
      { text: '👍 Así está bien', callback_data: cb.confirm(id) },
      { text: '🗑️', callback_data: cb.delete(id) },
    ]);
    return rows;
  }

  const row2: Button[] = [];
  const gcal = buildGcalUrl(item, opts.timezone);
  if (gcal) row2.push({ text: '📅 GCal', url: gcal });
  row2.push({ text: '✅ Hecho', callback_data: cb.done(id) }, { text: '🗑️', callback_data: cb.delete(id) });
  return [
    [
      { text: item.scope === 'work' ? '💼⇄🏠' : '🏠⇄💼', callback_data: cb.toggleScope(id) },
      { text: '📌 Tipo', callback_data: cb.kindMenu(id) },
      { text: '⏰ Fecha', callback_data: cb.dateMenu(id) },
    ],
    row2,
  ];
}

export function kindMenuKeyboard(itemId: string): Keyboard {
  const kinds: Kind[] = ['task', 'reminder', 'idea', 'note', 'doc'];
  return [
    kinds.slice(0, 3).map((k) => ({ text: KIND_LABELS[k], callback_data: cb.setKind(k, itemId) })),
    [
      ...kinds.slice(3).map((k) => ({ text: KIND_LABELS[k], callback_data: cb.setKind(k, itemId) })),
      { text: '↩️', callback_data: cb.back(itemId) },
    ],
  ];
}

export function dateMenuKeyboard(itemId: string): Keyboard {
  const mk = (o: QuickDateOption) => ({ text: QUICK_DATE_LABELS[o], callback_data: cb.setDate(o, itemId) });
  return [
    [mk('p2h'), mk('today18'), mk('tom9')],
    [mk('mon9'), mk('p1w'), mk('none')],
    [{ text: '↩️ Volver', callback_data: cb.back(itemId) }],
  ];
}

/** Botones de un recordatorio disparado. `label` permite numerar cuando van agrupados. */
export function reminderButtons(itemId: string, label = ''): Button[] {
  const p = label ? `${label} ` : '';
  return [
    { text: `${p}✅ Hecho`, callback_data: cb.done(itemId) },
    { text: '⏰ +2h', callback_data: cb.snooze('p2h', itemId) },
    { text: '📅 Mañana 9h', callback_data: cb.snooze('tom9', itemId) },
    { text: '📆 +1 sem', callback_data: cb.snooze('p1w', itemId) },
  ];
}

/** Línea compacta para listados (/hoy, /pendientes, /buscar, briefing). */
export function itemLine(item: Item, timezone: string, now: Date = new Date(), index?: number): string {
  const n = index !== undefined ? `${index}. ` : '• ';
  const date = itemDate(item);
  const overdue = date && date.getTime() < now.getTime() && item.status !== 'done' ? '⚠️ ' : '';
  const when = date ? ` <i>(${formatShort(date, timezone, now)})</i>` : '';
  const review = item.status === 'needs_review' ? ' 🟡' : '';
  const emoji = KIND_LABELS[item.kind].split(' ')[0];
  return `${n}${overdue}${emoji} ${escapeHtml(item.title)}${when}${review}`;
}

export function toReplyMarkup(kb: Keyboard | undefined): { inline_keyboard: Keyboard } | undefined {
  return kb && kb.length ? { inline_keyboard: kb } : undefined;
}
