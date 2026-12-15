import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AttachmentKind } from '../domain.js';

/** Sanitiza un nombre de archivo: sin rutas, sin caracteres raros, longitud acotada. */
export function sanitizeFilename(name: string | null | undefined, fallback = 'archivo'): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[._]+/, '')
    .slice(-100);
  return cleaned || fallback;
}

/** Ruta relativa dentro de DATA_DIR: uploads/YYYY/MM/<id>_<filename> */
export function buildUploadRelativePath(filename: string, now: Date = new Date(), id: string = randomUUID()): string {
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  return ['uploads', yyyy, mm, `${id.slice(0, 8)}_${sanitizeFilename(filename)}`].join('/');
}

export async function saveUpload(dataDir: string, relativePath: string, data: Uint8Array): Promise<string> {
  const full = join(dataDir, relativePath);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, data);
  return full;
}

export function attachmentKindFor(mime: string | null | undefined, fallback: AttachmentKind = 'file'): AttachmentKind {
  if (!mime) return fallback;
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  return fallback;
}

export const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  txt: 'text/plain',
  md: 'text/markdown',
};

export function guessMime(filename: string | null | undefined): string | null {
  const ext = filename?.split('.').pop()?.toLowerCase();
  return (ext && MIME_BY_EXT[ext]) || null;
}
