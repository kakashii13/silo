import { useDates } from '../components/Dates';
// Hub por proyecto (#proyecto/:slug): encabezado editorial con conteos y edición inline, y pestañas
// Tareas · Notas y Docs · Todos · Mapa (cargado de forma diferida y fijo en el proyecto).
import { Archive, BookOpen, FolderX, ListChecks, Pencil, Plus, RotateCcw, Rows3 } from 'lucide-react';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { BulkBar, SelectToggle } from '../components/BulkBar';
import { ItemCard } from '../components/ItemCard';
import { KnowledgeCard, KnowledgeList, LoadMoreFooter } from '../components/KnowledgeCard';
import { useToast } from '../components/Toast';
import { Badge, Button, cx, Empty, ErrorBox, Field, Loading, Pill, Segmented } from '../components/ui';
import { api, qs } from '../lib/api';
import { EMPTY_COUNTS, useApp, useAsync } from '../lib/app';
import { SCOPE_LABELS, splitList, truncate } from '../lib/format';
import { usePagedItems } from '../lib/paged';
import { go } from '../lib/router';
import { SelectionContext, useSelection, type Selection } from '../lib/selection';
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
    if (fallback.error) return <ErrorBox>{fallback.error.message}</ErrorBox>;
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
  return <ProjectHub key={project.id} project={project} />;
}

