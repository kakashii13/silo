// Actividad (#actividad): tareas propias y encargos de Silo en un solo lugar. No guarda nada propio: cada fila
// lleva al detalle único que ya existe (#item/:id o #encargos/:ambito/:id).
import { Activity, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ItemList } from '../components/ItemCard';
import { LoadMoreFooter } from '../components/KnowledgeCard';
import { Badge, Button, cx, Empty, ErrorBox, Loading, Pill, SCOPE_ICONS, SectionHead } from '../components/ui';
import { ENCARGOS_LIMIT, encargoGroup, encargosDelay, FILTERS, GROUP_LABELS, groupsFor, loadEncargos, type ActivityFilter, type ActivityGroup } from '../lib/actividad';
import { useApp } from '../lib/app';
import { encargoHref, STATUS_META, type EncargoSummary } from '../lib/encargos.js';
import { formatWhen, SCOPE_LABELS } from '../lib/format';
import { useLive } from '../lib/live';
import { usePagedItems, type PagedItems } from '../lib/paged';

// Sobrevive a abrir un detalle y volver (no a recargar), como los filtros de Tareas.
let lastFilter: ActivityFilter = 'all';

export function Actividad() {
  const { scope } = useApp();
  // Al cambiar de ámbito se empieza de cero: nunca quedan a la vista datos del anterior.
  return <ActivityBody key={scope} />;
}

function ActivityBody() {
  const { scope, scopeParam, version, bump, openCreateModal } = useApp();
  const [filter, setFilterState] = useState<ActivityFilter>(lastFilter);
  const setFilter = (f: ActivityFilter) => setFilterState((lastFilter = f));

  const open = usePagedItems({ view: 'tareas', scope: scopeParam, status: 'open' });
  const review = usePagedItems({ view: 'tareas', scope: scopeParam, status: 'needs_review' });
  const done = usePagedItems({ view: 'tareas', scope: scopeParam, status: 'done', sort: 'updated' }, 10);
  const encargos = useLive(() => loadEncargos(scope), encargosDelay, [version]);

  const tasksOf: Partial<Record<ActivityGroup, PagedItems>> = { turn: review, mine: open, done };
  const encargosOf = (g: ActivityGroup) => encargos.data?.items.filter((e) => encargoGroup(e.status) === g) ?? [];
  const encargosOk = Boolean(encargos.data && !encargos.data.failed.length && !encargos.error);

  /** null = todavía no se sabe o falta una parte: no se muestra un número que podría ser falso. */
  const countOf = (g: ActivityGroup): number | null => {
    const tasks = tasksOf[g];
    if (tasks && (!tasks.items || tasks.error)) return null;
    if (g !== 'mine' && !encargosOk) return null;
    return (tasks?.total ?? 0) + encargosOf(g).length;
  };

  const groups = groupsFor(filter);
  const tasksShown = groups.flatMap((g) => tasksOf[g] ?? []);
  const showsEncargos = filter !== 'mine';
  const loading = tasksShown.some((t) => !t.items && !t.error) || (showsEncargos && !encargos.data && !encargos.error);
  const refreshing = open.loading || review.loading || done.loading;
  const taskError = tasksShown.find((t) => t.error);
  const empty = groups.every((g) => countOf(g) === 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 basis-56 text-sm text-fg-3">Tus tareas y los encargos que sigue Silo.</p>
        <Button size="sm" variant="ghost" onClick={bump} aria-busy={refreshing}>
          <RefreshCw className={cx('size-4', refreshing && 'animate-spin')} aria-hidden />
          Actualizar
        </Button>
        <Button size="sm" variant="primary" icon={Plus} onClick={() => openCreateModal({ kind: 'task' })}>
          Nueva tarea
        </Button>
      </div>

      <div role="group" aria-label="Filtrar actividad" className="flex flex-wrap gap-1.5">
        {FILTERS.map((f) => {
          const n = f.value === 'all' ? null : countOf(f.value);
          return (
            <Pill key={f.value} active={filter === f.value} onClick={() => setFilter(f.value)}>
              {f.label}
              {n === null ? null : <span className="text-[0.74rem] text-fg-3 tabular-nums">{n}</span>}
            </Pill>
          );
        })}
      </div>

      {taskError?.error ? <LoadError what="las tareas" message={taskError.error.message} stale={Boolean(taskError.items)} onRetry={bump} /> : null}
      {showsEncargos && encargos.error ? <LoadError what="los encargos" message={encargos.error.message} stale={Boolean(encargos.data)} onRetry={encargos.reload} /> : null}
      {showsEncargos
        ? encargos.data?.failed.map((f) => <LoadError key={f.area} what={`los encargos de ${SCOPE_LABELS[f.area]}`} message={f.message} stale={false} onRetry={encargos.reload} />)
        : null}

      {groups.map((g) => (
        <Section key={g} group={g} count={countOf(g)} encargos={encargosOf(g)} tasks={tasksOf[g]} showScope={scope === 'all'} />
      ))}
      {loading ? <Loading label="Cargando actividad…" /> : null}
      {empty ? (
        <Empty icon={Activity} title={filter === 'all' ? 'Todavía no hay actividad' : 'Todo despejado en este filtro'}>
          {scope === 'all' ? null : `Estás viendo ${SCOPE_LABELS[scope]}.`}
        </Empty>
      ) : null}

      {showsEncargos && encargos.data?.capped.length ? (
        <p className="text-[0.8rem] text-fg-3">
          Se muestran los últimos {ENCARGOS_LIMIT} encargos creados en {encargos.data.capped.map((a) => SCOPE_LABELS[a]).join(' y ')}. Puede haber más.
        </p>
      ) : null}
      <p className="text-[0.8rem] text-fg-3">
        Las tareas todavía no se pueden delegar a Silo. Los pedidos nuevos se hacen en{' '}
        <a href="#encargos" className="font-medium text-fg-2 underline underline-offset-2 hover:text-fg">
          Encargos
        </a>
        .
      </p>
    </div>
  );
}

