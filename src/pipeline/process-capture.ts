import { join } from 'node:path';
import type { Logger } from 'pino';
import { buildClassificationSystemPrompt, buildClassificationUserPrompt, truncate, type PromptAttachment } from '../ai/prompts.js';
import type { ClassifiedItem } from '../ai/schemas.js';
import type { AiFile, AiService } from '../ai/service.js';
import { receiptKeyboard, receiptText } from '../bot/format.js';
import type { Attachment, CaptureOverrides, Item, NewItem, NewItemChunk, Project, RawCapture, Store } from '../domain.js';
import type { LinkSnapshot } from '../extract/links.js';
import type { Messenger } from '../messenger.js';
import { buildItemChunks } from '../search/chunker.js';
import { parseLocalDateTime } from '../time.js';
import { syncReminder } from './reminders.js';

export interface PipelineConfig {
  timezone: string;
  confidenceThreshold: number;
  dataDir: string;
  linkFetchEnabled: boolean;
  /** Límite de bytes enviados inline al LLM multimodal (Gemini acepta ~20 MB por request). */
  maxInlineBytes?: number;
}

export interface PipelineDeps {
  store: Store;
  ai: AiService;
  messenger: Messenger;
  logger: Logger;
  config: PipelineConfig;
  readFile: (path: string) => Promise<Uint8Array>;
  fetchLink: (url: string) => Promise<LinkSnapshot>;
  extractPdf: (data: Uint8Array) => Promise<string>;
  now: () => Date;
}

const CORRECTIONS_FEW_SHOT = 12;
const DEFAULT_MAX_INLINE = 18 * 1024 * 1024;

export interface ProcessResult {
  items: Item[];
  skipped?: 'already_processed';
}

