import { extractText, getDocumentProxy } from 'unpdf';

const MAX_PAGES = 100;
const MAX_CHARS = 120_000;

/** Extrae texto de un PDF con unpdf (PDF.js puro JS, sin binarios nativos). */
export async function extractPdfText(data: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(data));
  try {
    const pages = Math.min(pdf.numPages, MAX_PAGES);
    const { text } = await extractText(pdf, { mergePages: true, pages: Array.from({ length: pages }, (_, i) => i + 1) });
    return text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_CHARS);
  } finally {
    await pdf.cleanup().catch(() => undefined);
  }
}
