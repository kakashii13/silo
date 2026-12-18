import { useDates } from '../components/Dates';
// Vista Tareas (#tareas, alias #pendientes): abiertas / hechas, agrupaciones (prioridad, proyecto,
// fecha, estado), filtros combinables (proyecto, prioridad, persona, etiqueta, texto) y paginación.
import { ListChecks, PartyPopper, Plus, Search, Settings2, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { BulkBar, SelectToggle } from '../components/BulkBar';
import { ItemList } from '../components/ItemCard';
import { LoadMoreFooter } from '../components/KnowledgeCard';
import { Button, Empty, ErrorBox, Loading, Pill, SectionHead, Segmented } from '../components/ui';
import { api, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { dayDiff, itemDate, PRIORITY_LABELS } from '../lib/format';
import { usePagedItems } from '../lib/paged';
import { projectHref } from '../lib/router';
import { SelectionContext, useSelection } from '../lib/selection';
import type { Facets, Item, Priority, Project } from '../lib/types';

type GroupBy = 'none' | 'priority' | 'project' | 'date' | 'status';
const GROUPS: Array<[GroupBy, string]> = [
  ['none', 'Sin agrupar'],
  ['priority', 'Prioridad'],
  ['project', 'Proyecto'],
  ['date', 'Fecha'],
  ['status', 'Estado'],
];
const PAGE = 50;
/** Etiquetas de estado de trabajo (se agrupan en este orden; el resto va a "Otros"). */
const STATUS_TAGS: Array<[string, string]> = [
  ['en-proceso', 'En proceso'],
  ['estancado', 'Estancado'],
  ['testing', 'Testing'],
];

// Preferencias de la vista que sobreviven al cambiar de vista (no a recargar).
const prefs: { projectId: string; done: boolean; groupBy: GroupBy; priority: '' | Priority; person: string; tag: string; q: string } = {
  projectId: '',
  done: false,
  groupBy: 'none',
  priority: '',
  person: '',
  tag: '',
  q: '',
};

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

type Group = { key: string; title: string; items: Item[]; tone?: 'danger'; extra?: ReactNode };

function groupItems(items: Item[], by: GroupBy, projectById: (id: string | null) => Project | null): Group[] {
  if (by === 'priority') {
    return (['high', 'normal', 'low'] as const).map((p) => ({ key: p, title: PRIORITY_LABELS[p], items: items.filter((i) => i.priority === p), ...(p === 'high' ? { tone: 'danger' as const } : {}) }));
  }
  if (by === 'project') {
    const map = new Map<string, Group>();
    for (const i of items) {
      const project = projectById(i.project_id);
      const key = project?.id ?? 'none';
      if (!map.has(key)) {
        map.set(key, {
          key,
          title: project?.name ?? 'Sin proyecto',
          items: [],
          ...(project ? { extra: <a href={projectHref(project.slug)} className="text-[0.75rem] font-medium text-fg-3 hover:text-accent">Abrir</a> } : {}),
        });
      }
      map.get(key)!.items.push(i);
    }
    return [...map.values()].sort((a, b) => (a.key === 'none' ? 1 : b.key === 'none' ? -1 : a.title.localeCompare(b.title, 'es')));
  }
  if (by === 'date') {
    const now = Date.now();
    const buckets: Group[] = [
      { key: 'overdue', title: 'Vencidas', items: [], tone: 'danger' },
      { key: 'today', title: 'Hoy', items: [] },
      { key: 'next', title: 'Próximas', items: [] },
      { key: 'none', title: 'Sin fecha', items: [] },
    ];
    for (const i of items) {
      const d = itemDate(i);
      if (!d) buckets[3]!.items.push(i);
      else if (new Date(d).getTime() < now && i.status !== 'done') buckets[0]!.items.push(i);
      else if (dayDiff(new Date(d)) === 0) buckets[1]!.items.push(i);
      else if (dayDiff(new Date(d)) < 0) buckets[0]!.items.push(i);
      else buckets[2]!.items.push(i);
    }
    return buckets;
  }
  if (by === 'status') {
    const norm = (t: string) => t.toLowerCase().replace(/^#/, '').replace(/[\s_]+/g, '-');
    const groups: Group[] = [...STATUS_TAGS.map(([key, title]) => ({ key, title, items: [] as Item[] })), { key: 'otros', title: 'Otros', items: [] }];
    for (const i of items) {
      const tags = i.tags.map(norm);
      const idx = STATUS_TAGS.findIndex(([key]) => tags.includes(key));
      groups[idx === -1 ? groups.length - 1 : idx]!.items.push(i);
    }
    return groups;
  }
  return [{ key: 'all', title: '', items }];
}

export function Tareas() {
  const { scope, scopeParam, version, projects, projectById, openCreateModal, setProjectsManagerOpen } = useApp();
  const [projectId, setProjectIdState] = useState(prefs.projectId);
  const [done, setDoneState] = useState(prefs.done);
  const [groupBy, setGroupByState] = useState<GroupBy>(prefs.groupBy);
  const [priority, setPriorityState] = useState<'' | Priority>(prefs.priority);
  const [person, setPersonState] = useState(prefs.person);
  const [tag, setTagState] = useState(prefs.tag);
  const [q, setQState] = useState(prefs.q);
  const qDebounced = useDebounced(q.trim(), 250);
  const selection = useSelection();
  const setProjectId = (v: string) => setProjectIdState((prefs.projectId = v));
  const setDone = (v: boolean) => setDoneState((prefs.done = v));
  const setGroupBy = (v: GroupBy) => setGroupByState((prefs.groupBy = v));
  const setPriority = (v: '' | Priority) => setPriorityState((prefs.priority = v));
  const setPerson = (v: string) => setPersonState((prefs.person = v));
  const setTag = (v: string) => setTagState((prefs.tag = v));
  const setQ = (v: string) => setQState((prefs.q = v));

  // Si el proyecto filtrado se archivó, volvemos a "Todos".
  useEffect(() => {
    if (projectId && projectId !== 'none' && projects.length && !projects.some((p) => p.id === projectId)) setProjectId('');
  }, [projects, projectId]);

  const dates = useDates('due_at');
  const paged = usePagedItems(
    {
      ...dates.params, view: 'tareas',
      scope: scopeParam,
      projectId,
      status: done ? 'done' : '',
      priority,
      person,
      tag,
      q: qDebounced,
      sort: groupBy === 'priority' && !done ? 'priority' : '',
    },
    PAGE,
  );
  const facets = useAsync(
    () => api<Facets>(`/facets${qs({ kinds: 'task,reminder', scope: scopeParam, projectId, status: done ? 'done' : '' })}`),
    [scopeParam, projectId, done, version],
  );

  const visibleProjects = projects.filter((p) => scope === 'all' || p.scope === scope);
  const people = facets.data?.people ?? [];
  const tags = facets.data?.tags ?? [];
  const filtered = Boolean(dates.active || projectId || priority || person || tag || q.trim());
  const groups = paged.items ? groupItems(paged.items, groupBy, projectById).filter((g) => g.items.length) : [];
  const showScope = scope === 'all';
  const visibleIds = paged.items?.map((i) => i.id) ?? [];

  return (
    <SelectionContext.Provider value={selection}>
    <div className="flex flex-col gap-4">
      {dates.controls}
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<'open' | 'done'>
          label="Estado"
          value={done ? 'done' : 'open'}
          onChange={(v) => setDone(v === 'done')}
          options={[
            { value: 'open', label: 'Abiertas' },
            { value: 'done', label: 'Hechas recientes' },
          ]}
        />
        <label className="inline-flex items-center gap-1.5 text-[0.8rem] text-fg-3">
          <span className="hidden sm:inline">Agrupar por</span>
          <select className="input h-8 w-auto py-0 text-[0.82rem]" aria-label="Agrupar por" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
            {GROUPS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <span className="flex-1" />
        <SelectToggle selection={selection} visibleIds={visibleIds} />
        <Button size="sm" variant="ghost" icon={Settings2} onClick={() => setProjectsManagerOpen(true)} title="Gestionar proyectos">
          <span className="hidden sm:inline">Proyectos</span>
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={Plus}
          onClick={() => {
            const p = projectId && projectId !== 'none' ? projectById(projectId) : null;
            openCreateModal({ kind: 'task', ...(p ? { projectId: p.id, scope: p.scope } : {}) });
          }}
        >
          Nueva tarea
        </Button>
      </div>

      <div className="scroll-x" role="group" aria-label="Proyecto">
        <Pill active={projectId === ''} onClick={() => setProjectId('')}>
          Todos
        </Pill>
        <Pill active={projectId === 'none'} onClick={() => setProjectId('none')}>
          Sin proyecto
        </Pill>
        {visibleProjects.map((p) => (
          <Pill key={p.id} active={projectId === p.id} onClick={() => setProjectId(p.id)}>
            <span className={`size-1.5 rounded-full ${p.scope === 'work' ? 'bg-work' : 'bg-personal'}`} aria-hidden />
            {p.name}
          </Pill>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Segmented<'' | Priority>
          label="Prioridad"
          size="sm"
          value={priority}
          onChange={setPriority}
          options={[
            { value: '', label: 'Todas' },
            { value: 'high', label: 'Alta' },
            { value: 'normal', label: 'Normal' },
            { value: 'low', label: 'Baja' },
          ]}
        />
        <select className="input h-8 w-auto max-w-[11rem] py-0 text-[0.82rem]" aria-label="Persona" value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">Todas las personas</option>
          {person && !people.some((p) => p.value.toLowerCase() === person.toLowerCase()) ? <option value={person}>{person}</option> : null}
          {people.map((p) => (
            <option key={p.value} value={p.value}>
              {p.value} ({p.count})
            </option>
          ))}
        </select>
        <select className="input h-8 w-auto max-w-[11rem] py-0 text-[0.82rem]" aria-label="Etiqueta" value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">Todas las etiquetas</option>
          {tag && !tags.some((t) => t.value.toLowerCase() === tag.toLowerCase()) ? <option value={tag}>#{tag}</option> : null}
          {tags.map((t) => (
            <option key={t.value} value={t.value}>
              #{t.value} ({t.count})
            </option>
          ))}
        </select>
        <div className="relative min-w-[10rem] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-3" aria-hidden />
          <input type="search" className="input h-8 py-0 pl-8 text-[0.85rem]" placeholder="Filtrar…" aria-label="Filtrar tareas por texto" maxLength={200} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {filtered ? (
          <Button
            size="sm"
            variant="ghost"
            icon={X}
            onClick={() => {
              dates.reset();
              setProjectId('');
              setPriority('');
              setPerson('');
              setTag('');
              setQ('');
            }}
          >
            Limpiar
          </Button>
        ) : null}
      </div>

      {paged.error && !paged.items ? <ErrorBox>{paged.error.message}</ErrorBox> : null}
      {!paged.items && paged.loading ? <Loading /> : null}
      {paged.items && !paged.items.length ? (
        filtered ? (
          <Empty icon={ListChecks} title="Nada coincide con estos filtros" />
        ) : done ? (
          <Empty icon={ListChecks} title="Todavía no hay tareas hechas acá" />
        ) : (
          <Empty icon={PartyPopper} title="Nada pendiente. ¡Bien ahí!" />
        )
      ) : null}
      {groups.length ? (
        groupBy === 'none' ? (
          <ItemList items={groups[0]!.items} snooze={!done} showScope={showScope} />
        ) : (
          <div className="flex flex-col gap-6" data-testid="task-groups">
            {groups.map((g) => (
              <section key={g.key} data-group={g.key}>
                <SectionHead title={g.title} count={g.items.length} {...(g.tone ? { tone: g.tone } : {})}>
                  {g.extra}
                </SectionHead>
                <ItemList items={g.items} snooze={!done} showScope={showScope} showProject={groupBy !== 'project'} />
              </section>
            ))}
          </div>
        )
      ) : null}
      <LoadMoreFooter shown={paged.items?.length ?? 0} total={paged.total} hasMore={paged.hasMore} loading={paged.loadingMore} onMore={paged.loadMore} />
      <BulkBar selection={selection} visibleIds={visibleIds} />
    </div>
    </SelectionContext.Provider>
  );
}

/** Alias histórico (#pendientes). */
export const Pendientes = Tareas;