/** Job `process-capture`: extracción → clasificación → ítems → recibos → embeddings. */
export async function processCapture(deps: PipelineDeps, captureId: string): Promise<ProcessResult> {
  const { store, logger } = deps;
  const capture = await store.getCapture(captureId);
  if (!capture) throw new Error(`Captura ${captureId} inexistente`);

  // Idempotencia: si un intento anterior ya creó ítems, no los duplicamos.
  const existing = await store.listItemsByCapture(captureId);
  if (existing.length > 0) {
    await store.setCaptureStatus(captureId, 'processed');
    return { items: existing, skipped: 'already_processed' };
  }

  await store.setCaptureStatus(captureId, 'processing');
  const overrides: CaptureOverrides = capture.forwarded_meta?.overrides ?? {};
  const attachments = await store.listAttachments(captureId);

  await extractLocalContent(deps, attachments, Boolean(overrides.isPrivate));

  let drafts: NewItem[];
  let notice: string | undefined;

  if (overrides.isPrivate) {
    drafts = [privateDraft(capture, overrides, attachments)];
    notice = '🔒 <i>Privado: guardado sin enviar a IA externa.</i>';
  } else {
    const unreadable = attachments.filter((a) => (a.kind === 'audio' || a.kind === 'image') && !deps.ai.multimodal && !a.extracted_text);
    const hasText = Boolean(capture.raw_text?.trim()) || attachments.some((a) => a.extracted_text);
    if (unreadable.length > 0 && !hasText) {
      drafts = [unreadableDraft(capture, overrides, unreadable)];
      notice = '🎙️ <i>El modelo actual no procesa audio/imágenes: guardé el archivo crudo para revisar.</i>';
    } else {
      drafts = await classifyCapture(deps, capture, overrides, attachments);
      if (unreadable.length > 0) {
        drafts = drafts.map((d) => ({ ...d, status: 'needs_review' as const }));
        notice = '🎙️ <i>Hay audio/imágenes que el modelo actual no pudo leer.</i>';
      }
    }
  }

  const chatId = capture.forwarded_meta?.chat_id;
  const statusMsgId = capture.forwarded_meta?.status_message_id;
  const now = deps.now();
  const items: Item[] = [];
  for (const draft of drafts) {
    const item = await store.insertItem({ ...draft, capture_id: capture.id, telegram_chat_id: chatId ?? null });
    items.push(item);
    await syncReminder(store, item, now);
  }
  if (items[0]) await store.linkAttachmentsToItem(capture.id, items[0].id);

  // Recibos: el primero reemplaza al "⏳ Procesando...", el resto van como mensajes nuevos.
  if (chatId) {
    const projects = await store.listProjects(false);
    for (const [i, item] of items.entries()) {
      const opts = {
        timezone: deps.config.timezone,
        confidenceThreshold: deps.config.confidenceThreshold,
        project: projects.find((p) => p.id === item.project_id) ?? null,
        now,
        ...(i === 0 && notice ? { notice } : {}),
      };
      const text = receiptText(item, opts);
      const kb = receiptKeyboard(item, opts);
      let msgId: number;
      if (i === 0 && statusMsgId) {
        await deps.messenger.edit(chatId, statusMsgId, text, kb);
        msgId = statusMsgId;
      } else {
        msgId = await deps.messenger.send(chatId, text, kb);
      }
      await store.setItemReceipt(item.id, chatId, msgId);
      item.telegram_chat_id = chatId;
      item.telegram_receipt_msg_id = msgId;
    }
  }

  await store.setCaptureStatus(capture.id, 'processed');

  // Embeddings: no bloqueantes. Los privados sólo se vectorizan con un proveedor local.
  if (!overrides.isPrivate || deps.ai.isLocal) {
    for (const item of items) {
      try {
        const vec = await deps.ai.embed(embeddingText(item), 'document');
        if (vec) await store.setItemEmbedding(item.id, vec);
      } catch (err) {
        logger.warn({ err, itemId: item.id }, 'No se pudo guardar el embedding (el ítem quedó guardado igual)');
      }
    }
  }

  // Chunks para RAG profundo (PDFs, links, notas largas): tampoco bloquean el guardado.
  for (const [i, item] of items.entries()) {
    try {
      await indexItemChunks(deps, item, i === 0 ? attachments : [], Boolean(overrides.isPrivate));
    } catch (err) {
      logger.warn({ err, itemId: item.id }, 'No se pudieron indexar los chunks (el ítem quedó guardado igual)');
    }
  }

  logger.info({ captureId, items: items.length }, 'Captura procesada');
  return { items };
}

/**
 * Parte el contenido largo del ítem (nota + texto extraído de adjuntos) en chunks y los persiste.
 * Los embeddings sólo se calculan si el ítem no es #privado o el proveedor es local: un #privado
 * con IA externa igual guarda los chunks (sin vector) para la búsqueda full-text local.
 * Devuelve la cantidad de chunks guardados.
 */
export async function indexItemChunks(
  deps: Pick<PipelineDeps, 'store' | 'ai' | 'logger'>,
  item: Item,
  attachments: Attachment[],
  isPrivate: boolean,
): Promise<number> {
  const drafts = buildItemChunks(item, attachments);
  if (drafts.length === 0) {
    await deps.store.replaceItemChunks(item.id, []);
    return 0;
  }
  let vectors: Array<number[] | null> = drafts.map(() => null);
  if (!isPrivate || deps.ai.isLocal) {
    const texts = drafts.map((c) => `${item.title}${c.source_label ? ` (${c.source_label})` : ''}\n${c.content}`);
    try {
      if (deps.ai.embedMany) {
        vectors = await deps.ai.embedMany(texts, 'document');
      } else {
        vectors = [];
        for (const t of texts) vectors.push(await deps.ai.embed(t, 'document').catch(() => null));
      }
    } catch (err) {
      deps.logger.warn({ err, itemId: item.id }, 'No se pudieron vectorizar los chunks (se guardan sin embedding)');
      vectors = drafts.map(() => null);
    }
  }
  const rows: NewItemChunk[] = drafts.map((c, idx) => ({
    attachment_id: c.attachment_id,
    chunk_index: idx,
    source_label: c.source_label,
    content: c.content,
    embedding: vectors[idx] ?? null,
  }));
  await deps.store.replaceItemChunks(item.id, rows);
  return rows.length;
}

