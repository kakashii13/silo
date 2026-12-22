// Notas, Docs e Ideas (Biblioteca y Hub de proyecto) como fila o tarjeta: preview limpio, sin Markdown crudo.
import { FolderClosed, Loader2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { formatDay, KIND_LABELS, SCOPE_LABELS } from '../lib/format';
import { plainPreview } from '../lib/markdown';
import { openItem, openProject } from '../lib/router';
import { useSelectionContext } from '../lib/selection';
import type { Item, Kind, Project } from '../lib/types';
import { Badge, Button, cx, IconTile, KIND_ICONS, SelectBox, type Tone } from './ui';

export type CardLayout = 'list' | 'grid';

const KIND_TONES: Record<Kind, Tone> = { task: 'accent', reminder: 'accent', idea: 'amber', note: 'violet', doc: 'accent' };
const KIND_TEXT: Record<Kind, string> = { task: 'text-accent', reminder: 'text-accent', idea: 'text-amber', note: 'text-violet', doc: 'text-accent' };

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
      className={cx(
        'inline-flex min-w-0 items-center gap-1 rounded-md px-1 -mx-1 text-fg-3 transition-colors hover:bg-hover hover:text-fg max-md:-mx-2 max-md:-my-3 max-md:min-h-11 max-md:px-2 [@media(pointer:coarse)]:-mx-2 [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:px-2',
        className,
      )}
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

  const grid = layout === 'grid';
  const selectBox = selecting ? <SelectBox checked={selected} label={item.title} onToggle={() => selection?.toggle(item.id)} /> : null;
  const badges = (
    <>
      {item.status === 'needs_review' ? <Badge tone="warn">Revisar</Badge> : null}
      {item.status === 'done' ? <Badge tone="ok">Hecho</Badge> : null}
    </>
  );
  const day = (
    <time dateTime={item.updated_at || item.created_at} className="shrink-0 text-[0.75rem] text-fg-3 tabular-nums" title={`Actualizado ${new Date(item.updated_at).toLocaleString('es-AR')}`}>
      {formatDay(item.updated_at || item.created_at)}
    </time>
  );
  const body = (
    <>
      <h3 className="min-w-0 leading-snug font-semibold break-words text-fg">{item.title}</h3>
      {preview ? <p className={cx('mt-0.5 text-[0.86rem] leading-relaxed text-fg-2', grid ? 'line-clamp-4' : 'line-clamp-2')} data-preview>{preview}</p> : null}
      <div className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.78rem] text-fg-3', grid ? 'mt-auto pt-3' : 'mt-1')}>
        {grid ? null : <span>{KIND_LABELS[item.kind]}</span>}
        {grid ? null : badges}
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
    </>
  );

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
        'group min-w-0 cursor-pointer',
        grid ? 'silo-card flex h-full flex-col rounded-2xl p-4' : 'flex items-start gap-3 rounded-[9px] py-3 transition-colors hover:bg-hover md:px-1.5',
        selected && (grid ? 'border-accent bg-wash' : 'bg-wash max-md:px-1.5'),
      )}
    >
      {grid ? (
        <>
          <div className="mb-1.5 flex items-center gap-2 text-[0.75rem] font-medium text-fg-3">
            {selectBox}
            <KindIcon className={cx('size-3.5', KIND_TEXT[item.kind])} aria-hidden />
            {KIND_LABELS[item.kind]}
            {badges}
            <span className="ml-auto">{day}</span>
          </div>
          {body}
        </>
      ) : (
        <>
          {selectBox ?? <IconTile icon={KindIcon} tone={KIND_TONES[item.kind]} />}
          <div className="min-w-0 flex-1">{body}</div>
          {day}
        </>
      )}
    </article>
  );
}

export function KnowledgeList({ items, layout = 'list', showProject = true, showScope = true }: { items: Item[]; layout?: CardLayout; showProject?: boolean; showScope?: boolean }) {
  return (
    <ul className={layout === 'grid' ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3' : 'silo-list'} data-layout={layout}>
      {items.map((i) => (
        <li key={i.id} className="min-w-0">
          <KnowledgeCard item={i} layout={layout} showProject={showProject} showScope={showScope} />
        </li>
      ))}
    </ul>
  );
}

/** "Mostrando X de Y" + Cargar más. */
export function LoadMoreFooter({ shown, total, hasMore, loading, onMore }: { shown: number; total: number; hasMore: boolean; loading: boolean; onMore: () => void }) {
  if (!total) return null;
  return (
    <div className="mt-1 flex min-h-9 items-center justify-between gap-3 text-[0.8rem] text-fg-3">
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
