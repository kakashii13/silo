// Vista Hoy: tablero minimalista Liquid Glass con KPIs reales, agenda de hoy/vencidos, panorama de proyectos y Estación.
import {
  AlertTriangle,
  ArrowRight,
  CalendarCheck,
  CheckCircle2,
  CircleDot,
  FolderClosed,
  FolderMinus,
  Inbox,
  Layers,
  Plus,
  Sparkles,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { GroupedByScope } from '../components/ItemCard';
import { Station } from '../components/Station';
import { Badge, Button, cx, Empty, ErrorBox, Loading, SectionHead } from '../components/ui';
import { api, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { itemDate, SCOPE_LABELS } from '../lib/format';
import { projectHref } from '../lib/router';
import type { Overview } from '../lib/types';

function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Buenos días';
  if (hour >= 12 && hour < 20) return 'Buenas tardes';
  return 'Buenas noches';
}

function Kpi({
  icon: Icon,
  value,
  label,
  detail,
  tone,
  featured = false,
  href,
}: {
  icon: LucideIcon;
  value: number;
  label: string;
  detail?: string;
  tone: string;
  featured?: boolean;
  href?: string;
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[0.76rem] font-medium text-fg-3">{label}</span>
        <span
          className={cx(
            'grid size-7 shrink-0 place-items-center rounded-full border border-line bg-surface-2/80',
          )}
        >
          <Icon className={cx('size-3.5', tone)} aria-hidden />
        </span>
      </div>
      <div className="mt-2.5 flex items-baseline gap-2">
        <span className="text-[1.85rem] leading-none font-semibold tracking-tight text-fg tabular-nums">{value}</span>
      </div>
      {detail ? <div className="mt-1.5 truncate text-[0.74rem] text-fg-3">{detail}</div> : null}
    </>
  );

  const cls = cx(
    'flex min-w-0 flex-col justify-between rounded-2xl px-4 py-3.5 transition-colors',
    featured ? 'silo-kpi-featured' : 'silo-card',
    href && 'hover:border-line-strong',
  );

  return href ? (
    <a href={href} className={cls}>
      {inner}
    </a>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

export function Hoy() {
  const { scope, scopeParam, version, applyOverview, projects, unassignedCounts, setCaptureOpen, openCreateModal } = useApp();
  const { data, error, loading } = useAsync(() => api<Overview>(`/overview${qs({ scope: scopeParam })}`), [scopeParam, version]);

  useEffect(() => {
    if (data) applyOverview(data);
  }, [data, applyOverview]);

  const scopedProjects = useMemo(() => {
    const list = (projects.length ? projects : data?.projects ?? []).filter((p) => scope === 'all' || p.scope === scope);
    return [...list].sort((a, b) => (b.counts?.totalActive ?? 0) - (a.counts?.totalActive ?? 0));
  }, [projects, data?.projects, scope]);

  if (error && !data) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return loading ? <Loading /> : null;

  const nowDate = new Date(data.now || Date.now());
  const now = nowDate.getTime();
  const overdue = data.dueItems.filter((i) => new Date(itemDate(i) ?? 0).getTime() < now);
  const today = data.dueItems.filter((i) => new Date(itemDate(i) ?? 0).getTime() >= now);
  const dayLabel = nowDate.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
  const greeting = greetingForHour(nowDate.getHours());

  const topProjects = scopedProjects.slice(0, 5);
  const maxProjectTotal = Math.max(1, ...topProjects.map((p) => p.counts?.totalActive ?? 0));
  const dueTodayTotal = overdue.length + today.length;

  return (
    <div className="flex flex-col gap-6">
      {/* Cabecera editorial minimalista */}
      <section className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-[0.78rem] font-medium text-fg-3">
            <span className="capitalize">{dayLabel}</span>
            <span aria-hidden>·</span>
            <Badge tone={scope === 'work' ? 'work' : scope === 'personal' ? 'personal' : 'neutral'}>
              {scope === 'all' ? 'Todo' : SCOPE_LABELS[scope]}
            </Badge>
          </div>
          <h2 className="mt-1 text-[1.65rem] leading-tight font-semibold tracking-tight text-fg sm:text-[1.85rem]">
            {greeting}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" icon={Sparkles} onClick={() => setCaptureOpen(true)} title="Captura con IA (N)">
            Capturar
          </Button>
          <Button variant="secondary" size="sm" icon={Plus} onClick={() => openCreateModal()} title="Nuevo ítem sin IA (C)">
            Nuevo
          </Button>
        </div>
      </section>

      {/* Franja de KPIs reales */}
      <section aria-label="Resumen de métricas" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi
          icon={CircleDot}
          value={data.stats.openTasks}
          label="Abiertas"
          detail={overdue.length ? `${overdue.length} ${overdue.length === 1 ? 'vencida' : 'vencidas'}` : 'Sin vencidas'}
          tone="text-accent"
          featured
          href="#tareas"
        />
        <Kpi
          icon={CheckCircle2}
          value={data.stats.doneToday}
          label="Hechas hoy"
          detail={dueTodayTotal ? `${dueTodayTotal} pendientes hoy` : 'Agenda al día'}
          tone="text-ok"
        />
        <Kpi
          icon={Inbox}
          value={data.stats.needsReview}
          label="Para revisar"
          detail={data.stats.needsReview ? 'Requieren confirmación' : 'Bandeja limpia'}
          tone={data.stats.needsReview ? 'text-warn' : 'text-fg-3'}
          href={data.stats.needsReview ? '#revisar' : undefined}
        />
        <Kpi
          icon={Layers}
          value={data.stats.totalActive}
          label="Activos totales"
          detail={`${scopedProjects.length} ${scopedProjects.length === 1 ? 'proyecto activo' : 'proyectos activos'}`}
          tone="text-fg-2"
          href="#biblioteca"
        />
      </section>

      {/* Banner de revisión (cuando hay capturas pendientes) */}
      {data.stats.needsReview > 0 ? (
        <a
          href="#revisar"
          className="silo-glass group flex items-center gap-3 rounded-2xl border-warn/35 bg-warn/10 px-4 py-3 text-sm text-fg transition-colors hover:border-warn/55"
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-warn/15 text-warn">
            <Inbox className="size-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <strong className="font-semibold">
              {data.stats.needsReview} {data.stats.needsReview === 1 ? 'captura' : 'capturas'} para revisar
            </strong>
            <span className="hidden text-fg-2 sm:inline"> · Confirmá o ajustá la clasificación sugerida</span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warn/15 px-3 py-1 text-[0.78rem] font-semibold text-warn">
            Revisar <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
          </span>
        </a>
      ) : null}

      {/* Grilla principal del tablero: Agenda (izquierda) + Panorama de proyectos y resumen (derecha) */}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_290px]">
        <div className="flex min-w-0 flex-col gap-6">
          {!overdue.length && !today.length ? (
            <Empty icon={Sun} title="Nada vencido ni para hoy">
              ¡Día despejado! Capturá algo con <kbd>N</kbd> cuando lo necesites.
            </Empty>
          ) : null}

          {overdue.length ? (
            <section>
              <SectionHead title="Vencidos" count={overdue.length} tone="danger" />
              <GroupedByScope items={overdue} />
            </section>
          ) : null}

          {today.length ? (
            <section>
              <SectionHead title="Hoy" count={today.length} />
              <GroupedByScope items={today} />
            </section>
          ) : null}
        </div>

        {/* Columna lateral de contexto real */}
        <aside aria-label="Panorama del espacio" className="flex min-w-0 flex-col gap-4">
          <section className="silo-card rounded-2xl p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[0.88rem] font-semibold text-fg">
                <FolderClosed className="size-4 text-accent" aria-hidden />
                Proyectos activos
              </h3>
              <a href="#biblioteca" className="text-[0.74rem] font-medium text-fg-3 transition-colors hover:text-accent">
                Ver todo
              </a>
            </div>
            {topProjects.length ? (
              <div className="flex flex-col gap-3">
                {topProjects.map((p) => {
                  const total = p.counts?.totalActive ?? 0;
                  const open = p.counts?.openTasks ?? 0;
                  const pct = Math.max(total > 0 ? 10 : 0, Math.round((total / maxProjectTotal) * 100));
                  return (
                    <a key={p.id} href={projectHref(p.slug)} className="group block rounded-xl p-1.5 -mx-1.5 transition-colors hover:bg-hover/60">
                      <div className="flex items-center justify-between gap-2 text-[0.83rem]">
                        <span className="flex min-w-0 items-center gap-2 font-medium text-fg">
                          <span className={cx('size-2 shrink-0 rounded-full', p.scope === 'work' ? 'bg-work' : 'bg-personal')} aria-hidden />
                          <span className="truncate group-hover:text-accent">{p.name}</span>
                        </span>
                        <span className="shrink-0 text-[0.75rem] font-semibold text-fg-2 tabular-nums">{total}</span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                        <div
                          className={cx('h-full rounded-full transition-all', p.scope === 'work' ? 'bg-work/80' : 'bg-accent')}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      {open > 0 ? (
                        <div className="mt-1 text-[0.7rem] text-fg-3 tabular-nums">
                          {open} {open === 1 ? 'tarea abierta' : 'tareas abiertas'}
                        </div>
                      ) : null}
                    </a>
                  );
                })}
              </div>
            ) : (
              <p className="text-[0.82rem] text-fg-3">Sin proyectos activos en este ámbito.</p>
            )}
            {unassignedCounts.totalActive > 0 ? (
              <a
                href="#biblioteca?proyecto=none"
                className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-2.5 text-[0.8rem] text-fg-3 transition-colors hover:text-accent"
              >
                <span className="inline-flex items-center gap-1.5">
                  <FolderMinus className="size-3.5" aria-hidden />
                  Sin proyecto
                </span>
                <span className="font-medium tabular-nums">{unassignedCounts.totalActive}</span>
              </a>
            ) : null}
          </section>

          <section className="silo-card rounded-2xl p-4">
            <h3 className="mb-3 text-[0.88rem] font-semibold text-fg">Pulso del día</h3>
            <dl className="flex flex-col gap-2 text-[0.82rem]">
              <div className="flex items-center justify-between gap-2">
                <dt className="inline-flex items-center gap-1.5 text-fg-2">
                  <AlertTriangle className={cx('size-3.5', overdue.length ? 'text-danger' : 'text-fg-3')} aria-hidden />
                  Vencidos
                </dt>
                <dd className={cx('font-semibold tabular-nums', overdue.length ? 'text-danger' : 'text-fg')}>{overdue.length}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="inline-flex items-center gap-1.5 text-fg-2">
                  <Sun className="size-3.5 text-accent" aria-hidden />
                  Para hoy
                </dt>
                <dd className="font-semibold text-fg tabular-nums">{today.length}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="inline-flex items-center gap-1.5 text-fg-2">
                  <CheckCircle2 className="size-3.5 text-ok" aria-hidden />
                  Completadas hoy
                </dt>
                <dd className="font-semibold text-ok tabular-nums">{data.stats.doneToday}</dd>
              </div>
            </dl>
            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-line pt-3">
              <a
                href="#semanal"
                className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2/70 px-2.5 py-1 text-[0.75rem] font-medium text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
              >
                <CalendarCheck className="size-3" aria-hidden />
                Revisión semanal
              </a>
              <a
                href="#tareas"
                className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2/70 px-2.5 py-1 text-[0.75rem] font-medium text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
              >
                Todas las tareas
              </a>
            </div>
          </section>
        </aside>
      </div>

      {/* Estación de trabajo: avisos, voz/IA y Google Workspace */}
      <section aria-label="Estación de trabajo" className="flex flex-col gap-4 border-t border-line/70 pt-6">
        <Station key={scopeParam} />
      </section>
    </div>
  );
}