/** Descarga/lee contenido localmente: snapshots de links y texto de PDFs. */
async function extractLocalContent(deps: PipelineDeps, attachments: Attachment[], isPrivate: boolean): Promise<void> {
  for (const a of attachments) {
    if (a.extracted_text) continue;
    try {
      if (a.kind === 'link' && a.source_url && deps.config.linkFetchEnabled && !isPrivate) {
        const snap = await deps.fetchLink(a.source_url);
        const text = [snap.title, snap.excerpt, snap.text].filter(Boolean).join('\n\n');
        a.extracted_text = text || null;
        a.metadata = { ...a.metadata, title: snap.title, site_name: snap.siteName, final_url: snap.finalUrl, truncated: snap.truncated };
        await deps.store.updateAttachment(a.id, { extracted_text: a.extracted_text, metadata: a.metadata });
      } else if (a.kind === 'pdf' && a.storage_path) {
        const data = await deps.readFile(join(deps.config.dataDir, a.storage_path));
        const text = await deps.extractPdf(data);
        if (text) {
          a.extracted_text = text;
          await deps.store.updateAttachment(a.id, { extracted_text: text });
        }
      }
    } catch (err) {
      deps.logger.warn({ err, attachmentId: a.id, kind: a.kind }, 'No se pudo extraer contenido del adjunto');
    }
  }
}

async function classifyCapture(
  deps: PipelineDeps,
  capture: RawCapture,
  overrides: CaptureOverrides,
  attachments: Attachment[],
): Promise<NewItem[]> {
  const { store, ai, config } = deps;
  const [projects, corrections] = await Promise.all([store.listProjects(true), store.recentCorrections(CORRECTIONS_FEW_SHOT)]);

  const files: AiFile[] = [];
  const fileAttachmentIndex: number[] = [];
  const promptAttachments: PromptAttachment[] = [];
  let inlineBytes = 0;
  const maxInline = config.maxInlineBytes ?? DEFAULT_MAX_INLINE;

  for (const [index, a] of attachments.entries()) {
    let sentAsFile = false;
    const wantsFile =
      ai.multimodal &&
      a.storage_path &&
      a.mime_type &&
      (a.kind === 'audio' || a.kind === 'image' || (a.kind === 'pdf' && !a.extracted_text));
    if (wantsFile) {
      try {
        const data = await deps.readFile(join(config.dataDir, a.storage_path!));
        if (inlineBytes + data.byteLength <= maxInline) {
          files.push({ data, mediaType: normalizeMime(a.mime_type!), ...(a.original_filename ? { filename: a.original_filename } : {}) });
          fileAttachmentIndex.push(index);
          inlineBytes += data.byteLength;
          sentAsFile = true;
        }
      } catch (err) {
        deps.logger.warn({ err, attachmentId: a.id }, 'No se pudo leer el archivo para enviarlo al modelo');
      }
    }
    promptAttachments.push({
      index,
      kind: a.kind,
      mimeType: a.mime_type,
      filename: a.original_filename,
      sourceUrl: a.source_url,
      extractedText: a.extracted_text,
      sentAsFile,
    });
  }

  const forwardedFrom = (capture.forwarded_meta?.forwards ?? [])
    .map((f) => (typeof f.from === 'string' ? f.from : null))
    .filter((x): x is string => Boolean(x));

  // Anclamos los tiempos relativos ("en 5 minutos") al momento de la captura, no al del reintento.
  const referenceNow =
    capture.created_at instanceof Date && !Number.isNaN(capture.created_at.getTime()) ? capture.created_at : deps.now();
  const system = buildClassificationSystemPrompt({ now: referenceNow, timezone: config.timezone, projects, overrides, corrections });
  const user = buildClassificationUserPrompt({ text: capture.raw_text ?? '', attachments: promptAttachments, forwardedFrom });
  const result = await ai.classify({ system, user, files, taskId: capture.id }); // mismo id si la cola reintenta

  // Guardamos transcripciones / descripciones devueltas por el modelo multimodal.
  for (const ex of result.attachment_extractions ?? []) {
    const a = attachments[ex.attachment_index];
    if (a && ex.text?.trim() && !a.extracted_text) {
      a.extracted_text = ex.text.trim();
      await store.updateAttachment(a.id, { extracted_text: a.extracted_text, metadata: { extracted_by: ai.provider } });
    }
  }

  return result.items.map((ci) => classifiedToDraft(ci, overrides, projects, config));
}

