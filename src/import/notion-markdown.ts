// Conversor puro (sin I/O) de bloques de la API de Notion a Markdown (GFM).
// Recibe el árbol de bloques ya descargado (cada bloque con `children` opcional) y devuelve texto.
// Los archivos alojados por Notion (URLs firmadas que vencen en ~1 h) se reemplazan por marcadores.

export type NotionRichText = {
  type?: string;
  plain_text?: string;
  href?: string | null;
  annotations?: {
    bold?: boolean;
    italic?: boolean;
    strikethrough?: boolean;
    underline?: boolean;
    code?: boolean;
  };
  text?: { content?: string; link?: { url?: string } | null };
  equation?: { expression?: string };
  mention?: Record<string, unknown>;
};

export type NotionBlock = {
  id: string;
  type: string;
  has_children?: boolean;
  children?: NotionBlock[];
  [key: string]: unknown;
};

export type MarkdownOptions = { maxDepth?: number; maxChars?: number };

export const DEFAULT_MAX_DEPTH = 4;
export const DEFAULT_MAX_CHARS = 120_000;

const LIST_TYPES = new Set(['bulleted_list_item', 'numbered_list_item', 'to_do']);

type FileLike = {
  type?: string;
  external?: { url?: string };
  file?: { url?: string };
  caption?: NotionRichText[];
  name?: string;
  url?: string;
};

function wrap(text: string, marker: string): string {
  // Los marcadores Markdown no toleran espacios pegados por dentro: se sacan afuera.
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!m || !m[2]) return text;
  return `${m[1]}${marker}${m[2]}${marker}${m[3]}`;
}

/** Texto plano de un rich_text (sin anotaciones). */
export function plainText(rich: ReadonlyArray<NotionRichText> | undefined | null): string {
  return (rich ?? []).map((r) => r.plain_text ?? r.text?.content ?? '').join('');
}

/** Renderiza rich_text con negrita, itálica, código, tachado, links, ecuaciones y menciones. */
export function richTextToMarkdown(rich: ReadonlyArray<NotionRichText> | undefined | null): string {
  let out = '';
  for (const r of rich ?? []) {
    if (r.type === 'equation') {
      const expr = r.equation?.expression ?? r.plain_text ?? '';
      out += expr ? `$${expr}$` : '';
      continue;
    }
    let text = r.plain_text ?? r.text?.content ?? '';
    if (!text) continue;
    const href = r.href ?? r.text?.link?.url ?? null;
    const a = r.annotations ?? {};
    if (a.code) {
      text = wrap(text, text.includes('`') ? '``' : '`');
    } else {
      if (a.bold) text = wrap(text, '**');
      if (a.italic) text = wrap(text, '_');
    }
    if (a.strikethrough) text = wrap(text, '~~');
    if (href && /^https?:\/\//i.test(href)) {
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
      text = m && m[2] ? `${m[1]}[${m[2]}](${href})${m[3]}` : text;
    }
    out += text;
  }
  return out;
}

function captionOf(v: FileLike | undefined): string {
  return plainText(v?.caption).trim();
}

function fileUrl(v: FileLike | undefined): string | null {
  if (!v) return null;
  if (v.type === 'external') return v.external?.url ?? null;
  return null;
}

function renderMedia(type: string, v: FileLike | undefined): string {
  const caption = captionOf(v);
  if (type === 'image') {
    const url = fileUrl(v);
    if (url) return `![${caption}](${url})`;
    return caption ? `[Imagen en Notion: ${caption}]` : '[Imagen en Notion]';
  }
  const url = fileUrl(v);
  const label = caption || v?.name?.trim() || '';
  if (url) return `[${label || url}](${url})`;
  return label ? `[Archivo en Notion: ${label}]` : '[Archivo en Notion]';
}

