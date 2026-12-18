// Gmail avanzado de solo lectura: búsqueda histórica paginada, hilos completos bajo demanda y
// detección de pendientes de respuesta con incertidumbre explícita. Nada de esto se almacena:
// cada función consulta Google y devuelve el resultado al cliente.
import { z } from 'zod';
import { messageText } from './insights.js';

export type Get = (url: string) => Promise<Record<string, any>>;
const API = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const MAX_BODY = 8000;
const MAX_MESSAGES = 30;
const MAX_SIZE = 750000;

const day = z.iso.date();
export const searchInput = z
  .object({
    q: z.string().trim().max(200).default(''),
    from: z.string().trim().max(120).default(''),
    after: day.optional(),
    before: day.optional(),
    labelId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional(),
    attachments: z.boolean().default(false),
    unread: z.boolean().default(false),
    pending: z.boolean().default(false),
    pageToken: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/).optional(),
    limit: z.number().int().min(1).max(25).default(10),
  })
  .refine((v) => !v.after || !v.before || v.after < v.before, { message: 'Rango de fechas inválido' });
export type SearchInput = z.input<typeof searchInput>;
export const threadInput = z.object({ threadId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

export type Pending = {
  state: 'answered' | 'likely' | 'unlikely';
  reason: string;
};
export type MailThreadRow = {
  threadId: string;
  messageId: string;
  title: string;
  sender?: string;
  date?: string;
  snippet: string;
  messages: number;
  labelIds: string[];
  unread: boolean;
  important: boolean;
  /** Indicio por Content-Type multipart/mixed; null cuando no se puede saber sin abrir. */
  attachment: boolean | null;
  pending: Pending;
  url: string;
};
export const PENDING_NOTE =
  'Pendiente de respuesta es una estimación: Silo no ve respuestas enviadas desde otra cuenta, otro hilo, otro canal ni copias ocultas.';

type Header = { name: string; value: string };
type Message = { id: string; labelIds?: string[]; internalDate?: string; snippet?: string; sizeEstimate?: number; payload?: Part };
type Part = { mimeType?: string; filename?: string; headers?: Header[]; body?: { data?: string; size?: number; attachmentId?: string }; parts?: Part[] };

const header = (m: { payload?: Part }, name: string) =>
  m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;
const clean = (v: string) => v.replace(/["()\\{}]/g, ' ').replace(/\s+/g, ' ').trim();
const iso = (ms?: string) => (ms ? new Date(Number(ms)).toISOString() : undefined);
export const mailUrl = (email: string, id: string) =>
  'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(email) + '#all/' + encodeURIComponent(id);

/** Arma la consulta de Gmail con valores saneados; las fechas son días calendario de Gmail. */
export function mailQuery(f: z.output<typeof searchInput>) {
  const parts = [f.q.replace(/^(?:mails? |correos? )?(?:no le[ií]dos?|sin leer)$/i, 'is:unread')];
  const from = clean(f.from);
  if (from) parts.push('from:"' + from + '"');
  if (f.after) parts.push('after:' + f.after.replaceAll('-', '/'));
  if (f.before) parts.push('before:' + f.before.replaceAll('-', '/'));
  if (f.attachments) parts.push('has:attachment');
  if (f.unread) parts.push('is:unread');
  if (f.pending) parts.push('-in:sent -in:chats -in:drafts');
  return parts.filter(Boolean).join(' ');
}

function automated(m: Message) {
  const from = (header(m, 'From') ?? '').toLowerCase();
  const auto = (header(m, 'Auto-Submitted') ?? 'no').toLowerCase();
  return (
    !!header(m, 'List-Unsubscribe') ||
    /^(bulk|list|junk)$/i.test(header(m, 'Precedence') ?? '') ||
    auto !== 'no' ||
    /\b(no-?reply|do-?not-?reply|mailer-daemon|notifications?|noreply)\b/.test(from)
  );
}

/** Estima si un hilo espera respuesta tuya. Nunca es seguro: la razón lo explica. */
export function pendingState(messages: Message[]): Pending {
  const visible = messages.filter((m) => !m.labelIds?.includes('DRAFT'));
  const last = visible.at(-1);
  if (!last) return { state: 'unlikely', reason: 'Solo hay borradores en el hilo.' };
  if (last.labelIds?.includes('SENT'))
    return { state: 'answered', reason: 'Tu mensaje es el último del hilo.' };
  if (automated(last))
    return { state: 'unlikely', reason: 'El último mensaje parece automático o de una lista; quizá no requiera respuesta.' };
  if (messages.some((m) => m.labelIds?.includes('DRAFT') && Number(m.internalDate) > Number(last.internalDate)))
    return { state: 'likely', reason: 'Hay un borrador tuyo sin enviar posterior al último mensaje.' };
  return {
    state: 'likely',
    reason: visible.some((m) => m.labelIds?.includes('SENT'))
      ? 'Te respondieron después de tu último mensaje.'
      : 'El último mensaje es de otra persona y no hay respuesta tuya en este hilo.',
  };
}

async function limited<T, R>(list: T[], size: number, fn: (v: T) => Promise<R>) {
  const out: R[] = [];
  for (let i = 0; i < list.length; i += size) out.push(...(await Promise.all(list.slice(i, i + size).map(fn))));
  return out;
}

export async function searchMail(get: Get, email: string, raw: unknown) {
  const f = searchInput.parse(raw);
  const params = new URLSearchParams({ maxResults: String(f.limit) });
  const q = mailQuery(f);
  if (q) params.set('q', q);
  if (f.labelId) params.set('labelIds', f.labelId);
  if (f.pageToken) params.set('pageToken', f.pageToken);
  const list = await get(API + 'threads?' + params);
  const ids: string[] = (list.threads ?? []).map((t: { id: string }) => t.id).filter((id: unknown) => typeof id === 'string');
  const meta = new URLSearchParams({ format: 'metadata', fields: 'id,snippet,messages(id,labelIds,internalDate,payload/headers)' });
  for (const h of ['From', 'Subject', 'Content-Type', 'List-Unsubscribe', 'Precedence', 'Auto-Submitted'])
    meta.append('metadataHeaders', h);
  const threads = await limited(ids, 5, (id) => get(API + 'threads/' + encodeURIComponent(id) + '?' + meta));
  const warnings: string[] = [];
  let rows: MailThreadRow[] = threads.map((t) => {
    const messages: Message[] = t.messages ?? [];
    const visible = messages.filter((m) => !m.labelIds?.includes('DRAFT'));
    const last: Message = visible.at(-1) ?? messages.at(-1) ?? { id: t.id };
    const incoming = [...visible].reverse().find((m) => !m.labelIds?.includes('SENT')) ?? last;
    const labels = new Set(messages.flatMap((m) => m.labelIds ?? []));
    const mixed = messages.map((m) => /^multipart\/mixed/i.test(header(m, 'Content-Type') ?? ''));
    return {
      threadId: t.id,
      messageId: last.id,
      title: header(messages[0] ?? {}, 'Subject') || 'Sin asunto',
      sender: header(incoming, 'From'),
      date: iso(last.internalDate),
      snippet: String(t.snippet ?? '').slice(0, 300),
      messages: visible.length,
      labelIds: [...labels].filter((l) => !/^CATEGORY_|^DRAFT$/.test(l)),
      unread: labels.has('UNREAD'),
      important: labels.has('IMPORTANT'),
      attachment: f.attachments || mixed.some(Boolean) ? true : null,
      pending: pendingState(messages),
      url: mailUrl(email, t.id),
    };
  });
  if (f.pending) {
    const before = rows.length;
    rows = rows.filter((r) => r.pending.state === 'likely');
    if (before && rows.length < before) warnings.push('Se ocultaron hilos ya respondidos o automáticos; la página puede tener menos resultados.');
  }
  if (list.nextPageToken) warnings.push('Hay más resultados: pedí la página siguiente o afiná los filtros.');
  return {
    rows,
    nextPageToken: typeof list.nextPageToken === 'string' ? list.nextPageToken : undefined,
    estimate: typeof list.resultSizeEstimate === 'number' ? list.resultSizeEstimate : undefined,
    query: q,
    warnings,
    note: PENDING_NOTE,
  };
}

/** Texto del cuerpo con marca de recorte (límite de 8000 caracteres o partes no incluidas). */
export function bodyText(payload: Part) {
  let cut = false;
  const visit = (p: Part) => {
    if (p.filename) return;
    if (['text/plain', 'text/html'].includes(p.mimeType ?? '') && (p.body?.attachmentId || (p.body?.data?.length ?? 0) > 64000)) cut = true;
    p.parts?.forEach(visit);
  };
  visit(payload);
  const text = messageText(payload);
  return { text, truncated: cut || text.length >= MAX_BODY };
}

function attachments(p: Part, out: { name: string; mimeType?: string; size?: number }[] = []) {
  if (p.filename) out.push({ name: p.filename.slice(0, 200), mimeType: p.mimeType, size: p.body?.size });
  p.parts?.forEach((c) => attachments(c, out));
  return out;
}

export async function readThread(get: Get, email: string, raw: unknown) {
  const { threadId } = threadInput.parse(raw);
  const thread = await get(
    API + 'threads/' + encodeURIComponent(threadId) + '?format=full&fields=id,messages(id,labelIds,internalDate,sizeEstimate,snippet,payload)',
  );
  const all: Message[] = (thread.messages ?? []).filter((m: Message) => !m.labelIds?.includes('DRAFT'));
  const omitted = Math.max(0, all.length - MAX_MESSAGES);
  const messages = all.slice(-MAX_MESSAGES).map((m) => {
    const big = (m.sizeEstimate ?? 0) > MAX_SIZE;
    const body = big || !m.payload ? { text: String(m.snippet ?? ''), truncated: true } : bodyText(m.payload);
    return {
      id: m.id,
      from: header(m, 'From'),
      to: header(m, 'To'),
      cc: header(m, 'Cc'),
      date: iso(m.internalDate),
      subject: header(m, 'Subject'),
      sent: !!m.labelIds?.includes('SENT'),
      text: body.text || String(m.snippet ?? ''),
      truncated: body.truncated || !body.text,
      ...(big ? { reason: 'Mensaje demasiado grande: se muestra solo el extracto.' } : {}),
      attachments: m.payload ? attachments(m.payload).slice(0, 20) : [],
      url: mailUrl(email, m.id),
    };
  });
  return {
    threadId,
    title: messages[0]?.subject || 'Sin asunto',
    url: mailUrl(email, threadId),
    messages,
    omitted,
    truncated: omitted > 0 || messages.some((m) => m.truncated),
    pending: pendingState(thread.messages ?? []),
    note: PENDING_NOTE,
  };
}

const SYSTEM = new Set(['INBOX', 'SENT', 'IMPORTANT', 'STARRED', 'UNREAD']);
const SYSTEM_NAMES: Record<string, string> = {
  INBOX: 'Recibidos', SENT: 'Enviados', IMPORTANT: 'Importantes', STARRED: 'Destacados', UNREAD: 'No leídos',
};
export async function mailLabels(get: Get) {
  const data = await get(API + 'labels?fields=labels(id,name,type)');
  return (data.labels ?? [])
    .filter((l: { id: string; type: string }) => l.type === 'user' || SYSTEM.has(l.id))
    .map((l: { id: string; name: string; type: string }) => ({ id: l.id, name: SYSTEM_NAMES[l.id] ?? String(l.name).slice(0, 100), system: l.type !== 'user' }))
    .sort((a: { system: boolean; name: string }, b: { system: boolean; name: string }) => Number(b.system) - Number(a.system) || a.name.localeCompare(b.name))
    .slice(0, 200);
}
