// Render de Markdown seguro: react-markdown + remark-gfm, sin HTML crudo ni dangerouslySetInnerHTML.
import { Check, Copy, ImageIcon } from 'lucide-react';
import { memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { extractMarkdownHeadings, markdownCheckboxLines, safeHref } from '../lib/markdown';
import { cx } from './ui';

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: { start: { line: number } };
};

function hastText(node: HastNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(hastText).join('');
}

function findDescendant(node: HastNode | undefined, tag: string): HastNode | undefined {
  for (const c of node?.children ?? []) {
    if (c.type === 'element' && c.tagName === tag) return c;
    const deep = c.type === 'element' && c.tagName !== 'ul' && c.tagName !== 'ol' ? findDescendant(c, tag) : undefined;
    if (deep) return deep;
  }
  return undefined;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback para contextos no seguros (http en LAN).
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

function CodeBlock({ lang, text, children }: { lang: string | null; text: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="not-prose my-5 overflow-hidden rounded-xl border border-line bg-surface-2">
      <div className="flex items-center justify-between border-b border-line px-3 py-1.5">
        <span className="font-mono text-[0.72rem] tracking-wide text-fg-3 uppercase">{lang || 'texto'}</span>
        <button
          type="button"
          onClick={async () => {
            if (await copyText(text)) {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            }
          }}
          className={cx('inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[0.75rem] font-medium transition-colors', copied ? 'text-ok' : 'text-fg-3 hover:bg-hover hover:text-fg')}
          aria-label="Copiar código"
        >
          {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
          {copied ? 'Copiado' : 'Copiar'}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

export type MarkdownProps = {
  source: string;
  /** Si se pasa, los checkboxes GFM son clickeables y reportan su índice (0-based). */
  onToggleCheckbox?: ((index: number) => void) | undefined;
  className?: string;
};

export const Markdown = memo(function Markdown({ source, onToggleCheckbox, className }: MarkdownProps) {
  const headingIds = useMemo(() => new Map(extractMarkdownHeadings(source).map((h) => [h.line, h.id])), [source]);
  const checkboxLines = useMemo(() => markdownCheckboxLines(source), [source]);

  const components = useMemo<Components>(() => {
    // La vista que contiene el documento ya renderiza el <h1> principal; degradamos un nivel para evitar h1 duplicados.
    const heading =
      (Tag: 'h2' | 'h3' | 'h4' | 'h5' | 'h6') =>
      ({ node, children }: { node?: unknown; children?: ReactNode }) => {
        const line = (node as HastNode | undefined)?.position?.start.line;
        const id = line !== undefined ? headingIds.get(line) : undefined;
        return <Tag id={id}>{children}</Tag>;
      };
    return {
      h1: heading('h2'),
      h2: heading('h3'),
      h3: heading('h4'),
      h4: heading('h5'),
      h5: heading('h6'),
      h6: heading('h6'),
      a: ({ href, children }) => {
        const safe = safeHref(href);
        if (!safe) return <span className="text-fg-2">{children}</span>;
        return (
          <a href={safe} target="_blank" rel="noopener noreferrer">
            {children}
          </a>
        );
      },
      // Sin imágenes remotas (CSP img-src 'self' y privacidad): se muestran como enlace.
      img: ({ src, alt }) => {
        const safe = typeof src === 'string' ? safeHref(src) : null;
        const label = alt || 'imagen';
        return safe ? (
          <a href={safe} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1">
            <ImageIcon className="inline size-3.5" aria-hidden />
            {label}
          </a>
        ) : (
          <span className="text-fg-3">[{label}]</span>
        );
      },
      table: ({ children }) => (
        <div className="my-5 overflow-x-auto rounded-xl border border-line">
          <table>{children}</table>
        </div>
      ),
      pre: ({ node }) => {
        const code = (node as HastNode | undefined)?.children?.find((c) => c.type === 'element' && c.tagName === 'code');
        const cls = code?.properties?.className;
        const classes = Array.isArray(cls) ? cls.map(String) : typeof cls === 'string' ? cls.split(' ') : [];
        const lang = classes.find((c) => c.startsWith('language-'))?.slice('language-'.length) ?? null;
        const text = hastText(code).replace(/\n$/, '');
        return (
          <CodeBlock lang={lang} text={text}>
            <code>{text}</code>
          </CodeBlock>
        );
      },
      // El checkbox lo dibuja <li> (para conocer su línea y volverlo interactivo).
      input: ({ type, checked, disabled }) => (type === 'checkbox' ? null : <input type={type} checked={checked} disabled={disabled} readOnly />),
      li: ({ node, className: liClass, children }) => {
        const n = node as HastNode | undefined;
        const isTask = typeof liClass === 'string' && liClass.includes('task-list-item');
        if (!isTask) return <li className={liClass}>{children}</li>;
        const input = findDescendant(n, 'input');
        const checked = Boolean(input?.properties?.checked);
        const line = n?.position?.start.line;
        const index = line !== undefined ? checkboxLines.indexOf(line) : -1;
        const interactive = Boolean(onToggleCheckbox) && index >= 0;
        return (
          <li className={cx(liClass, 'flex items-start gap-2.5')} data-checked={checked}>
            <input
              type="checkbox"
              checked={checked}
              disabled={!interactive}
              aria-label={checked ? 'Marcar como pendiente' : 'Marcar como hecho'}
              data-checkbox-index={index >= 0 ? index : undefined}
              onChange={() => {
                if (interactive) onToggleCheckbox?.(index);
              }}
              className={cx('mt-[0.42em] size-4 shrink-0 accent-[var(--accent)]', interactive ? 'cursor-pointer' : 'cursor-default')}
            />
            <div className={cx('min-w-0 flex-1 [&>p]:my-0', checked && 'text-fg-3 line-through decoration-fg-3/40')}>{children}</div>
          </li>
        );
      },
    };
  }, [headingIds, checkboxLines, onToggleCheckbox]);

  return (
    <div className={cx('prose-silo', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} skipHtml urlTransform={(url) => safeHref(url) ?? ''}>
        {source}
      </ReactMarkdown>
    </div>
  );
});
