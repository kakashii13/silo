// Tarjetas de Notas, Docs e Ideas (Biblioteca y Hub de proyecto): preview limpio, sin Markdown crudo.
import { FolderClosed, Loader2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { formatDay, KIND_LABELS, SCOPE_LABELS } from '../lib/format';
import { plainPreview } from '../lib/markdown';
import { openItem, openProject } from '../lib/router';
import { useSelectionContext } from '../lib/selection';
import type { Item, Project } from '../lib/types';
import { Badge, Button, cx, KIND_ICONS, SelectBox } from './ui';

export type CardLayout = 'list' | 'grid';

/** Chip de proyecto clickeable que no dispara la navegación de la tarjeta. */
export function ProjectChip({ project, className }: { project: Project; className?: string }) {
  return (
    <button
      type="button"
      title={`Abrir proyecto ${project.name}`}
      data-project-chip={project.slug}
      onClick={(e) => {
        e.stopPropagation();
        openProject(project.slug);
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className={cx('inline-flex min-w-0 items-center gap-1 rounded-md px-1 -mx-1 text-fg-3 transition-colors hover:bg-hover hover:text-fg', className)}
    >
      <FolderClosed className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{project.name}</span>
    </button>
  );
}

export function KnowledgeCard({ item, layout = 'list', showProject = true, showScope = true }: { item: Item; layout?: CardLayout; showProject?: boolean; showScope?: boolean }) {
  const { projectById } = useApp();
  const project = showProject ? projectById(item.project_id) : null;
  const KindIcon = KIND_ICONS[item.kind];
  const summary = item.summary && item.summary.trim() !== item.title.trim() ? item.summary : null;
  const preview = plainPreview(summary || item.body_md, layout === 'grid' ? 180 : 220);
  const tags = item.tags.slice(0, layout === 'grid' ? 3 : 4);
  const selection = useSelectionContext();
  const selecting = Boolean(selection?.active);
  const selected = selection?.has(item.id) ?? false;
  const activate = () => (selecting ? selection?.toggle(item.id) : openItem(item.id));

  return (
    <article
      role="link"
      tabIndex={0}
      data-id={item.id}
      data-knowledge-card
      data-selected={selecting ? String(selected) : undefined}
      onClick={activate}
      onKeyDown={(e) => {
        if (e.key === 'Enter') activate();
      }}
      className={cx(
        'group flex min-w-0 cursor-pointer flex-col rounded-xl border border-line bg-surface px-4 py-3.5 transition-colors outline-none hover:border-line-strong focus-visible:border-accent',
        layout === 'grid' && 'h-full',
        selected && 'border-accent/60 bg-accent/5 ring-1 ring-accent/30',
      )}
    >
      <div className="flex items-center gap-1.5 text-[0.75rem] font-medium text-fg-3">
        {selecting ? <SelectBox checked={selected} label={item.title} onToggle={() => selection?.toggle(item.id)} className="mt-0 mr-1 size-[18px]" /> : null}
        <KindIcon className="size-3.5" aria-hidden />
        {KIND_LABELS[item.kind]}
        {item.status === 'needs_review' ? <Badge tone="warn" className="ml-1">Revisar</Badge> : null}
        {item.status === 'done' ? <Badge tone="ok" className="ml-1">Hecho</Badge> : null}
        <span className="ml-auto tabular-nums" title={`Actualizado ${new Date(item.updated_at).toLocaleString('es-AR')}`}>
          {formatDay(item.updated_at || item.created_at)}
        </span>
      </div>
      <h3 className="mt-1 leading-snug font-semibold text-fg">{item.title}</h3>
      {preview ? <p className={cx('mt-1 text-[0.86rem] leading-relaxed text-fg-2', layout === 'grid' ? 'line-clamp-4' : 'line-clamp-2')} data-preview>{preview}</p> : null}
      <div className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.78rem] text-fg-3', layout === 'grid' ? 'mt-auto pt-3' : 'mt-2')}>
        {showScope ? (
          <span className={cx('inline-flex items-center gap-1', item.scope === 'work' ? 'text-work' : 'text-personal')}>
            <span className={cx('size-1.5 rounded-full', item.scope === 'work' ? 'bg-work' : 'bg-personal')} aria-hidden />
            {SCOPE_LABELS[item.scope]}
          </span>
        ) : null}
        {project ? <ProjectChip project={project} className="max-w-[14rem]" /> : null}
        {tags.length ? <span className="min-w-0 truncate">{tags.map((t) => `#${t}`).join(' ')}</span> : null}
        {item.tags.length > tags.length ? <span>+{item.tags.length - tags.length}</span> : null}
      </div>
    </article>
  );
}

export function KnowledgeList({ items, layout = 'list', showProject = true, showScope = true }: { items: Item[]; layout?: CardLayout; showProject?: boolean; showScope?: boolean }) {
  return (
    <div className={layout === 'grid' ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3' : 'flex flex-col gap-2'} data-layout={layout}>
      {items.map((i) => (
        <KnowledgeCard key={i.id} item={i} layout={layout} showProject={showProject} showScope={showScope} />
      ))}
    </div>
  );
}

/** "Mostrando X de Y" + Cargar más. */
export function LoadMoreFooter({ shown, total, hasMore, loading, onMore }: { shown: number; total: number; hasMore: boolean; loading: boolean; onMore: () => void }) {
  if (!total) return null;
  return (
    <div className="mt-1 flex items-center justify-between gap-3 text-[0.8rem] text-fg-3">
      <span data-testid="showing" className="tabular-nums">
        Mostrando {shown} de {total}
      </span>
      {hasMore ? (
        <Button size="sm" onClick={onMore} disabled={loading} data-testid="load-more">
          {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          Cargar más
        </Button>
      ) : null}
    </div>
  );
}