function ProjectHub({ project }: { project: Project }) {
  const { openCreateModal } = useApp();
  const [tab, setTabState] = useState<Tab>(prefs.tab);
  const [editing, setEditing] = useState(false);
  const setTab = (t: Tab) => setTabState((prefs.tab = t));
  const counts = project.counts ?? EMPTY_COUNTS;
  const create = (kind?: Kind) => openCreateModal({ projectId: project.id, scope: project.scope, ...(kind ? { kind } : {}) });

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-2.5" data-testid="project-header">
        <div className="flex items-start gap-3">
          <span className={cx('mt-3 size-2.5 shrink-0 rounded-full', project.scope === 'work' ? 'bg-work' : 'bg-personal')} title={SCOPE_LABELS[project.scope]} aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 className="text-[1.6rem] leading-tight font-semibold tracking-tight text-fg">{project.name}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.8rem] text-fg-3">
              <span>{SCOPE_LABELS[project.scope]}</span>
              {!project.is_active ? <Badge tone="warn">Archivado</Badge> : null}
              {project.aliases.map((a) => (
                <Badge key={a}>{a}</Badge>
              ))}
            </div>
          </div>
          <div className="flex shrink-0 gap-1.5">
            <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
              <span className="hidden sm:inline">Editar</span>
            </Button>
            <Button size="sm" variant="primary" icon={Plus} onClick={() => create(tab === 'notas' ? 'note' : tab === 'tareas' ? 'task' : undefined)}>
              Nuevo
            </Button>
          </div>
        </div>
        {project.description ? <p className="max-w-2xl text-[0.95rem] leading-relaxed text-fg-2">{project.description}</p> : null}
        <div className="flex flex-wrap gap-2 text-[0.8rem]" data-testid="project-counts">
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-fg-2">
            <ListChecks className="size-3.5 text-fg-3" aria-hidden />
            <b className="font-semibold text-fg tabular-nums">{counts.openTasks}</b> {counts.openTasks === 1 ? 'tarea abierta' : 'tareas abiertas'}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-fg-2">
            <BookOpen className="size-3.5 text-fg-3" aria-hidden />
            <b className="font-semibold text-fg tabular-nums">{counts.knowledge}</b> {counts.knowledge === 1 ? 'nota o doc' : 'notas y docs'}
          </span>
        </div>
        {editing ? <ProjectEditInline project={project} onDone={() => setEditing(false)} /> : null}
      </header>

      <div role="tablist" aria-label="Secciones del proyecto" className="scroll-x border-b border-line">
        {TABS.map(([t, label]) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cx(
              '-mb-px inline-flex h-10 shrink-0 items-center border-b-2 px-3 text-[0.88rem] font-medium transition-colors',
              tab === t ? 'border-accent text-fg' : 'border-transparent text-fg-3 hover:text-fg',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div role="tabpanel">
        {tab === 'tareas' ? <TasksTab project={project} onCreate={() => create('task')} /> : null}
        {tab === 'notas' ? <NotesTab project={project} onCreate={() => create('note')} /> : null}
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

function TabBar({ children, action, selection, visibleIds }: { children: ReactNode; action?: ReactNode; selection?: Selection; visibleIds?: string[] }) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {children}
      <span className="flex-1" />
      {selection ? <SelectToggle selection={selection} visibleIds={visibleIds ?? []} /> : null}
      {action}
    </div>
  );
}

/** Envuelve una pestaña con selección múltiple + barra de acciones en lote. */
function Selectable({ selection, visibleIds, children }: { selection: Selection; visibleIds: string[]; children: ReactNode }) {
  return (
    <SelectionContext.Provider value={selection}>
      {children}
      <BulkBar selection={selection} visibleIds={visibleIds} />
    </SelectionContext.Provider>
  );
}

function TasksTab({ project, onCreate }: { project: Project; onCreate: () => void }) {
  const [done, setDone] = useState(false);
  const dates = useDates('due_at');
  const paged = usePagedItems({ ...dates.params, view: 'tareas', projectId: project.id, status: done ? 'done' : '' }, 50);
  const selection = useSelection();
  const visibleIds = paged.items?.map((i) => i.id) ?? [];
  return (
    <Selectable selection={selection} visibleIds={visibleIds}>
      {dates.controls}
    <div className="flex flex-col gap-3">
      <TabBar
        selection={selection}
        visibleIds={visibleIds}
        action={
          <Button size="sm" icon={Plus} onClick={onCreate}>
            Nueva tarea
          </Button>
        }
      >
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
      </TabBar>
      {paged.error && !paged.items ? <ErrorBox>{paged.error.message}</ErrorBox> : null}
      {!paged.items && paged.loading ? <Loading /> : null}
      {paged.items && !paged.items.length ? <Empty icon={ListChecks} title={done ? 'Todavía no hay tareas hechas' : 'Sin tareas abiertas en este proyecto'} /> : null}
      <div className="flex flex-col gap-2">
        {paged.items?.map((i) => (
          <ItemCard key={i.id} item={i} snooze={!done} showProject={false} />
        ))}
      </div>
      <LoadMoreFooter shown={paged.items?.length ?? 0} total={paged.total} hasMore={paged.hasMore} loading={paged.loadingMore} onMore={paged.loadMore} />
    </div>
    </Selectable>
  );
}

function NotesTab({ project, onCreate }: { project: Project; onCreate: () => void }) {
  const { version } = useApp();
  const [kind, setKind] = useState<'' | 'note' | 'doc' | 'idea'>('');
  const [tag, setTag] = useState('');
  const kinds = kind || 'note,doc,idea';
  const dates = useDates('created_at');
  const paged = usePagedItems({ ...dates.params, view: 'biblioteca', projectId: project.id, kinds, tag }, 30);
  const facets = useAsync(() => api<Facets>(`/facets${qs({ kinds, projectId: project.id })}`), [kinds, project.id, version]);
  const tags = facets.data?.tags ?? [];
  const selection = useSelection();
  const visibleIds = paged.items?.map((i) => i.id) ?? [];
  return (
    <Selectable selection={selection} visibleIds={visibleIds}>
      {dates.controls}
    <div className="flex flex-col gap-3">
      <TabBar
        selection={selection}
        visibleIds={visibleIds}
        action={
          <Button size="sm" icon={Plus} onClick={onCreate}>
            Nueva nota
          </Button>
        }
      >
        <div className="scroll-x">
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
        {tags.length ? (
          <select className="input h-8 w-auto max-w-[12rem] py-0 text-[0.82rem]" aria-label="Etiqueta" value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">Todas las etiquetas</option>
            {tags.map((t) => (
              <option key={t.value} value={t.value}>
                #{t.value} ({t.count})
              </option>
            ))}
          </select>
        ) : null}
      </TabBar>
      {paged.error && !paged.items ? <ErrorBox>{paged.error.message}</ErrorBox> : null}
      {!paged.items && paged.loading ? <Loading /> : null}
      {paged.items && !paged.items.length ? <Empty icon={BookOpen} title="Sin notas ni docs en este proyecto" /> : null}
      {paged.items?.length ? <KnowledgeList items={paged.items} showProject={false} /> : null}
      <LoadMoreFooter shown={paged.items?.length ?? 0} total={paged.total} hasMore={paged.hasMore} loading={paged.loadingMore} onMore={paged.loadMore} />
    </div>
    </Selectable>
  );
}

function AllTab({ project }: { project: Project }) {
  const [sort, setSort] = useState<'recent' | 'updated'>('recent');
  const dates = useDates('created_at');
  const paged = usePagedItems({ ...dates.params, view: 'recientes', projectId: project.id, sort }, 30);
  const selection = useSelection();
  const visibleIds = paged.items?.map((i) => i.id) ?? [];
  return (
    <Selectable selection={selection} visibleIds={visibleIds}>
      {dates.controls}
    <div className="flex flex-col gap-3">
      <TabBar selection={selection} visibleIds={visibleIds}>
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
      </TabBar>
      {paged.error && !paged.items ? <ErrorBox>{paged.error.message}</ErrorBox> : null}
      {!paged.items && paged.loading ? <Loading /> : null}
      {paged.items && !paged.items.length ? <Empty icon={Rows3} title="Este proyecto todavía no tiene actividad" /> : null}
      <div className="flex flex-col gap-2">
        {paged.items?.map((i) =>
          i.kind === 'task' || i.kind === 'reminder' ? <ItemCard key={i.id} item={i} showProject={false} /> : <KnowledgeCard key={i.id} item={i} showProject={false} />,
        )}
      </div>
      <LoadMoreFooter shown={paged.items?.length ?? 0} total={paged.total} hasMore={paged.hasMore} loading={paged.loadingMore} onMore={paged.loadMore} />
    </div>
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
      className="mt-1 flex flex-col gap-3 rounded-xl border border-line bg-surface p-4"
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
