// Revisión semanal guiada (#semanal): KPIs de los últimos 7 días y secciones accionables en el lugar
// (vencidas, para revisar, estancadas, sin proyecto con acciones en lote, salud de proyectos y logros).
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CalendarCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  FolderMinus,
  History,
  Inbox,
  Snowflake,
  ThumbsUp,
  Trophy,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { BulkBar, SelectToggle } from '../components/BulkBar';
import { ItemCard, ItemMeta, SnoozeMenu } from '../components/ItemCard';
import { KnowledgeCard } from '../components/KnowledgeCard';
import { useToast } from '../components/Toast';
import { Button, cx, Empty, ErrorBox, Loading } from '../components/ui';
import { api, patchItem, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { formatDay, formatWhen, SCOPE_LABELS, truncate } from '../lib/format';
import { openItem, projectHref } from '../lib/router';
import { SelectionContext, useSelection } from '../lib/selection';
import type { Item, ItemPatch, ItemStatus, ProjectHealth, WeeklyReview } from '../lib/types';

const STALE_DAYS = 14;

export function Semanal() {
  const { scopeParam, version, bump } = useApp();
  const { toast, toastError } = useToast();
  const [completing, setCompleting] = useState(false);
  const review = useAsync(() => api<WeeklyReview>(`/review/weekly${qs({ scope: scopeParam })}`), [scopeParam, version]);
  const data = review.data;

  const complete = async () => {
    setCompleting(true);
    try {
      await api<{ lastReviewedAt: string }>('/review/weekly/complete', { method: 'POST' });
      toast('Revisión semanal completada. ¡Buena semana!');
      bump();
    } catch (err) {
      toastError(err);
    } finally {
      setCompleting(false);
    }
  };

  if (!data) return review.error ? <ErrorBox>{review.error.message}</ErrorBox> : <Loading />;
  const s = data.summary;

  return (
    <div className="flex flex-col gap-7" data-testid="weekly-review">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <p className="text-[0.8rem] font-medium text-fg-3" data-testid="weekly-range">
            {formatDay(data.period.since)} → {formatDay(data.period.until)} · últimos {data.period.days} días
          </p>
          <h2 className="mt-0.5 text-[1.6rem] leading-tight font-semibold tracking-tight text-fg">Revisión semanal</h2>
          <p className="mt-1 inline-flex items-center gap-1.5 text-[0.85rem] text-fg-2" data-testid="weekly-last">
            <History className="size-3.5 text-fg-3" aria-hidden />
            {data.lastReviewedAt ? `Última revisión completada: ${formatWhen(data.lastReviewedAt)}` : 'Todavía no completaste ninguna revisión'}
          </p>
        </div>
        <Button variant="primary" icon={CheckCircle2} loading={completing} onClick={() => void complete()} data-testid="weekly-complete">
          Completar revisión
        </Button>
      </header>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5" data-testid="weekly-kpis">
        <Kpi icon={Trophy} label="Cerradas (7 días)" value={s.doneThisWeek} tone="ok" detail={`${s.createdThisWeek} capturadas`} />
        <Kpi icon={AlertTriangle} label="Vencidas" value={s.overdue} tone={s.overdue ? 'danger' : undefined} href="#semanal-vencidas" />
        <Kpi icon={Snowflake} label="Estancadas" value={s.stalled} tone={s.stalled ? 'warn' : undefined} detail={`sin movimiento +${STALE_DAYS} días`} href="#semanal-estancadas" />
        <Kpi icon={Inbox} label="Para revisar" value={s.needsReview} tone={s.needsReview ? 'warn' : undefined} href="#semanal-revisar" />
        <Kpi icon={FolderMinus} label="Sin proyecto" value={s.unassigned} href="#semanal-sin-proyecto" />
      </div>

      <Step n={1} id="semanal-vencidas" title="Vencidas" count={s.overdue} tone="danger" hint="Cerralas, posponelas o abrilas para replanificar.">
        {data.overdueItems.length ? (
          <RowList>
            {data.overdueItems.map((i) => (
              <ActionRow key={i.id} item={i} actions={['done', 'snooze']} />
            ))}
          </RowList>
        ) : (
          <Clear>Nada vencido. 🎉</Clear>
        )}
      </Step>

      <Step
        n={2}
        id="semanal-revisar"
        title="Para revisar"
        count={s.needsReview}
        hint="Capturas que la IA no clasificó con confianza."
        action={
          s.needsReview ? (
            <a href="#revisar" className="text-[0.8rem] font-medium text-fg-3 hover:text-accent">
              Ir a Revisar →
            </a>
          ) : null
        }
      >
        {data.needsReviewItems.length ? (
          <RowList>
            {data.needsReviewItems.map((i) => (
              <ActionRow key={i.id} item={i} actions={['confirm', 'done']} />
            ))}
          </RowList>
        ) : (
          <Clear>Nada pendiente de revisión.</Clear>
        )}
      </Step>

      <Step n={3} id="semanal-estancadas" title="Estancadas o sin movimiento" count={s.stalled} hint={`Tareas con #estancado o sin cambios hace más de ${STALE_DAYS} días.`}>
        {data.stalledItems.length ? (
          <RowList>
            {data.stalledItems.map((i) => (
              <ActionRow key={i.id} item={i} actions={['done', 'archive']} showAge />
            ))}
          </RowList>
        ) : (
          <Clear>Todo se está moviendo.</Clear>
        )}
      </Step>

      <UnassignedStep items={data.unassignedItems} total={s.unassigned} />

      <Step n={5} id="semanal-proyectos" title="Salud de proyectos" count={data.projectHealth.length} hint="Tareas abiertas, notas, cierres de la semana y días sin actividad.">
        {data.projectHealth.length ? (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3" data-testid="project-health">
            {data.projectHealth.map((p) => (
              <HealthCard key={p.id} project={p} />
            ))}
          </div>
        ) : (
          <Clear>No hay proyectos activos en este ámbito.</Clear>
        )}
      </Step>

      <DoneStep items={data.doneItems} total={s.doneThisWeek} />
    </div>
  );
}

// ---------------------------------------------------------------------------

function Kpi({ icon: Icon, label, value, tone, detail, href }: { icon: LucideIcon; label: string; value: number; tone?: 'ok' | 'warn' | 'danger' | undefined; detail?: string; href?: string }) {
  const color = tone === 'danger' ? 'text-danger' : tone === 'warn' ? 'text-warn' : tone === 'ok' ? 'text-ok' : 'text-fg';
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-[0.75rem] font-medium text-fg-3">
        <Icon className={cx('size-3.5', tone ? color : '')} aria-hidden />
        {label}
      </span>
      <span className={cx('mt-1 text-[1.7rem] leading-none font-semibold tabular-nums', color)}>{value}</span>
      {detail ? <span className="mt-1 truncate text-[0.72rem] text-fg-3">{detail}</span> : null}
    </>
  );
  const cls = 'flex min-w-0 flex-col rounded-xl border border-line bg-surface px-3.5 py-3 transition-colors';
  return href ? (
    <a
      href={href}
      data-kpi={label}
      className={cx(cls, 'hover:border-line-strong')}
      onClick={(e) => {
        // Ancla dentro de la vista sin tocar el router por hash.
        e.preventDefault();
        document.getElementById(href.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }}
    >
      {body}
    </a>
  ) : (
    <div className={cls} data-kpi={label}>
      {body}
    </div>
  );
}

function Step({ n, id, title, count, hint, tone, action, children }: { n: number; id: string; title: string; count: number; hint?: string; tone?: 'danger'; action?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20" data-step={id}>
      <div className="mb-3 flex items-start gap-3">
        <span className={cx('grid size-6 shrink-0 place-items-center rounded-full text-[0.75rem] font-semibold', count && tone === 'danger' ? 'bg-danger/12 text-danger' : 'bg-surface-2 text-fg-3')}>{n}</span>
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 text-[1rem] font-semibold text-fg">
            {title}
            <span className="rounded-md bg-surface-2 px-1.5 text-[0.72rem] font-medium text-fg-3 tabular-nums">{count}</span>
          </h3>
          {hint ? <p className="text-[0.8rem] text-fg-3">{hint}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function RowList({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-2">{children}</div>;
}

function Clear({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-line px-4 py-3 text-[0.85rem] text-fg-3">{children}</p>;
}

type RowAction = 'done' | 'snooze' | 'archive' | 'confirm';

/** Fila de ítem con acciones rápidas; al resolverse se atenúa y la revisión se recarga. */
function ActionRow({ item, actions, showAge = false }: { item: Item; actions: RowAction[]; showAge?: boolean }) {
  const { bump } = useApp();
  const { toast, toastError } = useToast();
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const run = async (body: ItemPatch, message: string, undoStatus: ItemStatus | null) => {
    setBusy(true);
    try {
      await patchItem(item.id, body);
      setLeaving(true);
      toast(
        `${message} · ${truncate(item.title, 40)}`,
        undoStatus
          ? {
              label: 'Deshacer',
              run: async () => {
                try {
                  await patchItem(item.id, { status: undoStatus });
                  toast('Restaurado');
                  bump();
                } catch (err) {
                  toastError(err);
                }
              },
            }
          : undefined,
      );
      window.setTimeout(bump, 220);
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  const days = Math.floor((Date.now() - new Date(item.updated_at).getTime()) / 86_400_000);

  return (
    <article data-id={item.id} data-review-row className={cx('group flex items-start gap-3 rounded-xl border border-line bg-surface px-3.5 py-3', leaving && 'card-leaving')}>
      <div role="link" tabIndex={0} className="min-w-0 flex-1 cursor-pointer outline-none" onClick={() => openItem(item.id)} onKeyDown={(e) => e.key === 'Enter' && openItem(item.id)}>
        <div className="leading-snug font-medium text-fg">{item.title}</div>
        <ItemMeta item={item} />
        {showAge ? <div className="mt-1 text-[0.75rem] text-fg-3">Sin cambios hace {days} {days === 1 ? 'día' : 'días'}</div> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
        {actions.includes('confirm') ? (
          <Button size="sm" variant="ghost" icon={ThumbsUp} disabled={busy} onClick={() => void run({ confirm: true }, 'Confirmado', 'needs_review')} title="Confirmar clasificación" className="px-2">
            <span className="hidden sm:inline">Confirmar</span>
          </Button>
        ) : null}
        {actions.includes('done') ? (
          <Button size="sm" variant="ghost" icon={Check} disabled={busy} onClick={() => void run({ status: 'done' }, 'Hecho', item.status)} title="Marcar hecho" data-row-action="done" className="px-2">
            <span className="hidden sm:inline">Hecho</span>
          </Button>
        ) : null}
        {actions.includes('snooze') ? <SnoozeMenu item={item} onDone={() => setLeaving(true)} /> : null}
        {actions.includes('archive') ? (
          <Button size="sm" variant="ghost" icon={Archive} disabled={busy} onClick={() => void run({ status: 'archived' }, 'Archivado', item.status)} title="Archivar" data-row-action="archive" className="px-2 text-fg-3 hover:text-danger">
            <span className="hidden sm:inline">Archivar</span>
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function UnassignedStep({ items, total }: { items: Item[]; total: number }) {
  const { scope } = useApp();
  const selection = useSelection();
  const visibleIds = items.map((i) => i.id);
  return (
    <SelectionContext.Provider value={selection}>
      <Step
        n={4}
        id="semanal-sin-proyecto"
        title="Sin proyecto"
        count={total}
        hint="Seleccioná varios y movelos a un proyecto de una."
        action={items.length ? <SelectToggle selection={selection} visibleIds={visibleIds} /> : null}
      >
        {items.length ? (
          <>
            <div className="flex flex-col gap-2" data-testid="weekly-unassigned">
              {items.map((i) =>
                i.kind === 'task' || i.kind === 'reminder' ? (
                  <ItemCard key={i.id} item={i} showProject={false} showScope={scope === 'all'} />
                ) : (
                  <KnowledgeCard key={i.id} item={i} showProject={false} showScope={scope === 'all'} />
                ),
              )}
            </div>
            <a href="#biblioteca?proyecto=none" className="mt-2.5 inline-flex items-center gap-1 text-[0.82rem] font-medium text-fg-3 hover:text-accent">
              Ver todos en Biblioteca <ArrowRight className="size-3.5" aria-hidden />
            </a>
          </>
        ) : (
          <Clear>Todo está clasificado en proyectos.</Clear>
        )}
        <BulkBar selection={selection} visibleIds={visibleIds} />
      </Step>
    </SelectionContext.Provider>
  );
}

function HealthCard({ project: p }: { project: ProjectHealth }) {
  const quiet = p.inactiveDays === null || p.inactiveDays >= STALE_DAYS;
  return (
    <a
      href={projectHref(p.slug)}
      data-health={p.slug}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface px-3.5 py-3 transition-colors hover:border-line-strong"
    >
      <span className="flex items-center gap-2">
        <span className={cx('size-2 shrink-0 rounded-full', p.scope === 'work' ? 'bg-work' : 'bg-personal')} title={SCOPE_LABELS[p.scope]} aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium text-fg">{p.name}</span>
        <span className={cx('shrink-0 text-[0.72rem] font-medium', quiet ? 'text-warn' : 'text-fg-3')}>
          {p.inactiveDays === null ? 'sin actividad' : p.inactiveDays === 0 ? 'activo hoy' : `hace ${p.inactiveDays} d`}
        </span>
      </span>
      <span className="grid grid-cols-3 gap-1 text-center">
        <Metric value={p.openTasks} label="abiertas" />
        <Metric value={p.knowledge} label="notas/docs" />
        <Metric value={p.doneThisWeek} label="cerradas" tone={p.doneThisWeek ? 'ok' : undefined} />
      </span>
    </a>
  );
}

function Metric({ value, label, tone }: { value: number; label: string; tone?: 'ok' | undefined }) {
  return (
    <span className="rounded-lg bg-surface-2 px-1 py-1.5">
      <span className={cx('block text-[1rem] leading-tight font-semibold tabular-nums', tone === 'ok' ? 'text-ok' : 'text-fg')}>{value}</span>
      <span className="block truncate text-[0.68rem] text-fg-3">{label}</span>
    </span>
  );
}

function DoneStep({ items, total }: { items: Item[]; total: number }) {
  const [open, setOpen] = useState(total > 0 && total <= 8);
  return (
    <section data-step="semanal-cerradas">
      <button type="button" className="mb-3 flex w-full items-center gap-3 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="weekly-done-toggle">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-ok/12 text-[0.75rem] font-semibold text-ok">6</span>
        <span className="flex flex-1 items-center gap-2 text-[1rem] font-semibold text-fg">
          Cerradas esta semana
          <span className="rounded-md bg-surface-2 px-1.5 text-[0.72rem] font-medium text-fg-3 tabular-nums">{total}</span>
        </span>
        <ChevronDown className={cx('size-4 text-fg-3 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open ? (
        items.length ? (
          <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-surface" data-testid="weekly-done">
            {items.map((i) => (
              <li key={i.id}>
                <button type="button" onClick={() => openItem(i.id)} className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[0.88rem] hover:bg-hover/60">
                  <CheckCircle2 className="size-4 shrink-0 text-ok" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-fg-2">{i.title}</span>
                  <span className="shrink-0 text-[0.75rem] text-fg-3">{formatDay(i.updated_at)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty icon={CalendarCheck} title="Esta semana todavía no cerraste nada">
            Marcá algo como hecho y aparece acá.
          </Empty>
        )
      ) : null}
    </section>
  );
}
