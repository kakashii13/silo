// Vista Memoria (#biblioteca): explorador de Notas, Docs e Ideas con filtros, nube de etiquetas, orden,
// lista/grilla y paginación real ("Cargar más").
import { BookOpen, LayoutGrid, List, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BulkBar, SelectToggle } from '../components/BulkBar';
import { useDates } from '../components/Dates';
import { ClearFilters, SearchField, useFilterPanel } from '../components/Filters';
import { KnowledgeList, LoadMoreFooter, type CardLayout } from '../components/KnowledgeCard';
import { PagedState } from '../components/LoadState';
import { Button, cx, Empty, Field, Pill, Segmented } from '../components/ui';
import { api, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { usePagedItems } from '../lib/paged';
import { SelectionContext, useSelection } from '../lib/selection';
import { storage } from '../lib/storage';
import type { Facets, ItemSort, Kind } from '../lib/types';

type KindFilter = '' | Extract<Kind, 'note' | 'doc' | 'idea'>;
type LibrarySort = Extract<ItemSort, 'recent' | 'updated' | 'title'>;

const KIND_PILLS: Array<[KindFilter, string]> = [
  ['', 'Todos'],
  ['note', 'Notas'],
  ['doc', 'Docs'],
  ['idea', 'Ideas'],
];
const SORTS: Array<[LibrarySort, string]> = [
  ['recent', 'Recientes'],
  ['updated', 'Actualizados'],
  ['title', 'Título A–Z'],
];
const PAGE = 30;
const TAGS_COLLAPSED = 14;

// Filtros que sobreviven al cambiar de vista (no a recargar).
const prefs: { kind: KindFilter; projectId: string; sort: LibrarySort; tag: string; q: string } = { kind: '', projectId: '', sort: 'recent', tag: '', q: '' };

function readLayout(): CardLayout {
  return storage.get('silo.library.layout', 'list') === 'grid' ? 'grid' : 'list';
}

/** Debounce simple para el filtro de texto. */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function Biblioteca({ presetProjectId, presetNonce }: { presetProjectId?: string | undefined; presetNonce?: unknown }) {
  const { scope, scopeParam, projects, version, openCreateModal } = useApp();
  const [kind, setKindState] = useState<KindFilter>(prefs.kind);
  const [projectId, setProjectIdState] = useState(presetProjectId ?? prefs.projectId);
  const [sort, setSortState] = useState<LibrarySort>(prefs.sort);
  const [tag, setTagState] = useState(prefs.tag);
  const [q, setQState] = useState(prefs.q);
  const [layout, setLayoutState] = useState<CardLayout>(readLayout);
  const [allTags, setAllTags] = useState(false);
  const qDebounced = useDebounced(q.trim(), 250);
  const selection = useSelection();

  const setKind = (v: KindFilter) => setKindState((prefs.kind = v));
  const setProjectId = (v: string) => setProjectIdState((prefs.projectId = v));
  const setSort = (v: LibrarySort) => setSortState((prefs.sort = v));
  const setTag = (v: string) => setTagState((prefs.tag = v));
  const setQ = (v: string) => setQState((prefs.q = v));
  const setLayout = (v: CardLayout) => {
    storage.set('silo.library.layout', v);
    setLayoutState(v);
  };

  // Filtro inicial desde el hash (#biblioteca?proyecto=none), p. ej. el enlace "Sin proyecto" del sidebar.
  useEffect(() => {
    if (presetProjectId) setProjectIdState((prefs.projectId = presetProjectId));
  }, [presetProjectId, presetNonce]);

  const kinds = kind || 'note,doc,idea';
  const dates = useDates('created_at');
  const paged = usePagedItems({ ...dates.params, view: 'biblioteca', scope: scopeParam, kinds, projectId, sort, tag, q: qDebounced }, PAGE);
  const facets = useAsync(() => api<Facets>(`/facets${qs({ kinds, scope: scopeParam, projectId })}`), [kinds, scopeParam, projectId, version]);

  const visibleProjects = projects.filter((p) => scope === 'all' || p.scope === scope);
  const tags = facets.data?.tags ?? [];
  const shownTags = allTags ? tags : tags.slice(0, TAGS_COLLAPSED);
  const filtered = Boolean(dates.active || kind || projectId || tag || q.trim());
  const filters = useFilterPanel([dates.active, projectId].filter(Boolean).length);
  const visibleIds = paged.items?.map((i) => i.id) ?? [];
  const clear = () => {
    dates.reset();
    setKind('');
    setProjectId('');
    setTag('');
    setQ('');
    if (location.hash !== '#biblioteca') history.replaceState(null, '', '#biblioteca');
  };

  return (
    <SelectionContext.Provider value={selection}>
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="scroll-x max-w-full" role="group" aria-label="Tipo">
          {KIND_PILLS.map(([k, label]) => (
            <Pill key={k || 'all'} active={kind === k} onClick={() => setKind(k)}>
              {label}
            </Pill>
          ))}
        </div>
        <span className="flex-1" />
        <SelectToggle selection={selection} visibleIds={visibleIds} />
        <Button size="sm" variant="primary" icon={Plus} onClick={() => openCreateModal({ kind: 'note', ...(projectId && projectId !== 'none' ? { projectId } : {}) })}>
          Nueva nota
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SearchField className="flex-1 basis-full sm:basis-40" value={q} onChange={setQ} label="Filtrar por título o resumen" placeholder="Filtrar por título o resumen…" />
        <select className="input w-auto" aria-label="Orden" value={sort} onChange={(e) => setSort(e.target.value as LibrarySort)}>
          {SORTS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <Segmented<CardLayout>
          label="Vista"
          size="sm"
          value={layout}
          onChange={setLayout}
          options={[
            { value: 'list', label: <><List className="size-3.5" aria-hidden /><span className="sr-only">Lista</span></>, title: 'Lista' },
            { value: 'grid', label: <><LayoutGrid className="size-3.5" aria-hidden /><span className="sr-only">Grilla de tarjetas</span></>, title: 'Grilla de tarjetas' },
          ]}
        />
        {filters.button}
        {filtered ? <ClearFilters onClick={clear} /> : null}
      </div>
      {filters.panel(
        <>
          {dates.controls}
          <Field label="Proyecto">
            <select
              className="input"
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value);
                if (location.hash !== '#biblioteca') history.replaceState(null, '', '#biblioteca');
              }}
            >
              <option value="">Todos los proyectos</option>
              <option value="none">Sin proyecto</option>
              {visibleProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        </>,
      )}

      {tags.length || tag ? (
        <div role="group" className={cx('items-center gap-1.5', allTags ? 'flex flex-wrap' : 'scroll-x')} aria-label="Etiquetas" data-testid="tag-cloud">
          {shownTags.map((t) => (
            <Pill key={t.value} active={tag.toLowerCase() === t.value.toLowerCase()} onClick={() => setTag(tag.toLowerCase() === t.value.toLowerCase() ? '' : t.value)}>
              #{t.value}
              <span className="tabular-nums opacity-75">{t.count}</span>
            </Pill>
          ))}
          {tags.length > TAGS_COLLAPSED ? (
            <button type="button" aria-expanded={allTags} className="min-h-9 shrink-0 px-2 text-[0.8rem] font-medium text-fg-2 hover:text-fg" onClick={() => setAllTags((v) => !v)}>
              {allTags ? 'Ver menos' : `+${tags.length - TAGS_COLLAPSED} más`}
            </button>
          ) : null}
          {tag && !tags.some((t) => t.value.toLowerCase() === tag.toLowerCase()) ? (
            <Pill active onClick={() => setTag('')}>
              #{tag}
            </Pill>
          ) : null}
        </div>
      ) : null}

      <PagedState paged={paged} />
      {paged.items && !paged.items.length ? (
        <Empty icon={BookOpen} title={filtered ? 'Nada coincide con estos filtros' : 'Tu memoria está vacía'}>
          {filtered ? 'Probá con otros filtros o limpialos.' : 'Las notas, docs e ideas que captures aparecen acá.'}
        </Empty>
      ) : null}
      {paged.items?.length ? <KnowledgeList items={paged.items} layout={layout} showScope={scope === 'all'} /> : null}
      <LoadMoreFooter shown={paged.items?.length ?? 0} total={paged.total} hasMore={paged.hasMore} loading={paged.loadingMore} onMore={paged.loadMore} />
      <BulkBar selection={selection} visibleIds={visibleIds} />
    </div>
    </SelectionContext.Provider>
  );
}
