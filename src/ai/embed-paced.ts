// Embeddings con control de tasa para cargas en bloque (importadores, reindexado).
// La cuota de gemini-embedding-001 es de 100 RPM / 30K TPM: usamos una ventana deslizante de 60 s
// con un presupuesto conservador de tokens, lotes chicos y una pausa mínima entre llamadas.
// Un lote que falla (o vuelve todo null, típico de un 429 transitorio) se reintenta una vez tras
// una espera larga, sin abortar el resto.
import { randomUUID } from 'node:crypto';
import type { Attachment, Item, NewItemChunk, Store } from '../domain.js';
import type { Logger } from '../logger.js';
import { embeddingText } from '../pipeline/process-capture.js';
import { buildItemChunks } from '../search/chunker.js';
import type { AiService } from './service.js';

export type EmbedPacingOptions = {
  /** Presupuesto de tokens por ventana de 60 s (por defecto 18.000, holgado frente a 30K TPM). */
  tokensPerMinute?: number;
  /** Textos por llamada a embedMany (por defecto 8). */
  batchSize?: number;
  /** Pausa mínima entre llamadas (por defecto 700 ms → < 100 RPM). */
  minIntervalMs?: number;
  /** Rango de espera antes del único reintento de un lote fallido (por defecto 25–35 s). */
  retryDelayMs?: readonly [number, number];
  /** Inyectables para tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  logger?: Logger;
};

export type PacedEmbedStats = {
  calls: number;
  retries: number;
  textsRequested: number;
  vectors: number;
  failedTexts: number;
  estimatedTokens: number;
};

export interface PacedEmbedder {
  embedTexts(texts: string[], purpose?: 'document' | 'query'): Promise<Array<number[] | null>>;
  readonly stats: PacedEmbedStats;
}

const WINDOW_MS = 60_000;
/** El servicio de IA trunca cada texto a 8.000 caracteres antes de vectorizar. */
const MAX_EMBED_CHARS = 8_000;

/** Estimación conservadora de tokens (≈3,5 caracteres por token en español). */
export function estimateTokens(text: string): number {
  return Math.ceil(Math.min(text.length, MAX_EMBED_CHARS) / 3.5);
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createPacedEmbedder(ai: AiService, opts: EmbedPacingOptions = {}): PacedEmbedder {
  const tpm = Math.max(1_000, opts.tokensPerMinute ?? 18_000);
  const batchSize = Math.max(1, opts.batchSize ?? 8);
  const minInterval = Math.max(0, opts.minIntervalMs ?? 700);
  const [retryMin, retryMax] = opts.retryDelayMs ?? [25_000, 35_000];
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const random = opts.random ?? Math.random;
  const logger = opts.logger;

  const window: Array<{ at: number; tokens: number }> = [];
  let lastCallAt = Number.NEGATIVE_INFINITY;
  const stats: PacedEmbedStats = { calls: 0, retries: 0, textsRequested: 0, vectors: 0, failedTexts: 0, estimatedTokens: 0 };

  function usedTokens(t: number): number {
    while (window.length > 0 && t - window[0]!.at >= WINDOW_MS) window.shift();
    return window.reduce((acc, w) => acc + w.tokens, 0);
  }

  /** Espera hasta que haya presupuesto en la ventana y haya pasado la pausa mínima. */
  async function waitForBudget(tokens: number): Promise<void> {
    for (;;) {
      const t = now();
      const used = usedTokens(t);
      const sinceLast = t - lastCallAt;
      const budgetOk = used + tokens <= tpm || window.length === 0;
      if (budgetOk && sinceLast >= minInterval) return;
      let wait = 0;
      if (!budgetOk) {
        // Liberar entradas viejas hasta que entre el lote.
        let freed = used;
        for (const w of window) {
          freed -= w.tokens;
          if (freed + tokens <= tpm) {
            wait = w.at + WINDOW_MS - t;
            break;
          }
        }
        if (wait <= 0) wait = window[0] ? window[0].at + WINDOW_MS - t : minInterval;
      }
      if (sinceLast < minInterval) wait = Math.max(wait, minInterval - sinceLast);
      await sleep(Math.max(1, Math.ceil(wait)));
    }
  }

  async function callOnce(batch: string[], purpose: 'document' | 'query', tokens: number, taskId: string): Promise<Array<number[] | null>> {
    await waitForBudget(tokens);
    lastCallAt = now();
    window.push({ at: lastCallAt, tokens });
    stats.calls++;
    stats.estimatedTokens += tokens;
    if (ai.embedMany) return ai.embedMany(batch, purpose, taskId);
    const out: Array<number[] | null> = [];
    for (const t of batch) out.push(await ai.embed(t, purpose).catch(() => null));
    return out;
  }

  async function embedBatch(batch: string[], purpose: 'document' | 'query', tokens: number): Promise<Array<number[] | null>> {
    const taskId = randomUUID();
    let result: Array<number[] | null> | null = null;
    try {
      result = await callOnce(batch, purpose, tokens, taskId);
    } catch (err) {
      logger?.warn({ err, size: batch.length }, 'Lote de embeddings falló; se reintenta una vez');
    }
    if (!result || result.every((v) => v === null)) {
      stats.retries++;
      const delay = Math.round(retryMin + (retryMax - retryMin) * random());
      logger?.info({ delayMs: delay, size: batch.length }, 'Lote de embeddings sin vectores (posible 429): esperando para reintentar');
      await sleep(delay);
      try {
        result = await callOnce(batch, purpose, tokens, taskId);
      } catch (err) {
        logger?.warn({ err, size: batch.length }, 'Lote de embeddings falló tras el reintento (se sigue con el resto)');
        result = batch.map(() => null);
      }
    }
    return batch.map((_, i) => result?.[i] ?? null);
  }

  return {
    stats,
    async embedTexts(texts, purpose = 'document') {
      const out: Array<number[] | null> = texts.map(() => null);
      stats.textsRequested += texts.length;
      const pending = texts.map((t, idx) => ({ idx, text: t, tokens: estimateTokens(t) })).filter((p) => p.text.trim());
      let i = 0;
      while (i < pending.length) {
        const batch: typeof pending = [];
        let tokens = 0;
        while (i < pending.length && batch.length < batchSize) {
          const next = pending[i]!;
          if (batch.length > 0 && tokens + next.tokens > tpm) break;
          batch.push(next);
          tokens += next.tokens;
          i++;
        }
        const vecs = await embedBatch(
          batch.map((b) => b.text),
          purpose,
          tokens,
        );
        batch.forEach((b, j) => {
          const v = vecs[j] ?? null;
          out[b.idx] = v;
          if (v) stats.vectors++;
          else stats.failedTexts++;
        });
      }
      return out;
    },
  };
}

export type PacedIndexResult = { itemEmbedded: boolean; chunks: number; chunkVectors: number };

/**
 * Vectoriza (con control de tasa) el ítem y/o sus chunks de RAG profundo en una sola tanda.
 * - `withItemEmbedding`: también calcula `items.embedding`.
 * - `withChunks`: reconstruye `item_chunks` (los guarda aunque no haya vector, para el full-text).
 * Respeta #privado: con IA externa no se envía nada a la API (chunks sin vector, sin embedding).
 */
export async function indexItemPaced(
  deps: { store: Store; ai: AiService; logger?: Logger },
  embedder: PacedEmbedder,
  item: Item,
  attachments: Attachment[],
  opts: { isPrivate: boolean; withItemEmbedding: boolean; withChunks: boolean },
): Promise<PacedIndexResult> {
  const canEmbed = !opts.isPrivate || deps.ai.isLocal;
  const drafts = opts.withChunks ? buildItemChunks(item, attachments) : [];
  const texts: string[] = [];
  const wantItem = opts.withItemEmbedding && canEmbed;
  if (wantItem) texts.push(embeddingText(item));
  if (canEmbed) {
    for (const c of drafts) texts.push(`${item.title}${c.source_label ? ` (${c.source_label})` : ''}\n${c.content}`);
  }
  const vecs = texts.length > 0 ? await embedder.embedTexts(texts, 'document') : [];
  let itemEmbedded = false;
  if (wantItem) {
    const v = vecs[0] ?? null;
    if (v) {
      await deps.store.setItemEmbedding(item.id, v);
      itemEmbedded = true;
    }
  }
  const offset = wantItem ? 1 : 0;
  let chunkVectors = 0;
  if (opts.withChunks) {
    const rows: NewItemChunk[] = drafts.map((c, idx) => {
      const v = canEmbed ? (vecs[offset + idx] ?? null) : null;
      if (v) chunkVectors++;
      return { attachment_id: c.attachment_id, chunk_index: idx, source_label: c.source_label, content: c.content, embedding: v };
    });
    await deps.store.replaceItemChunks(item.id, rows);
  }
  return { itemEmbedded, chunks: drafts.length, chunkVectors };
}
