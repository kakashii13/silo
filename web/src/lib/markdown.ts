// Helpers puros de Markdown (sin DOM): índice (TOC), checklists GFM y enlaces seguros.
// Se testean en tests/web-markdown.test.ts.

export type MarkdownHeading = {
  level: 1 | 2 | 3;
  text: string;
  /** ID determinista y único dentro del documento (prefijo `h-`). */
  id: string;
  /** Línea (1-based) donde está el encabezado en el Markdown original. */
  line: number;
};

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const ATX_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
/** Ítem de lista con checkbox GFM: `- [ ]`, `* [x]`, `+ [X]`, `1. [ ]` (también dentro de `>`). */
const CHECKBOX_RE = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\](?=[ \t]|$))/;

/**
 * Recorre las líneas indicando si cada una está dentro de un bloque de código cercado
 * (``` o ~~~). Las líneas de apertura/cierre del cerco cuentan como "dentro".
 */
function forEachLine(md: string, fn: (line: string, index: number, inFence: boolean) => void): void {
  const lines = md.split('\n');
  let fence: { char: string; len: number } | null = null;
  lines.forEach((raw, i) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const m = FENCE_RE.exec(line);
    if (fence) {
      if (m && m[1]![0] === fence.char && m[1]!.length >= fence.len && line.trim() === m[1]) fence = null;
      fn(line, i, true);
      return;
    }
    if (m) {
      fence = { char: m[1]![0]!, len: m[1]!.length };
      fn(line, i, true);
      return;
    }
    fn(line, i, false);
  });
}

/** Texto plano de un encabezado: quita énfasis, código inline, links e imágenes. */
export function headingText(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
    .trim();
}

/** Slug estable: minúsculas, sin acentos, sólo [a-z0-9-]. */
export function slugifyHeading(text: string): string {
  const slug = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'seccion';
}

/** Encabezados ATX h1–h3 fuera de bloques de código, con IDs únicos para el índice. */
export function extractMarkdownHeadings(md: string | null | undefined): MarkdownHeading[] {
  if (!md) return [];
  const out: MarkdownHeading[] = [];
  const seen = new Map<string, number>();
  forEachLine(md, (line, i, inFence) => {
    if (inFence) return;
    const m = ATX_RE.exec(line);
    if (!m) return;
    const level = m[1]!.length;
    if (level > 3) return;
    const text = headingText(m[2] ?? '');
    if (!text) return;
    const base = slugifyHeading(text);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({ level: level as 1 | 2 | 3, text, id: `h-${n === 1 ? base : `${base}-${n}`}`, line: i + 1 });
  });
  return out;
}

/** Líneas (1-based) de cada checkbox GFM fuera de bloques de código, en orden del documento. */
export function markdownCheckboxLines(md: string | null | undefined): number[] {
  if (!md) return [];
  const out: number[] = [];
  forEachLine(md, (line, i, inFence) => {
    if (!inFence && CHECKBOX_RE.test(line)) out.push(i + 1);
  });
  return out;
}

/**
 * Alterna el N-ésimo (0-based) checkbox GFM fuera de bloques de código.
 * Devuelve el Markdown nuevo, o `null` si el índice está fuera de rango.
 * Preserva el resto del texto byte a byte (incluidos los finales de línea `\r\n`).
 */
export function toggleMarkdownCheckbox(md: string, index: number): string | null {
  if (!Number.isInteger(index) || index < 0) return null;
  const target = markdownCheckboxLines(md)[index];
  if (target === undefined) return null;
  const lines = md.split('\n');
  const raw = lines[target - 1]!;
  lines[target - 1] = raw.replace(CHECKBOX_RE, (_all, pre: string, mark: string, post: string) => `${pre}${mark === ' ' ? 'x' : ' '}${post}`);
  return lines.join('\n');
}

/** Sólo permite URLs absolutas http:, https: o mailto:. Devuelve la URL normalizada o null. */
export function safeHref(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:' ? u.href : null;
  } catch {
    return null;
  }
}