/** Actualiza el mensaje "⏳ Procesando..." cuando un intento falla y pg-boss va a reintentar. */
export async function notifyCaptureRetry(
  deps: Pick<PipelineDeps, 'store' | 'messenger' | 'logger'>,
  captureId: string,
  nextAttempt: number,
  totalAttempts: number,
): Promise<void> {
  const capture = await deps.store.getCapture(captureId).catch(() => null);
  const chatId = capture?.forwarded_meta?.chat_id;
  const statusMsgId = capture?.forwarded_meta?.status_message_id;
  if (!chatId || !statusMsgId) return;
  await deps.messenger
    .edit(chatId, statusMsgId, `⏳ La IA está demorada, reintentando (${nextAttempt}/${totalAttempts})...`)
    .catch((err) => deps.logger.warn({ err, captureId }, 'No se pudo actualizar el estado de reintento'));
}

/** Convierte la salida del LLM en un ítem a insertar, aplicando overrides y umbrales. */
export function classifiedToDraft(
  ci: ClassifiedItem,
  overrides: CaptureOverrides,
  projects: Project[],
  config: Pick<PipelineConfig, 'timezone' | 'confidenceThreshold'>,
): NewItem {
  const scope = overrides.scope ?? ci.scope;
  const kind = overrides.kind ?? ci.kind;
  let confidence = clamp01(ci.confidence);
  if (overrides.scope && overrides.kind) confidence = 1;
  const project = resolveProject(ci.project_slug, projects);
  const due_at = parseLocalDateTime(ci.due_at, config.timezone);
  let remind_at = parseLocalDateTime(ci.remind_at, config.timezone);
  if (!remind_at && kind === 'reminder' && due_at) remind_at = due_at;

  const status = confidence >= config.confidenceThreshold && !ci.missing_date_hint ? 'open' : 'needs_review';
  return {
    scope,
    kind,
    status,
    title: (ci.title || 'Sin título').trim().slice(0, 200),
    summary: ci.summary?.trim() || null,
    body_md: ci.body_md?.trim() || null,
    project_id: project?.id ?? null,
    tags: dedupe(ci.tags.map((t) => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean)).slice(0, 8),
    people: dedupe(ci.people.map((p) => p.trim()).filter(Boolean)).slice(0, 10),
    priority: ci.priority,
    due_at,
    remind_at,
    confidence,
  };
}

export function resolveProject(slugOrName: string | null | undefined, projects: Project[]): Project | null {
  if (!slugOrName) return null;
  const needle = slugOrName.trim().toLowerCase();
  return (
    projects.find((p) => p.slug.toLowerCase() === needle) ??
    projects.find((p) => p.name.toLowerCase() === needle) ??
    projects.find((p) => p.aliases.some((a) => a.toLowerCase() === needle)) ??
    null
  );
}

function privateDraft(capture: RawCapture, overrides: CaptureOverrides, attachments: Attachment[]): NewItem {
  const text = capture.raw_text?.trim() ?? '';
  const pdfText = attachments.map((a) => a.extracted_text).filter(Boolean).join('\n\n');
  return {
    scope: overrides.scope ?? 'personal',
    kind: overrides.kind ?? 'note',
    status: 'needs_review',
    title: titleFrom(text) || (attachments[0] ? `🔒 ${attachments[0].original_filename ?? attachments[0].kind}` : '🔒 Nota privada'),
    summary: null,
    body_md: [text, pdfText].filter(Boolean).join('\n\n') || null,
    confidence: overrides.scope && overrides.kind ? 1 : 0,
  };
}

