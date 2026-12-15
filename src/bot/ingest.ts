import type { Api } from 'grammy';
import type { Message, MessageEntity } from 'grammy/types';
import type { Logger } from 'pino';
import type { CaptureOverrides, NewAttachment, Store } from '../domain.js';
import { attachmentKindFor, buildUploadRelativePath, guessMime, saveUpload } from '../extract/files.js';
import { BurstBuffer } from '../ingest/burst.js';
import { extractUrls, mergeOverrides, parseShortcuts } from '../ingest/shortcuts.js';
import type { Messenger } from '../messenger.js';

export interface PendingMessage {
  messageId: number;
  text: string;
  overrides: CaptureOverrides;
  forward: Record<string, unknown> | null;
  urls: string[];
  files: Promise<NewAttachment[]>;
}

interface BatchMeta {
  chatId: number;
  statusMessage: Promise<number | null>;
}

export interface IngestDeps {
  api: Api;
  botToken: string;
  store: Store;
  messenger: Messenger;
  logger: Logger;
  dataDir: string;
  maxFileBytes: number;
  burstWindowMs: number;
  enqueue: (captureId: string) => Promise<unknown>;
}

export class FileTooLargeError extends Error {}

/** Describe el origen de un mensaje reenviado (forward_origin). */
export function describeForward(msg: Pick<Message, 'forward_origin'>): Record<string, unknown> | null {
  const o = msg.forward_origin;
  if (!o) return null;
  const date = new Date(o.date * 1000).toISOString();
  switch (o.type) {
    case 'user':
      return { type: o.type, date, from: [o.sender_user.first_name, o.sender_user.last_name].filter(Boolean).join(' ') + (o.sender_user.username ? ` (@${o.sender_user.username})` : '') };
    case 'hidden_user':
      return { type: o.type, date, from: o.sender_user_name };
    case 'chat':
      return { type: o.type, date, from: 'title' in o.sender_chat ? o.sender_chat.title : 'chat' };
    case 'channel':
      return { type: o.type, date, from: 'title' in o.chat ? o.chat.title : 'canal', message_id: o.message_id };
    default:
      return { type: 'unknown', date };
  }
}

