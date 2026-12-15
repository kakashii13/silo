// Chunker puro (sin I/O) para RAG profundo: parte notas largas, PDFs y links en fragmentos
// de ~1200 caracteres con solapamiento, respetando párrafos, encabezados, oraciones y palabras.
import type { Attachment, Item } from '../domain.js';

export type ChunkOptions = { maxChars?: number; overlapChars?: number; maxChunks?: number };

export type DraftChunk = { attachment_id: string | null; source_label: string; content: string };

const DEFAULT_MAX_CHARS = 1200;
const DEFAULT_OVERLAP_CHARS = 200;
const DEFAULT_MAX_CHUNKS = 40;
/** Un chunk final más chico que esto se fusiona con el anterior si entra en la tolerancia. */
const MIN_TAIL_CHARS = 120;
const TAIL_MERGE_TOLERANCE = 1.15;

/** Notas: sólo vale la pena chunquear si el cuerpo supera esto (el embedding del ítem ya lo cubre). */
export const MIN_BODY_FOR_CHUNKING = 1200;
/** Adjuntos (PDF, links, transcripciones): con poco texto no hay nada que chunquear. */
export const MIN_ATTACHMENT_FOR_CHUNKING = 200;

const HEADING_RE = /^#{1,6}\s+\S/;
const SENTENCE_SPLIT_RE = /(?<=[.!?])\s+/;

function resolve(opts: ChunkOptions = {}): Required<ChunkOptions> {
  const maxChars = Math.max(50, Math.trunc(opts.maxChars ?? DEFAULT_MAX_CHARS));
  const overlapChars = Math.min(Math.max(0, Math.trunc(opts.overlapChars ?? DEFAULT_OVERLAP_CHARS)), Math.floor(maxChars / 2));
  const maxChunks = Math.max(0, Math.trunc(opts.maxChunks ?? DEFAULT_MAX_CHUNKS));
  return { maxChars, overlapChars, maxChunks };
}

function isHeading(p: string): boolean {
  return HEADING_RE.test(p) && !p.includes('\n');
}

/** Empaqueta piezas con un separador sin pasar `max` (una pieza sola más larga queda como está). */
function pack(pieces: string[], sep: string, max: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const piece of pieces) {
    if (!piece) continue;
    if (cur && cur.length + sep.length + piece.length > max) {
      out.push(cur);
      cur = piece;
    } else {
      cur = cur ? `${cur}${sep}${piece}` : piece;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Parte por palabras sin cortarlas; sólo una "palabra" más larga que `max` se corta a la fuerza. */
function splitByWords(text: string, max: number): string[] {
  const words: string[] = [];
  for (const w of text.split(/\s+/)) {
    if (!w) continue;
    if (w.length <= max) words.push(w);
    else for (let i = 0; i < w.length; i += max) words.push(w.slice(i, i + max));
  }
  return pack(words, ' ', max);
}

/** Parte un párrafo gigante por oraciones y, como último recurso, por palabras. */
function splitLong(text: string, max: number): string[] {
  const sentences: string[] = [];
  for (const s of text.split(SENTENCE_SPLIT_RE)) {
    const t = s.trim();
    if (!t) continue;
    if (t.length <= max) sentences.push(t);
    else sentences.push(...splitByWords(t, max));
  }
  return pack(sentences, ' ', max);
}

/** Cola de ~n caracteres del chunk anterior, arrancando en límite de oración o palabra. */
function overlapTail(text: string, n: number): string {
  if (n <= 0 || !text) return '';
  if (text.length <= n) return text;
  const window = text.slice(text.length - n);
  const sentence = /[.!?]\s+/.exec(window);
  if (sentence) {
    const rest = window.slice(sentence.index + sentence[0].length).trim();
    if (rest.length >= Math.floor(n * 0.3)) return rest;
  }
  // Si el corte cae justo en un espacio, la ventana ya arranca en límite de palabra.
  if (/\s/.test(text[text.length - n - 1] ?? '')) return window.trim();
  const ws = window.search(/\s/);
  return ws >= 0 ? window.slice(ws).trim() : '';
}

export function chunkText(raw: string, opts?: ChunkOptions): string[] {
  const { maxChars, overlapChars, maxChunks } = resolve(opts);
  const text = raw.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text || maxChunks === 0) return [];

  const paragraphs = text
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  // Unidades: párrafos con sus encabezados Markdown pegados al párrafo siguiente (si entran).
  const units: string[] = [];
  let i = 0;
  while (i < paragraphs.length) {
    let unit = paragraphs[i]!;
    let last = unit;
    i++;
    while (isHeading(last) && i < paragraphs.length && unit.length + 2 + paragraphs[i]!.length <= maxChars) {
      last = paragraphs[i]!;
      unit = `${unit}\n\n${last}`;
      i++;
    }
    units.push(unit);
  }

  // Empaquetado por párrafos; los gigantes se parten por oración/palabra.
  const base: string[] = [];
  let cur = '';
  for (const unit of units) {
    if (unit.length > maxChars) {
      if (cur) base.push(cur);
      const pieces = splitLong(unit, maxChars);
      base.push(...pieces.slice(0, -1));
      cur = pieces.at(-1) ?? '';
      continue;
    }
    if (cur && cur.length + 2 + unit.length > maxChars) {
      base.push(cur);
      cur = unit;
    } else {
      cur = cur ? `${cur}\n\n${unit}` : unit;
    }
  }
  if (cur) base.push(cur);

  // Cola chica: se fusiona con el anterior si el combinado no se pasa de la tolerancia.
  if (base.length >= 2) {
    const tail = base.at(-1)!;
    const prev = base.at(-2)!;
    if (tail.length < MIN_TAIL_CHARS && prev.length + 2 + tail.length <= Math.round(maxChars * TAIL_MERGE_TOLERANCE)) {
      base.splice(-2, 2, `${prev}\n\n${tail}`);
    }
  }

  const limited = base.slice(0, maxChunks);
  return limited.map((chunk, idx) => {
    if (idx === 0 || overlapChars === 0) return chunk;
    const ov = overlapTail(limited[idx - 1]!, overlapChars);
    return ov ? `${ov}\n${chunk}` : chunk;
  });
}

export function buildItemChunks(
  item: Pick<Item, 'title' | 'summary' | 'body_md'>,
  attachments: ReadonlyArray<Pick<Attachment, 'id' | 'kind' | 'original_filename' | 'source_url' | 'extracted_text'>>,
  opts?: ChunkOptions,
): DraftChunk[] {
  const { maxChunks } = resolve(opts);
  const out: DraftChunk[] = [];
  const add = (text: string, attachment_id: string | null, source_label: string) => {
    const remaining = maxChunks - out.length;
    if (remaining <= 0) return;
    for (const content of chunkText(text, { ...opts, maxChunks: remaining })) out.push({ attachment_id, source_label, content });
  };

  if (item.body_md && item.body_md.trim().length > MIN_BODY_FOR_CHUNKING) add(item.body_md, null, 'nota');
  for (const a of attachments) {
    if (a.extracted_text && a.extracted_text.trim().length >= MIN_ATTACHMENT_FOR_CHUNKING) {
      add(a.extracted_text, a.id, a.original_filename ?? a.source_url ?? a.kind);
    }
  }
  return out;
}