function renderLink(v: FileLike | undefined): string {
  const url = v?.url ?? '';
  if (!url) return '';
  const caption = captionOf(v);
  return `[${caption || url}](${url})`;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function renderTable(block: NotionBlock): string {
  const rows = (block.children ?? []).filter((c) => c.type === 'table_row');
  if (rows.length === 0) return '';
  const cellsOf = (row: NotionBlock) => {
    const tr = row.table_row as { cells?: NotionRichText[][] } | undefined;
    return (tr?.cells ?? []).map((c) => escapeCell(richTextToMarkdown(c)));
  };
  const matrix = rows.map(cellsOf);
  const width = Math.max(1, ...matrix.map((r) => r.length));
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  // GFM exige fila de encabezado: si Notion no la marca, usamos la primera fila igual.
  const [header, ...body] = matrix;
  return [line(header ?? []), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...body.map(line)].join('\n');
}

function indentLines(text: string, prefix: string): string {
  return text
    .split('\n')
    .map((l) => (l ? `${prefix}${l}` : l))
    .join('\n');
}

function quoteLines(text: string): string {
  return text
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n');
}

type Ctx = { maxDepth: number };

function renderChildren(block: NotionBlock, depth: number, ctx: Ctx): string {
  if (!block.children?.length || depth + 1 >= ctx.maxDepth) return '';
  return renderList(block.children, depth + 1, ctx);
}

function renderBlock(block: NotionBlock, depth: number, ctx: Ctx, number: number): string {
  const v = (block[block.type] ?? {}) as Record<string, unknown> & FileLike & { rich_text?: NotionRichText[] };
  const text = () => richTextToMarkdown(v.rich_text);
  switch (block.type) {
    case 'paragraph': {
      const t = text();
      const kids = renderChildren(block, depth, ctx);
      return [t, kids ? indentLines(kids, '  ') : ''].filter(Boolean).join('\n\n');
    }
    case 'heading_1':
    case 'heading_2':
    case 'heading_3': {
      const level = Number(block.type.slice(-1));
      const t = text().trim();
      const head = t ? `${'#'.repeat(level)} ${t}` : '';
      const kids = renderChildren(block, depth, ctx); // encabezados "toggleables"
      return [head, kids].filter(Boolean).join('\n\n');
    }
    case 'bulleted_list_item':
    case 'numbered_list_item':
    case 'to_do': {
      const marker =
        block.type === 'numbered_list_item'
          ? `${number}.`
          : block.type === 'to_do'
          ? `- [${(v as { checked?: boolean }).checked ? 'x' : ' '}]`
          : '-';
      const kids = renderChildren(block, depth, ctx);
      const pad = ' '.repeat(block.type === 'numbered_list_item' ? marker.length + 1 : 2);
      const line = text().replace(/\n/g, `\n${pad}`);
      return `${marker} ${line}`.trimEnd() + (kids ? `\n${indentLines(kids, pad)}` : '');
    }
    case 'toggle': {
      const kids = renderChildren(block, depth, ctx);
      const line = text().replace(/\n/g, '\n  ');
      return `- ${line}`.trimEnd() + (kids ? `\n${indentLines(kids, '  ')}` : '');
    }
    case 'quote':
    case 'callout': {
      const icon = block.type === 'callout' ? calloutIcon(v) : '';
      const head = `${icon ? `${icon} ` : ''}${text()}`.trim();
      const kids = renderChildren(block, depth, ctx);
      const inner = [head, kids].filter(Boolean).join('\n\n');
      return inner ? quoteLines(inner) : '';
    }
    case 'code': {
      const code = plainText(v.rich_text);
      const lang = typeof v.language === 'string' && v.language !== 'plain text' ? v.language.replace(/\s+/g, '') : '';
      const fence = code.includes('```') ? '````' : '```';
      const caption = captionOf(v);
      return `${fence}${lang}\n${code}\n${fence}${caption ? `\n_${caption}_` : ''}`;
    }
    case 'equation': {
      const expr = typeof v.expression === 'string' ? v.expression : '';
      return expr ? `$$\n${expr}\n$$` : '';
    }
    case 'divider':
      return '---';
    case 'table':
      return renderTable(block);
    case 'image':
    case 'file':
    case 'pdf':
    case 'video':
    case 'audio':
      return renderMedia(block.type, v);
    case 'bookmark':
    case 'embed':
    case 'link_preview':
      return renderLink(v);
    case 'child_page': {
      const title = typeof v.title === 'string' && v.title.trim() ? v.title.trim() : 'sin título';
      return `[Subpágina en Notion: ${title}]`;
    }
    case 'child_database': {
      const title = typeof v.title === 'string' && v.title.trim() ? v.title.trim() : 'sin título';
      return `[Base embebida en Notion: ${title}]`;
    }
    case 'column_list':
    case 'column':
    case 'synced_block':
    case 'template':
      // Contenedores transparentes: sólo importan sus hijos (sin indentar).
      return block.children?.length && depth + 1 < ctx.maxDepth ? renderList(block.children, depth, ctx) : '';
    default:
      // table_of_contents, breadcrumb, unsupported, link_to_page...: sin contenido útil.
      return v.rich_text ? text() : '';
  }
}

function calloutIcon(v: Record<string, unknown>): string {
  const icon = v.icon as { type?: string; emoji?: string } | null | undefined;
  return icon?.type === 'emoji' && icon.emoji ? icon.emoji : '';
}

function renderList(blocks: ReadonlyArray<NotionBlock>, depth: number, ctx: Ctx): string {
  let out = '';
  let prevType: string | null = null;
  let number = 0;
  for (const block of blocks) {
    number = block.type === 'numbered_list_item' ? (prevType === 'numbered_list_item' ? number + 1 : 1) : 0;
    const rendered = renderBlock(block, depth, ctx, number);
    if (!rendered.trim()) {
      prevType = block.type;
      continue;
    }
    if (out) {
      const tight = prevType !== null && LIST_TYPES.has(prevType) && LIST_TYPES.has(block.type);
      out += tight ? '\n' : '\n\n';
    }
    out += rendered;
    prevType = block.type;
  }
  return out;
}

/** Convierte el árbol de bloques de una página a Markdown (acotado en profundidad y tamaño). */
export function blocksToMarkdown(blocks: ReadonlyArray<NotionBlock>, opts: MarkdownOptions = {}): string {
  const maxDepth = Math.max(1, opts.maxDepth ?? DEFAULT_MAX_DEPTH);
  const maxChars = Math.max(100, opts.maxChars ?? DEFAULT_MAX_CHARS);
  let md = renderList(blocks, 0, { maxDepth })
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (md.length > maxChars) md = `${md.slice(0, maxChars - 1).trimEnd()}…`;
  return md;
}
