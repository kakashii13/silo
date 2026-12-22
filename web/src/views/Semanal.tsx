// Revisión semanal guiada (#semanal): resumen de los últimos 7 días y secciones accionables en el lugar
// (vencidas, para revisar, estancadas, sin proyecto con acciones en lote, salud de proyectos y logros).
import { Archive, ArrowRight, CalendarCheck, Check, CheckCircle2, ChevronDown, FolderClosed, ThumbsUp } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { BulkBar, SelectToggle } from '../components/BulkBar';
import { Highlight } from '../components/Highlight';
import { ITEM_ROW, ItemCard, ItemMeta, SnoozeMenu } from '../components/ItemCard';
import { KnowledgeCard } from '../components/KnowledgeCard';
import { LoadError } from '../components/LoadState';
import { useToast } from '../components/Toast';
import { Button, cx, Empty, Loading, PageHeader, Row } from '../components/ui';
import { api, patchItem, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { formatDay, formatWhen, SCOPE_LABELS, truncate } from '../lib/format';
import { openItem, projectHref } from '../lib/router';
import { SelectionContext, useSelection } from '../lib/selection';
import type { Item, ItemPatch, ItemStatus, ProjectHealth, WeeklyReview } from '../lib/types';

const STALE_DAYS = 14;

export function Semanal() {
  const { scope } = useApp();
  // Al cambiar de ámbito se empieza de cero: nunca quedan a la vista datos del anterior.
  return <WeeklyBody key={scope} />;
}

function WeeklyBody() {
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

  if (!data) return review.error && !review.loading ? <LoadError message={`No se pudo cargar la revisión: ${review.error.message}.`} onRetry={review.reload} /> : <Loading />;
  const s = data.summary;
  const pending: Array<[string, string, number]> = [
    ['semanal-vencidas', 'Vencidas', s.overdue],
    ['semanal-revisar', 'Para revisar', s.needsReview],
    ['semanal-estancadas', 'Estancadas', s.stalled],
    ['semanal-sin-proyecto', 'Sin proyecto', s.unassigned],
  ];

  return (
    <div className="flex flex-col gap-7" data-testid="weekly-review">
      <PageHeader
        className="!mb-0"
        title="Revisión semanal"
        description={
          <>
            <span data-testid="weekly-range">
              {formatDay(data.period.since)} a {formatDay(data.period.until)}, últimos {data.period.days} días.
            </span>{' '}
            <span data-testid="weekly-last">{data.lastReviewedAt ? `Última revisión: ${formatWhen(data.lastReviewedAt)}.` : 'Todavía no completaste ninguna revisión.'}</span>
          </>
        }
        actions={
          <Button variant="primary" icon={CheckCircle2} loading={completing} onClick={() => void complete()} data-testid="weekly-complete">
            Completar revisión
          </Button>
        }
      />
      {review.error ? <LoadError message={`No se pudo actualizar: ${review.error.message}.`} stale onRetry={review.reload} /> : null}

      <Highlight label="Cerradas esta semana" value={s.doneThisWeek}>
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-[0.82rem] text-fg-3 tabular-nums">
            {s.createdThisWeek} {s.createdThisWeek === 1 ? 'capturada' : 'capturadas'} · {s.totalOpenTasks} {s.totalOpenTasks === 1 ? 'tarea abierta' : 'tareas abiertas'}
          </p>
          <div role="group" aria-label="Ir a una sección" className="flex flex-wrap gap-1.5" data-testid="weekly-kpis">
            {pending.map(([id, label, n]) => (
              <button key={id} type="button" className="silo-chip" data-kpi={label} onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
                {label}
                <span className={cx('tabular-nums', n > 0 && id === 'semanal-vencidas' ? 'text-danger' : 'opacity-75')}>{n}</span>
              </button>
            ))}
          </div>
        </div>
      </Highlight>

      <Step n={1} id="semanal-vencidas" title="Vencidas" count={s.overdue} tone="danger" hint="Cerralas, posponelas o abrilas para replanificar.">
        {data.overdueItems.length ? (
          <RowList total={s.overdue}>
            {data.overdueItems.map((i) => (
              <ActionRow key={i.id} item={i} actions={['done', 'snooze']} />
            ))}
          </RowList>
        ) : (
          <Clear>Nada vencido.</Clear>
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
            <a href="#revisar" className="inline-flex min-h-8 items-center gap-1 text-[0.8rem] font-medium text-fg-2 hover:text-accent">
              Ir a Revisar
              <ArrowRight className="size-3.5" aria-hidden />
            </a>
          ) : null
        }
      >
        {data.needsReviewItems.length ? (
          <RowList total={s.needsReview}>
            {data.needsReviewItems.map((i) => (
              <ActionRow key={i.id} item={i} actions={['confirm', 'done']} showReview={false} />
            ))}
          </RowList>
        ) : (
          <Clear>Nada pendiente de revisión.</Clear>
        )}
      </Step>

      <Step n={3} id="semanal-estancadas" title="Estancadas o sin movimiento" count={s.stalled} hint={`Tareas con #estancado o sin cambios hace más de ${STALE_DAYS} días.`}>
        {data.stalledItems.length ? (
          <RowList total={s.stalled}>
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
          <ul className="silo-list" data-testid="project-health">
            {data.projectHealth.map((p) => (
              <li key={p.id}>
                <HealthRow project={p} />
              </li>
            ))}
          </ul>
        ) : (
          <Clear>No hay proyectos activos en este ámbito.</Clear>
        )}
      </Step>

      <DoneStep items={data.doneItems} total={s.doneThisWeek} />
    </div>
  );
}

// ---------------------------------------------------------------------------

function Step({ n, id, title, count, hint, tone, action, children }: { n: number; id: string; title: string; count: number; hint?: string; tone?: 'danger'; action?: ReactNode; children: ReactNode }) {
  const danger = count > 0 && tone === 'danger';
  return (
    <section id={id} aria-labelledby={`${id}-titulo`} className="scroll-mt-20" data-step={id}>
      <div className="mb-2 flex items-start gap-3">
        <StepNumber n={n} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2.5">
            <h3 id={`${id}-titulo`} className={cx('silo-section-title', danger && 'text-danger')}>
              {title}
            </h3>
            <span className={cx('silo-count', danger && 'bg-danger/12 text-danger')}>{count}</span>
          </div>
          {hint ? <p className="text-[0.8rem] text-fg-3">{hint}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function StepNumber({ n }: { n: number }) {
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-surface-2 text-[0.75rem] font-semibold text-fg-3" aria-hidden>
      {n}
    </span>
  );
}

/** Filas de un paso. La API recorta las listas largas: se avisa cuántas faltan. */
function RowList({ total, children }: { total: number; children: ReactNode[] }) {
  return (
    <>
      <ul className="silo-list">{children}</ul>
      {total > children.length ? (
        <p className="mt-1 text-[0.8rem] text-fg-3 tabular-nums">
          Mostrando {children.length} de {total}
        </p>
      ) : null}
    </>
  );
}

function Clear({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-line px-4 py-3 text-[0.85rem] text-fg-3">{children}</p>;
}

type RowAction = 'done' | 'snooze' | 'archive' | 'confirm';

/** Fila de ítem con acciones rápidas; al resolverse se atenúa y la revisión se recarga. */
function ActionRow({ item, actions, showAge = false, showReview = true }: { item: Item; actions: RowAction[]; showAge?: boolean; showReview?: boolean }) {
  const { bump, scope } = useApp();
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
    <li>
      <article data-id={item.id} data-review-row className={cx(ITEM_ROW, 'items-start', leaving && 'card-leaving')}>
        <div role="link" tabIndex={0} className="min-w-0 flex-1 cursor-pointer" onClick={() => openItem(item.id)} onKeyDown={(e) => e.key === 'Enter' && openItem(item.id)}>
          <div className="leading-snug font-medium break-words text-fg">{item.title}</div>
          <ItemMeta item={item} showScope={scope === 'all'} showReview={showReview} />
          {showAge ? <div className="mt-1 text-[0.75rem] text-fg-3">Sin cambios hace {days} {days === 1 ? 'día' : 'días'}</div> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
          {actions.includes('confirm') ? (
            <Button size="sm" variant="ghost" icon={ThumbsUp} disabled={busy} onClick={() => void run({ confirm: true }, 'Confirmado', 'needs_review')} title="Confirmar clasificación" aria-label="Confirmar" className="px-2">
              <span className="hidden sm:inline">Confirmar</span>
            </Button>
          ) : null}
          {actions.includes('done') ? (
            <Button size="sm" variant="ghost" icon={Check} disabled={busy} onClick={() => void run({ status: 'done' }, 'Hecho', item.status)} title="Marcar hecho" aria-label="Marcar hecho" data-row-action="done" className="px-2">
              <span className="hidden sm:inline">Hecho</span>
            </Button>
          ) : null}
          {actions.includes('snooze') ? <SnoozeMenu item={item} onDone={() => setLeaving(true)} /> : null}
          {actions.includes('archive') ? (
            <Button size="sm" variant="ghost" icon={Archive} disabled={busy} onClick={() => void run({ status: 'archived' }, 'Archivado', item.status)} title="Archivar" aria-label="Archivar" data-row-action="archive" className="px-2 text-fg-3 hover:text-danger">
              <span className="hidden sm:inline">Archivar</span>
            </Button>
          ) : null}
        </div>
      </article>
    </li>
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
            <ul className="silo-list" data-testid="weekly-unassigned">
              {items.map((i) => (
                <li key={i.id}>
                  {i.kind === 'task' || i.kind === 'reminder' ? (
                    <ItemCard item={i} showProject={false} showScope={scope === 'all'} />
                  ) : (
                    <KnowledgeCard item={i} showProject={false} showScope={scope === 'all'} />
                  )}
                </li>
              ))}
            </ul>
            <a href="#biblioteca?proyecto=none" className="mt-2 inline-flex min-h-9 items-center gap-1 text-[0.82rem] font-medium text-fg-2 hover:text-accent">
              Ver todos en Memoria <ArrowRight className="size-3.5" aria-hidden />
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

function HealthRow({ project: p }: { project: ProjectHealth }) {
  const { scope } = useApp();
  const quiet = p.inactiveDays === null || p.inactiveDays >= STALE_DAYS;
  const meta = [
    scope === 'all' ? SCOPE_LABELS[p.scope] : '',
    `${p.openTasks} ${p.openTasks === 1 ? 'abierta' : 'abiertas'}`,
    `${p.knowledge} ${p.knowledge === 1 ? 'nota o doc' : 'notas y docs'}`,
    `${p.doneThisWeek} ${p.doneThisWeek === 1 ? 'cerrada' : 'cerradas'} esta semana`,
  ].filter(Boolean);
  return (
    <Row
      href={projectHref(p.slug)}
      icon={FolderClosed}
      tone={p.scope === 'work' ? 'work' : 'neutral'}
      title={p.name}
      meta={meta.join(' · ')}
      trailing={
        <span className={cx('text-[0.78rem] font-medium', quiet ? 'text-warn' : 'text-fg-3')}>
          {p.inactiveDays === null ? 'sin actividad' : p.inactiveDays === 0 ? 'activo hoy' : `hace ${p.inactiveDays} d`}
        </span>
      }
    />
  );
}

function DoneStep({ items, total }: { items: Item[]; total: number }) {
  const [open, setOpen] = useState(total > 0 && total <= 8);
  return (
    <section data-step="semanal-cerradas">
      <h3 className="mb-2">
        <button type="button" className="flex min-h-9 w-full items-center gap-3 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="weekly-done-toggle">
          <StepNumber n={6} />
          <span className="flex flex-1 items-center gap-2.5">
            <span className="silo-section-title">Lo que cerraste</span>
            <span className="silo-count">{total}</span>
          </span>
          <ChevronDown className={cx('size-4 text-fg-3 transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
      </h3>
      {open ? (
        items.length ? (
          <>
            <ul className="silo-list silo-list-dense" data-testid="weekly-done">
              {items.map((i) => (
                <li key={i.id}>
                  <Row href={`#item/${encodeURIComponent(i.id)}`} title={<span className="font-medium text-fg-2">{i.title}</span>} trailing={<span className="text-[0.78rem] font-medium text-fg-3">{formatDay(i.updated_at)}</span>} />
                </li>
              ))}
            </ul>
            {total > items.length ? (
              <p className="mt-1 text-[0.8rem] text-fg-3 tabular-nums">
                Mostrando {items.length} de {total}
              </p>
            ) : null}
          </>
        ) : (
          <Empty icon={CalendarCheck} title="Esta semana todavía no cerraste nada">
            Marcá algo como hecho y aparece acá.
          </Empty>
        )
      ) : null}
    </section>
  );
}
