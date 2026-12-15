import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

export interface LinkSnapshot {
  url: string;
  finalUrl: string;
  title: string | null;
  siteName: string | null;
  excerpt: string | null;
  text: string;
  contentType: string | null;
  truncated: boolean;
}

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_TEXT_CHARS = 40_000;

/** Lee el cuerpo hasta `maxBytes`, cortando el stream si se pasa. */
async function readLimited(res: Response, maxBytes: number): Promise<{ buf: Buffer; truncated: boolean }> {
  if (!res.body) return { buf: Buffer.alloc(0), truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      chunks.push(value.subarray(0, value.byteLength - (total - maxBytes)));
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
  }
  return { buf: Buffer.concat(chunks), truncated };
}

/** Convierte HTML en texto legible usando linkedom + Readability (liviano, sin jsdom). */
export function htmlToReadable(html: string): Pick<LinkSnapshot, 'title' | 'siteName' | 'excerpt' | 'text'> {
  const { document } = parseHTML(html);
  const fallbackTitle = document.querySelector('title')?.textContent?.trim() || null;
  const metaDesc =
    document.querySelector('meta[property="og:description"]')?.getAttribute('content') ??
    document.querySelector('meta[name="description"]')?.getAttribute('content') ??
    null;
  try {
    // Readability modifica el DOM; linkedom expone una API compatible suficiente.
    const article = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0], { charThreshold: 200 }).parse();
    if (article?.textContent && article.textContent.trim().length > 0) {
      return {
        title: article.title?.trim() || fallbackTitle,
        siteName: article.siteName ?? null,
        excerpt: article.excerpt ?? metaDesc,
        text: normalizeWhitespace(article.textContent).slice(0, MAX_TEXT_CHARS),
      };
    }
  } catch {
    // seguimos con el fallback
  }
  const bodyText = document.body?.textContent ?? '';
  return { title: fallbackTitle, siteName: null, excerpt: metaDesc, text: normalizeWhitespace(bodyText).slice(0, MAX_TEXT_CHARS) };
}

export function normalizeWhitespace(s: string): string {
  return s.replace(/[ \t ]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
}

/** Descarga un link (timeout 10 s, máx. 2 MB) y extrae una instantánea de texto legible. */
export async function fetchLinkSnapshot(url: string, fetchImpl: typeof fetch = fetch): Promise<LinkSnapshot> {
  const res = await fetchImpl(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      'user-agent': 'Mozilla/5.0 (compatible; SiloBot/1.0; +personal-use)',
      accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.5',
      'accept-language': 'es-AR,es;q=0.9,en;q=0.7',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${url}`);
  const contentType = res.headers.get('content-type');
  const { buf, truncated } = await readLimited(res, MAX_BYTES);
  const finalUrl = res.url || url;

  if (contentType?.includes('application/pdf')) {
    const { extractPdfText } = await import('./pdf.js');
    const text = await extractPdfText(new Uint8Array(buf)).catch(() => '');
    return { url, finalUrl, title: null, siteName: null, excerpt: null, text: text.slice(0, MAX_TEXT_CHARS), contentType, truncated };
  }
  if (contentType && !/html|xml|text\/plain/.test(contentType)) {
    return { url, finalUrl, title: null, siteName: null, excerpt: null, text: '', contentType, truncated };
  }
  const html = buf.toString('utf8');
  if (contentType?.includes('text/plain')) {
    return { url, finalUrl, title: null, siteName: null, excerpt: null, text: normalizeWhitespace(html).slice(0, MAX_TEXT_CHARS), contentType, truncated };
  }
  return { url, finalUrl, contentType, truncated, ...htmlToReadable(html) };
}