function Section({ group, count, encargos, tasks, showScope }: { group: ActivityGroup; count: number | null; encargos: EncargoSummary[]; tasks: PagedItems | undefined; showScope: boolean }) {
  const items = tasks?.items ?? [];
  if (!encargos.length && !items.length) return null;
  const label = GROUP_LABELS[group];
  return (
    <section aria-label={label}>
      <SectionHead title={label} {...(count === null ? {} : { count })} />
      <div className="flex flex-col gap-2">
        {encargos.length ? (
          <ul aria-label={`Encargos · ${label}`} className="flex flex-col gap-2">
            {encargos.map((e) => (
              <li key={`${e.area}/${e.id}`}>
                <EncargoRow encargo={e} showScope={showScope} />
              </li>
            ))}
          </ul>
        ) : null}
        {items.length ? <ItemList items={items} snooze={group !== 'done'} showScope={showScope} /> : null}
        {tasks?.hasMore ? <LoadMoreFooter shown={items.length} total={tasks.total} hasMore loading={tasks.loadingMore} onMore={tasks.loadMore} /> : null}
      </div>
    </section>
  );
}

function EncargoRow({ encargo: e, showScope }: { encargo: EncargoSummary; showScope: boolean }) {
  const status = STATUS_META[e.status];
  return (
    <a href={encargoHref(e) + '?desde=actividad'} className="silo-card flex items-center gap-3 rounded-2xl px-4 py-3.5">
      <span className="min-w-0 flex-1">
        <span className="block leading-snug font-medium break-words text-fg">{e.title}</span>
        {e.note ? <span className="mt-0.5 line-clamp-2 text-[0.85rem] break-words text-fg-2">{e.note}</span> : null}
        <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.78rem] text-fg-3 tabular-nums">
          <Badge tone={status.tone}>{status.label}</Badge>
          <span>Encargo</span>
          {showScope ? (
            <Badge tone={e.area} icon={SCOPE_ICONS[e.area]}>
              {SCOPE_LABELS[e.area]}
            </Badge>
          ) : null}
          {e.stepsTotal ? (
            <span>
              {e.stepsDone} de {e.stepsTotal} pasos
            </span>
          ) : null}
          <time dateTime={e.updatedAt}>{formatWhen(e.updatedAt)}</time>
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-fg-3" aria-hidden />
    </a>
  );
}

function LoadError({ what, message, stale, onRetry }: { what: ReactNode; message: string; stale: boolean; onRetry: () => void }) {
  return (
    <div role="alert">
      <ErrorBox>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 break-words">
            No se pudieron cargar {what}: {message}.{stale ? ' Lo que ves puede estar desactualizado.' : ''}
          </span>
          <Button size="sm" onClick={onRetry}>
            Reintentar
          </Button>
        </div>
      </ErrorBox>
    </div>
  );
}
