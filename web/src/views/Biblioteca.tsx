import { useDates } from '../components/Dates';
// Vista Memoria (#biblioteca): explorador de Notas, Docs e Ideas con filtros, nube de etiquetas, orden,
// lista/grilla y paginación real ("Cargar más").
import { BookOpen, LayoutGrid, List, Plus, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BulkBar, SelectToggle } from '../components/BulkBar';
import { KnowledgeList, LoadMoreFooter, type CardLayout } from '../components/KnowledgeCard';
import { Button, Empty, ErrorBox, Loading, Pill, Segmented } from '../components/ui';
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
      {dates.controls}
      <div className="flex flex-wrap items-center gap-2">
        <div className="scroll-x" role="group" aria-label="Tipo">
          {KIND_PILLS.map(([k, label]) => (
            <Pill key={k || 'all'} active={kind === k} onClick={() => setKind(k)}>
              {label}
            </Pill>
          ))}
        </div>
        <span className="flex-1" />
        <SelectToggle selection={selection} visibleIds={visibleIds} />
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
        <Button size="sm" variant="primary" icon={Plus} onClick={() => openCreateModal({ kind: 'note', ...(projectId && projectId !== 'none' ? { projectId } : {}) })}>
          Nueva nota
        </Button>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-3" aria-hidden />
          <input
            type="search"
            className="input h-9 pl-8"
            placeholder="Filtrar por título o resumen…"
            aria-label="Filtrar por título o resumen"
            maxLength={200}
            autoComplete="off"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="flex gap-2">
          <select
            className="input h-9 min-w-0 flex-1 py-0 text-[0.85rem] sm:w-48 sm:flex-none"
            aria-label="Proyecto"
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
          <select className="input h-9 w-auto py-0 text-[0.85rem]" aria-label="Orden" value={sort} onChange={(e) => setSort(e.target.value as LibrarySort)}>
            {SORTS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {tags.length || tag ? (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Etiquetas" data-testid="tag-cloud">
          {shownTags.map((t) => (
            <button
              key={t.value}
              type="button"
              aria-pressed={tag.toLowerCase() === t.value.toLowerCase()}
              onClick={() => setTag(tag.toLowerCase() === t.value.toLowerCase() ? '' : t.value)}
              className={
                tag.toLowerCase() === t.value.toLowerCase()
                  ? 'inline-flex h-7 items-center gap-1 rounded-full border border-accent/40 bg-accent/12 px-2.5 text-[0.78rem] font-medium text-accent'
                  : 'inline-flex h-7 items-center gap-1 rounded-full border border-line px-2.5 text-[0.78rem] text-fg-2 transition-colors hover:border-line-strong hover:text-fg'
              }
            >
              #{t.value}
              <span className="text-fg-3 tabular-nums">{t.count}</span>
            </button>
          ))}
          {tags.length > TAGS_COLLAPSED ? (
            <button type="button" className="h-7 px-1.5 text-[0.78rem] font-medium text-fg-3 hover:text-fg" onClick={() => setAllTags((v) => !v)}>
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

      {filtered ? (
        <div>
          <Button size="sm" variant="ghost" icon={X} onClick={clear} data-testid="clear-filters">
            Limpiar filtros
          </Button>
        </div>
      ) : null}

      {paged.error && !paged.items ? <ErrorBox>{paged.error.message}</ErrorBox> : null}
      {!paged.items && paged.loading ? <Loading /> : null}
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
