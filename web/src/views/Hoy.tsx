// Vista Hoy: lo que requiere una decisión, la agenda (vencidos y de hoy), los proyectos del ámbito y la Estación.
import { FolderClosed, FolderMinus, Inbox, Plus, Sun } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { Highlight } from '../components/Highlight';
import { GroupedByScope } from '../components/ItemCard';
import { LoadError } from '../components/LoadState';
import { Station } from '../components/Station';
import { Button, Empty, Loading, Meter, PageHeader, Row, SectionHead } from '../components/ui';
import { useApp, useAsync } from '../lib/app';
import { itemDate, SCOPE_LABELS } from '../lib/format';
import { loadDay } from '../lib/hoy';
import { projectHref } from '../lib/router';

const LINK = 'font-medium text-fg-2 underline-offset-2 hover:text-accent hover:underline';

export function Hoy() {
  const { scope, scopeParam, version, applyOverview, projects, unassignedCounts, openCreateModal } = useApp();
  const { data, error, loading, reload } = useAsync(() => loadDay(scopeParam), [scopeParam, version]);

  useEffect(() => {
    if (data) applyOverview(data.overview);
  }, [data, applyOverview]);

  const topProjects = useMemo(() => {
    const list = (projects.length ? projects : (data?.overview.projects ?? [])).filter((p) => scope === 'all' || p.scope === scope);
    return { total: list.length, items: [...list].sort((a, b) => (b.counts?.totalActive ?? 0) - (a.counts?.totalActive ?? 0)).slice(0, 5) };
  }, [projects, data?.overview.projects, scope]);

  if (!data) return error && !loading ? <LoadError message={`No se pudo cargar tu día: ${error.message}.`} onRetry={reload} /> : <Loading />;

  const { overview, stats } = data;
  const nowDate = new Date(overview.now || Date.now());
  const now = nowDate.getTime();
  const overdue = overview.dueItems.filter((i) => new Date(itemDate(i) ?? 0).getTime() < now);
  const today = overview.dueItems.filter((i) => new Date(itemDate(i) ?? 0).getTime() >= now);
  const dayLabel = nowDate.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
  const review = stats.needsReview;
  const maxActive = Math.max(0, ...topProjects.items.map((p) => p.counts?.totalActive ?? 0));

  return (
    <div className="@container flex flex-col gap-6">
      <PageHeader
        className="!mb-0"
        title={<span className="block first-letter:uppercase">{dayLabel}</span>}
        description="Lo que requiere una decisión y lo que tenés agendado."
        actions={
          <Button size="sm" className="md:hidden" icon={Plus} onClick={() => openCreateModal()} title="Nuevo ítem sin IA (C)">
            Nuevo
          </Button>
        }
      />
      {error ? <LoadError message={`No se pudo actualizar: ${error.message}.`} stale onRetry={reload} /> : null}

      <div className="grid items-start gap-x-8 gap-y-6 @3xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex min-w-0 flex-col gap-6">
          {review ? (
            <section aria-label="Para decidir">
              <SectionHead title="Para decidir" />
              <Row href="#revisar" icon={Inbox} tone="amber" title={`${review} ${review === 1 ? 'captura' : 'capturas'} para revisar`} meta="Confirmá o ajustá la clasificación sugerida" />
            </section>
          ) : null}

          {overdue.length ? (
            <section aria-label="Vencidos">
              <SectionHead title="Vencidos" count={overdue.length} tone="danger" />
              <GroupedByScope items={overdue} />
            </section>
          ) : null}

          {today.length ? (
            <section aria-label="Para hoy">
              <SectionHead title="Para hoy" count={today.length} />
              <GroupedByScope items={today} />
            </section>
          ) : null}

          {!overdue.length && !today.length ? (
            <Empty icon={Sun} title="Nada vencido ni para hoy">
              Capturá algo con <kbd>N</kbd> cuando lo necesites.
            </Empty>
          ) : null}
        </div>

        <aside aria-label="Panorama" className="flex min-w-0 flex-col gap-6">
          <Highlight label="Tareas abiertas" value={stats.openTasks ?? 'Sin dato'} href="#tareas">
            <ul className="flex flex-col gap-0.5 text-[0.82rem] text-fg-3 tabular-nums">
              {stats.doneToday === null ? null : (
                <li>
                  {stats.doneToday} {stats.doneToday === 1 ? 'ítem hecho hoy' : 'ítems hechos hoy'}
                </li>
              )}
              {stats.totalActive === null ? null : (
                <li>
                  {stats.totalActive} {stats.totalActive === 1 ? 'ítem activo' : 'ítems activos'} en total
                </li>
              )}
            </ul>
          </Highlight>

          <section aria-label="Proyectos activos">
            <SectionHead title="Proyectos activos" count={topProjects.total}>
              <a href="#biblioteca" className={`ml-auto text-[0.8rem] ${LINK}`}>
                Ver memoria
              </a>
            </SectionHead>
            {topProjects.items.length ? (
              <ul className="silo-list silo-list-dense">
                {topProjects.items.map((p) => {
                  const c = p.counts;
                  return (
                    <li key={p.id}>
                      <Row
                        href={projectHref(p.slug)}
                        icon={FolderClosed}
                        tone={p.scope === 'work' ? 'work' : 'neutral'}
                        title={p.name}
                        meta={[scope === 'all' ? SCOPE_LABELS[p.scope] : '', c ? `${c.openTasks} ${c.openTasks === 1 ? 'tarea abierta' : 'tareas abiertas'}` : ''].filter(Boolean).join(' · ')}
                        trailing={c?.totalActive}
                      >
                        {c ? <Meter className="mt-1.5" label={`Ítems activos de ${p.name} frente al proyecto con más`} value={c.totalActive} max={maxActive} /> : null}
                      </Row>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-[0.85rem] text-fg-3">Sin proyectos activos en este ámbito.</p>
            )}
            {/* Este conteo no distingue ámbitos: solo se muestra en Todo. */}
            {scope === 'all' && unassignedCounts.totalActive > 0 ? (
              <a href="#biblioteca?proyecto=none" className="mt-2 flex min-h-9 items-center gap-2 border-t border-line pt-2 text-[0.82rem] text-fg-3 hover:text-accent">
                <FolderMinus className="size-4" aria-hidden />
                <span className="flex-1">Sin proyecto</span>
                <span className="font-medium tabular-nums">{unassignedCounts.totalActive}</span>
              </a>
            ) : null}
          </section>
        </aside>
      </div>

      {/* Estación de trabajo: avisos, voz/IA y Google Workspace */}
      <section aria-label="Estación de trabajo" className="flex flex-col gap-4 border-t border-line pt-6">
        <SectionHead title="Estación de trabajo" />
        <Station key={scopeParam} />
      </section>
    </div>
  );
}