function unreadableDraft(capture: RawCapture, overrides: CaptureOverrides, unreadable: Attachment[]): NewItem {
  const audio = unreadable.some((a) => a.kind === 'audio');
  return {
    scope: overrides.scope ?? 'personal',
    kind: overrides.kind ?? 'note',
    status: 'needs_review',
    title: audio ? '🎙️ Nota de voz sin transcribir' : '🖼️ Imagen sin analizar',
    summary: null,
    body_md: [capture.raw_text, ...unreadable.map((a) => `Archivo: ${a.storage_path ?? a.original_filename ?? a.kind}`)]
      .filter(Boolean)
      .join('\n'),
    confidence: 0,
  };
}

/** Ítem de rescate cuando el pipeline falla definitivamente: nunca se pierde el dato. */
export async function createFallbackItem(deps: Pick<PipelineDeps, 'store' | 'messenger' | 'logger' | 'config' | 'now'>, captureId: string, error: string): Promise<Item | null> {
  const { store } = deps;
  const capture = await store.getCapture(captureId);
  if (!capture) return null;
  const existing = await store.listItemsByCapture(captureId);
  if (existing.length > 0) {
    await store.setCaptureStatus(captureId, 'processed');
    return existing[0]!;
  }
  const overrides = capture.forwarded_meta?.overrides ?? {};
  const text = capture.raw_text?.trim() ?? '';
  const attachments = await store.listAttachments(captureId);
  const item = await store.insertItem({
    capture_id: capture.id,
    scope: overrides.scope ?? 'personal',
    kind: overrides.kind ?? 'note',
    status: 'needs_review',
    title: `⚠️ ${titleFrom(text) || 'Captura sin procesar'}`,
    body_md: text || attachments.map((a) => a.source_url ?? a.storage_path).filter(Boolean).join('\n') || null,
    confidence: 0,
    telegram_chat_id: capture.forwarded_meta?.chat_id ?? null,
  });
  await store.linkAttachmentsToItem(capture.id, item.id);
  await store.setCaptureStatus(capture.id, 'failed', truncate(error, 1000));

  const chatId = capture.forwarded_meta?.chat_id;
  if (chatId) {
    const opts = {
      timezone: deps.config.timezone,
      confidenceThreshold: deps.config.confidenceThreshold,
      now: deps.now(),
      notice: '⚠️ <i>No pude procesarlo con IA; quedó guardado tal cual para revisar.</i>',
    };
    const text = receiptText(item, opts);
    const kb = receiptKeyboard(item, opts);
    const statusMsgId = capture.forwarded_meta?.status_message_id;
    try {
      let msgId = statusMsgId;
      if (msgId) await deps.messenger.edit(chatId, msgId, text, kb);
      else msgId = await deps.messenger.send(chatId, text, kb);
      await store.setItemReceipt(item.id, chatId, msgId);
    } catch (err) {
      deps.logger.error({ err }, 'No se pudo avisar el fallback por Telegram');
    }
  }
  return item;
}

export function titleFrom(text: string, max = 80): string {
  const firstLine = text.split('\n').find((l) => l.trim())?.trim() ?? '';
  return firstLine.length > max ? `${firstLine.slice(0, max - 1)}…` : firstLine;
}

export function embeddingText(item: Pick<Item, 'title' | 'summary' | 'body_md' | 'tags' | 'people'>): string {
  return [item.title, item.summary, item.body_md, item.tags.join(' '), item.people.join(' ')].filter(Boolean).join('\n');
}

function normalizeMime(mime: string): string {
  // Telegram manda notas de voz como audio/ogg (opus); Gemini lo acepta así.
  return mime === 'audio/opus' ? 'audio/ogg' : mime;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function dedupe<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}
