// Hub por proyecto (#proyecto/:slug): encabezado con edición inline, y pestañas
// Tareas · Notas y Docs · Todos · Mapa (cargado de forma diferida y fijo en el proyecto).
import { Archive, BookOpen, FolderX, ListChecks, Pencil, Plus, RotateCcw, Rows3 } from 'lucide-react';
import { lazy, Suspense, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { BulkBar, SelectToggle } from '../components/BulkBar';
import { useDates } from '../components/Dates';
import { ClearFilters, useFilterPanel } from '../components/Filters';
import { ItemCard, ItemList } from '../components/ItemCard';
import { KnowledgeCard, KnowledgeList, LoadMoreFooter } from '../components/KnowledgeCard';
import { LoadError, PagedState } from '../components/LoadState';
import { SiloAskButton } from '../components/SiloPanel';
import { useToast } from '../components/Toast';
import { Badge, Button, cx, Empty, Field, Loading, PageHeader, Pill, Segmented } from '../components/ui';
import { api, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { projectNotesContext, projectTasksContext, type LoadedItems } from '../lib/contextos';
import { SCOPE_LABELS, splitList, truncate } from '../lib/format';
import { usePagedItems, type PagedItems } from '../lib/paged';
import { go } from '../lib/router';
import { SelectionContext, useSelection, type Selection } from '../lib/selection';
import { useSiloContext } from '../lib/silo';
import type { Facets, Kind, Project, ProjectsResponse, Scope } from '../lib/types';

const KnowledgeGraph = lazy(() => import('../components/KnowledgeGraph'));

type Tab = 'tareas' | 'notas' | 'todos' | 'mapa';
const TABS: Array<[Tab, string]> = [
  ['tareas', 'Tareas'],
  ['notas', 'Notas y Docs'],
  ['todos', 'Todos'],
  ['mapa', 'Mapa'],
];
const prefs: { tab: Tab } = { tab: 'tareas' };

export function Proyecto({ slug }: { slug: string }) {
  const { projects, projectsLoaded, version } = useApp();
  const active = projects.find((p) => p.slug === slug) ?? null;
  // Si no está entre los activos, puede estar archivado: lo buscamos con includeInactive.
  const fallback = useAsync(
    () =>
      active || !projectsLoaded
        ? Promise.resolve(null)
        : api<ProjectsResponse>('/projects?includeInactive=true&withCounts=true').then((r) => r.projects.find((p) => p.slug === slug) ?? null),
    [slug, Boolean(active), projectsLoaded, version],
  );
  const project = active ?? (fallback.data?.slug === slug ? fallback.data : null);

  useEffect(() => {
    if (project) document.title = `${project.name} · Silo`;
  }, [project]);

  if (!project) {
    if (!projectsLoaded || fallback.loading) return <Loading />;
    if (fallback.error) return <LoadError message={`No se pudo cargar el proyecto: ${fallback.error.message}.`} onRetry={fallback.reload} />;
    return (
      <Empty icon={FolderX} title="No encontramos ese proyecto">
        <p>Puede que se haya renombrado o que el enlace esté mal.</p>
        <div className="mt-4 flex justify-center gap-2">
          <Button size="sm" onClick={() => go('#hoy')}>
            Ir a Hoy
          </Button>
          <Button size="sm" onClick={() => go('#tareas')}>
            Ver Tareas
          </Button>
        </div>
      </Empty>
    );
  }
  return <ProjectHub key={project.id} project={project} inTopBar={Boolean(active)} />;
}

/** `inTopBar`: la barra superior ya muestra el nombre (solo de proyectos activos), así que en escritorio no se repite. */
function ProjectHub({ project, inTopBar }: { project: Project; inTopBar: boolean }) {
  const { openCreateModal } = useApp();
  const [tab, setTabState] = useState<Tab>(prefs.tab);
  const [editing, setEditing] = useState(false);
  const setTab = (t: Tab) => setTabState((prefs.tab = t));
  const countOf: Partial<Record<Tab, number | undefined>> = { tareas: project.counts?.openTasks, notas: project.counts?.knowledge };
  const create = (kind?: Kind) => openCreateModal({ projectId: project.id, scope: project.scope, ...(kind ? { kind } : {}) });
  const onTabKey = (e: KeyboardEvent) => {
    const at = TABS.findIndex(([t]) => t === tab);
    const to = e.key === 'ArrowRight' ? (at + 1) % TABS.length : e.key === 'ArrowLeft' ? (at + TABS.length - 1) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
    const next = TABS[to]?.[0];
    if (!next) return;
    e.preventDefault();
    setTab(next);
    document.getElementById(`proyecto-tab-${next}`)?.focus();
  };

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-3" data-testid="project-header">
        <PageHeader
          className="!mb-0"
          eyebrow={`${SCOPE_LABELS[project.scope]} / Proyectos`}
          title={<span className={inTopBar ? 'md:sr-only' : undefined}>{project.name}</span>}
          description={project.description ? <p className="max-w-2xl leading-relaxed text-fg-2">{project.description}</p> : undefined}
          actions={
            <>
              <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
                Editar
              </Button>
              <Button size="sm" variant="primary" icon={Plus} onClick={() => create(tab === 'notas' ? 'note' : tab === 'tareas' ? 'task' : undefined)}>
                {tab === 'notas' ? 'Nueva nota' : tab === 'tareas' ? 'Nueva tarea' : 'Nuevo'}
              </Button>
            </>
          }
        />
        {!project.is_active || project.aliases.length ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {!project.is_active ? <Badge tone="warn">Archivado</Badge> : null}
            {project.aliases.map((a) => (
              <Badge key={a} title="Alias">
                {a}
              </Badge>
            ))}
          </div>
        ) : null}
        {editing ? <ProjectEditInline project={project} onDone={() => setEditing(false)} /> : null}
      </header>

      <div role="tablist" aria-label="Secciones del proyecto" className="scroll-x border-b border-line" onKeyDown={onTabKey}>
        {TABS.map(([t, label]) => (
          <button
            key={t}
            id={`proyecto-tab-${t}`}
            type="button"
            role="tab"
            aria-selected={tab === t}
            aria-controls="proyecto-panel"
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            className={cx(
              'inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[0.88rem] font-medium transition-colors focus-visible:-outline-offset-2',
              tab === t ? 'border-accent text-fg' : 'border-transparent text-fg-3 hover:text-fg',
            )}
          >
            {label}
            {countOf[t] === undefined ? null : <span className="silo-count">{countOf[t]}</span>}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="proyecto-panel" aria-labelledby={`proyecto-tab-${tab}`}>
        {tab === 'tareas' ? <TasksTab project={project} /> : null}
        {tab === 'notas' ? <NotesTab project={project} /> : null}
        {tab === 'todos' ? <AllTab project={project} /> : null}
        {tab === 'mapa' ? (
          <div className="h-[calc(100dvh-22rem)] min-h-[420px]">
            <Suspense fallback={<Loading label="Cargando mapa…" />}>
              <KnowledgeGraph scope="" lockedProjectId={project.id} />
            </Suspense>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Envuelve una pestaña con selección múltiple + barra de acciones en lote. */
function Selectable({ selection, visibleIds, children }: { selection: Selection; visibleIds: string[]; children: ReactNode }) {
  return (
    <SelectionContext.Provider value={selection}>
      <div className="flex flex-col gap-4">{children}</div>
      <BulkBar selection={selection} visibleIds={visibleIds} />
    </SelectionContext.Provider>
  );
}

/** Lo que se puede usar como contexto: solo si corresponde al filtro pedido y no quedó viejo por un error. */
function loadedOf(paged: PagedItems, filterKey: string, filtered: boolean): LoadedItems | null {
  return paged.current && !paged.error && paged.items ? { items: paged.items, total: paged.total, hasMore: paged.hasMore, filterKey, filtered } : null;
}

const More = ({ paged }: { paged: PagedItems }) => <LoadMoreFooter shown={paged.items?.length ?? 0} total={paged.total} hasMore={paged.hasMore} loading={paged.loadingMore} onMore={paged.loadMore} />;

function TasksTab({ project }: { project: Project }) {
  const { scope } = useApp();
  const [done, setDone] = useState(false);
  const dates = useDates('due_at');
  const filters = useFilterPanel(dates.active ? 1 : 0);
  const paged = usePagedItems({ ...dates.params, view: 'tareas', projectId: project.id, status: done ? 'done' : '' }, 50);
  const selection = useSelection();
  const visibleIds = paged.items?.map((i) => i.id) ?? [];
  const loaded = done ? null : loadedOf(paged, dates.key, dates.active);
  const { ask } = useSiloContext(loaded ? projectTasksContext(project, loaded) : null);
  const canAsk = Boolean(loaded?.items.length) && (scope === 'all' || scope === project.scope);
  return (
    <Selectable selection={selection} visibleIds={visibleIds}>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<'open' | 'done'>
          label="Estado"
          size="sm"
          value={done ? 'done' : 'open'}
          onChange={(v) => setDone(v === 'done')}
          options={[
            { value: 'open', label: 'Abiertas' },
            { value: 'done', label: 'Hechas' },
          ]}
        />
        <span className="flex-1" />
        <SelectToggle selection={selection} visibleIds={visibleIds} />
        {filters.button}
        {dates.active ? <ClearFilters onClick={dates.reset} /> : null}
      </div>
      {filters.panel(dates.controls)}
      <PagedState paged={paged} />
      {paged.items && !paged.items.length ? (
        <Empty icon={ListChecks} title={dates.active ? 'Nada coincide con estas fechas' : done ? 'Todavía no hay tareas hechas' : 'Sin tareas abiertas en este proyecto'} />
      ) : null}
      {paged.items?.length ? <ItemList items={paged.items} snooze={!done} showProject={false} showScope={paged.items.some((i) => i.scope !== project.scope)} /> : null}
      <More paged={paged} />
      {canAsk ? (
        <div>
          <SiloAskButton onAsk={() => ask('vencidas')}>¿Qué tareas están vencidas?</SiloAskButton>
        </div>
      ) : null}
    </Selectable>
  );
}

function NotesTab({ project }: { project: Project }) {
  const { version } = useApp();
  const [kind, setKind] = useState<'' | 'note' | 'doc' | 'idea'>('');
  const [tag, setTag] = useState('');
  const kinds = kind || 'note,doc,idea';
  const dates = useDates('created_at');
  const filters = useFilterPanel([dates.active, tag].filter(Boolean).length);
  const paged = usePagedItems({ ...dates.params, view: 'biblioteca', projectId: project.id, kinds, tag }, 30);
  const facets = useAsync(() => api<Facets>(`/facets${qs({ kinds, projectId: project.id })}`), [kinds, project.id, version]);
  const tags = facets.data?.tags ?? [];
  const selection = useSelection();
  const visibleIds = paged.items?.map((i) => i.id) ?? [];
  const filtered = Boolean(dates.active || tag || kind);
  const loaded = loadedOf(paged, JSON.stringify([dates.key, kind, tag]), filtered);
  useSiloContext(loaded ? projectNotesContext(project, loaded) : null);
  return (
    <Selectable selection={selection} visibleIds={visibleIds}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="scroll-x max-w-full" role="group" aria-label="Tipo">
          {(
            [
              ['', 'Todos'],
              ['note', 'Notas'],
              ['doc', 'Docs'],
              ['idea', 'Ideas'],
            ] as const
          ).map(([k, label]) => (
            <Pill key={k || 'all'} active={kind === k} onClick={() => setKind(k)}>
              {label}
            </Pill>
          ))}
        </div>
        <span className="flex-1" />
        <SelectToggle selection={selection} visibleIds={visibleIds} />
        {filters.button}
        {dates.active || tag ? (
          <ClearFilters
            onClick={() => {
              dates.reset();
              setTag('');
            }}
          />
        ) : null}
      </div>
      {filters.panel(
        <>
          {dates.controls}
          {tags.length || tag ? (
            <Field label="Etiqueta">
              <select className="input" value={tag} onChange={(e) => setTag(e.target.value)}>
                <option value="">Todas las etiquetas</option>
                {tag && !tags.some((t) => t.value === tag) ? <option value={tag}>#{tag}</option> : null}
                {tags.map((t) => (
                  <option key={t.value} value={t.value}>
                    #{t.value} ({t.count})
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
        </>,
      )}
      <PagedState paged={paged} />
      {paged.items && !paged.items.length ? <Empty icon={BookOpen} title={filtered ? 'Nada coincide con estos filtros' : 'Sin notas ni docs en este proyecto'} /> : null}
      {paged.items?.length ? <KnowledgeList items={paged.items} showProject={false} showScope={paged.items.some((i) => i.scope !== project.scope)} /> : null}
      <More paged={paged} />
    </Selectable>
  );
}

function AllTab({ project }: { project: Project }) {
  const [sort, setSort] = useState<'recent' | 'updated'>('recent');
  const dates = useDates('created_at');
  const filters = useFilterPanel(dates.active ? 1 : 0);
  const paged = usePagedItems({ ...dates.params, view: 'recientes', projectId: project.id, sort }, 30);
  const selection = useSelection();
  const visibleIds = paged.items?.map((i) => i.id) ?? [];
  const showScope = paged.items?.some((i) => i.scope !== project.scope) ?? false;
  return (
    <Selectable selection={selection} visibleIds={visibleIds}>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<'recent' | 'updated'>
          label="Orden"
          size="sm"
          value={sort}
          onChange={setSort}
          options={[
            { value: 'recent', label: 'Recientes' },
            { value: 'updated', label: 'Actualizados' },
          ]}
        />
        <span className="flex-1" />
        <SelectToggle selection={selection} visibleIds={visibleIds} />
        {filters.button}
        {dates.active ? <ClearFilters onClick={dates.reset} /> : null}
      </div>
      {filters.panel(dates.controls)}
      <PagedState paged={paged} />
      {paged.items && !paged.items.length ? <Empty icon={Rows3} title={dates.active ? 'Nada coincide con estas fechas' : 'Este proyecto todavía no tiene actividad'} /> : null}
      {paged.items?.length ? (
        <ul className="silo-list">
          {paged.items.map((i) => (
            <li key={i.id}>
              {i.kind === 'task' || i.kind === 'reminder' ? <ItemCard item={i} showProject={false} showScope={showScope} /> : <KnowledgeCard item={i} showProject={false} showScope={showScope} />}
            </li>
          ))}
        </ul>
      ) : null}
      <More paged={paged} />
    </Selectable>
  );
}

function ProjectEditInline({ project, onDone }: { project: Project; onDone: () => void }) {
  const { reloadProjects, bump } = useApp();
  const { toast, toastError } = useToast();
  const [name, setName] = useState(project.name);
  const [scope, setScope] = useState<Scope>(project.scope);
  const [description, setDescription] = useState(project.description ?? '');
  const [aliases, setAliases] = useState(project.aliases.join(', '));
  const [busy, setBusy] = useState(false);

  const patch = async (body: Record<string, unknown>, message: string) => {
    setBusy(true);
    try {
      await api(`/projects/${encodeURIComponent(project.id)}`, { method: 'PATCH', body });
      await reloadProjects();
      bump();
      toast(message);
      onDone();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="silo-card flex flex-col gap-3 rounded-2xl p-4"
      data-testid="project-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void patch({ name, scope, description: description.trim() || null, aliases: splitList(aliases) }, 'Proyecto actualizado');
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_10rem]">
        <Field label="Nombre">
          <input className="input" value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Ámbito">
          <select className="input" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
            <option value="work">Trabajo</option>
            <option value="personal">Personal</option>
          </select>
        </Field>
      </div>
      <Field label="Descripción">
        <textarea className="input" rows={2} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="Alias (separados por coma)">
        <input className="input" value={aliases} onChange={(e) => setAliases(e.target.value)} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {project.is_active ? (
          <Button size="sm" variant="danger" icon={Archive} disabled={busy} onClick={() => void patch({ is_active: false }, `“${truncate(project.name, 40)}” archivado`)}>
            Archivar
          </Button>
        ) : (
          <Button size="sm" icon={RotateCcw} disabled={busy} onClick={() => void patch({ is_active: true }, `“${truncate(project.name, 40)}” reactivado`)}>
            Reactivar
          </Button>
        )}
        <span className="flex-1" />
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancelar
        </Button>
        <Button size="sm" type="submit" variant="primary" loading={busy}>
          Guardar
        </Button>
      </div>
    </form>
  );
}