/** URLs desde entidades (incluye text_link, cuyo URL no aparece en el texto) y desde el texto plano. */
export function urlsFromMessage(text: string, entities: MessageEntity[] | undefined): string[] {
  const urls = new Set(extractUrls(text));
  for (const e of entities ?? []) {
    if (e.type === 'text_link') urls.add(e.url);
    if (e.type === 'url') {
      const raw = text.slice(e.offset, e.offset + e.length);
      urls.add(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    }
  }
  return [...urls];
}

interface FileRef {
  fileId: string;
  fileSize?: number;
  mime: string | null;
  filename: string;
}

export function fileRefFromMessage(msg: Message): FileRef | null {
  if (msg.voice) return { fileId: msg.voice.file_id, fileSize: msg.voice.file_size, mime: msg.voice.mime_type ?? 'audio/ogg', filename: `voz_${msg.message_id}.ogg` };
  if (msg.audio)
    return {
      fileId: msg.audio.file_id,
      fileSize: msg.audio.file_size,
      mime: msg.audio.mime_type ?? guessMime(msg.audio.file_name) ?? 'audio/mpeg',
      filename: msg.audio.file_name ?? `audio_${msg.message_id}.mp3`,
    };
  if (msg.photo?.length) {
    const largest = msg.photo[msg.photo.length - 1]!;
    return { fileId: largest.file_id, fileSize: largest.file_size, mime: 'image/jpeg', filename: `foto_${msg.message_id}.jpg` };
  }
  if (msg.document)
    return {
      fileId: msg.document.file_id,
      fileSize: msg.document.file_size,
      mime: msg.document.mime_type ?? guessMime(msg.document.file_name),
      filename: msg.document.file_name ?? `archivo_${msg.message_id}`,
    };
  if (msg.video_note) return { fileId: msg.video_note.file_id, fileSize: msg.video_note.file_size, mime: 'video/mp4', filename: `video_${msg.message_id}.mp4` };
  if (msg.video)
    return { fileId: msg.video.file_id, fileSize: msg.video.file_size, mime: msg.video.mime_type ?? 'video/mp4', filename: msg.video.file_name ?? `video_${msg.message_id}.mp4` };
  return null;
}

async function downloadTelegramFile(deps: IngestDeps, ref: FileRef): Promise<Uint8Array> {
  if (ref.fileSize && ref.fileSize > deps.maxFileBytes) throw new FileTooLargeError(ref.filename);
  const file = await deps.api.getFile(ref.fileId);
  if (!file.file_path) throw new Error('Telegram no devolvió file_path');
  const res = await fetch(`https://api.telegram.org/file/bot${deps.botToken}/${file.file_path}`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Descarga fallida: HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > deps.maxFileBytes) throw new FileTooLargeError(ref.filename);
  return buf;
}

/**
 * Ingesta de mensajes de Telegram: descarga inmediata de archivos, ventana de ráfagas,
 * creación de la raw_capture y encolado del job de procesamiento.
 */
export class Ingestor {
  private readonly buffer: BurstBuffer<PendingMessage, BatchMeta>;

  constructor(private readonly deps: IngestDeps) {
    this.buffer = new BurstBuffer<PendingMessage, BatchMeta>({
      windowMs: deps.burstWindowMs,
      onFlush: (_key, items, meta) => this.flush(items, meta),
      onError: (err) => deps.logger.error({ err }, 'Error cerrando la ráfaga de captura'),
    });
  }

  /** Encola un mensaje en la ventana de ráfaga de su chat. */
  accept(msg: Message): void {
    const chatId = msg.chat.id;
    const rawText = msg.text ?? msg.caption ?? '';
    const entities = msg.entities ?? msg.caption_entities;
    const { overrides, text } = parseShortcuts(rawText);
    const ref = fileRefFromMessage(msg);
    const pending: PendingMessage = {
      messageId: msg.message_id,
      text,
      overrides,
      forward: describeForward(msg),
      urls: urlsFromMessage(rawText, entities),
      files: ref ? this.download(ref) : Promise.resolve([]),
    };
    // Evitamos unhandled rejections mientras el lote espera
    pending.files.catch(() => undefined);
    this.buffer.add(String(chatId), pending, () => ({
      chatId,
      statusMessage: this.deps.messenger.send(chatId, '⏳ Procesando...').catch((err) => {
        this.deps.logger.warn({ err }, 'No se pudo enviar el mensaje de estado');
        return null;
      }),
    }));
  }

  private async download(ref: FileRef): Promise<NewAttachment[]> {
    const data = await downloadTelegramFile(this.deps, ref);
    const relative = buildUploadRelativePath(ref.filename);
    await saveUpload(this.deps.dataDir, relative, data);
    return [
      {
        kind: attachmentKindFor(ref.mime),
        storage_path: relative,
        mime_type: ref.mime,
        original_filename: ref.filename,
        metadata: { size: data.byteLength, telegram_file_id: ref.fileId },
      },
    ];
  }

  private async flush(items: PendingMessage[], meta: BatchMeta): Promise<void> {
    const { store, logger, messenger } = this.deps;
    const statusMessageId = await meta.statusMessage;
    const attachments: NewAttachment[] = [];
    const problems: string[] = [];

    const results = await Promise.allSettled(items.map((i) => i.files));
    results.forEach((r, idx) => {
      if (r.status === 'fulfilled') attachments.push(...r.value);
      else {
        const reason = r.reason instanceof FileTooLargeError ? `archivo demasiado grande (${r.reason.message})` : 'no se pudo descargar un archivo';
        problems.push(reason);
        logger.warn({ err: r.reason, messageId: items[idx]?.messageId }, 'Falló la descarga de un adjunto');
      }
    });
    const urls = [...new Set(items.flatMap((i) => i.urls))];
    for (const url of urls) attachments.push({ kind: 'link', source_url: url });

    const texts = items.map((i) => i.text).filter(Boolean);
    if (problems.length) texts.push(`[Aviso: ${problems.join('; ')}]`);
    const rawText = texts.join('\n\n');

    if (!rawText.trim() && attachments.length === 0) {
      if (statusMessageId) await messenger.edit(meta.chatId, statusMessageId, '🤷 No encontré nada para guardar en eso.').catch(() => undefined);
      return;
    }

    const forwards = items.map((i) => i.forward).filter((f): f is Record<string, unknown> => Boolean(f));
    try {
      await this.persist(rawText, items, meta, statusMessageId, attachments, forwards);
    } catch (err) {
      logger.error({ err }, 'No se pudo guardar la captura');
      const warn = '❌ No pude guardar esto (¿base de datos caída?). Reenvialo en un rato, por favor.';
      if (statusMessageId) await messenger.edit(meta.chatId, statusMessageId, warn).catch(() => undefined);
      else await messenger.send(meta.chatId, warn).catch(() => undefined);
      throw err;
    }
  }

  private async persist(
    rawText: string,
    items: PendingMessage[],
    meta: BatchMeta,
    statusMessageId: number | null,
    attachments: NewAttachment[],
    forwards: Array<Record<string, unknown>>,
  ): Promise<void> {
    const { store, logger } = this.deps;
    const capture = await store.createCapture(
      {
        source: 'telegram',
        external_message_ids: items.map((i) => String(i.messageId)),
        raw_text: rawText || null,
        forwarded_meta: {
          chat_id: meta.chatId,
          ...(statusMessageId ? { status_message_id: statusMessageId } : {}),
          overrides: mergeOverrides(items.map((i) => i.overrides)),
          ...(forwards.length ? { forwards } : {}),
        },
      },
      attachments,
    );
    await this.deps.enqueue(capture.id);
    logger.info({ captureId: capture.id, messages: items.length, attachments: attachments.length }, 'Captura encolada');
  }

  /** Para apagado ordenado: cierra ráfagas abiertas y espera que se guarden. */
  async drain(): Promise<void> {
    await this.buffer.flushAll();
  }
}
