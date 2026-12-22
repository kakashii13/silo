// Encargos: trabajo delegado que Silo sigue hasta terminarlo o necesitar una decisión. Lista, alta y detalle.
import { ArrowLeft, Ban, Check, Circle, ClipboardCheck, FlaskConical, Loader2, Pencil, Plus, RotateCcw, Send, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { EncargoForm, type EncargoBody } from '../components/EncargoForm';
import { EncargoResult } from '../components/EncargoResult';
import { EncargoRow } from '../components/EncargoRow';
import { LoadError } from '../components/LoadState';
import { SiloAskButton } from '../components/SiloPanel';
import { useToast } from '../components/Toast';
import { Badge, Button, cx, Empty, ErrorBox, Field, Loading, Notice, PageHeader, SectionHead } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/app';
import { encargoContext } from '../lib/contextos';
import { createEncargoRequestGuard, type EncargoRequestGuard } from '../lib/encargoRequest';
import {
  areasFor,
  byUpdated,
  canCancel,
  canEdit,
  canRetry,
  encargoHref,
  encargosPath,
  errorDelay,
  formatPrice,
  NEW_DRAFT,
  noteOf,
  refreshDelay,
  specLabel,
  STATUS_META,
  toDraft,
  type Encargo,
  type EncargoAction,
  type EncargoArea,
  type EncargoStatus,
  type EncargoSummary,
} from '../lib/encargos.js';
import { formatWhen, SCOPE_LABELS } from '../lib/format';
import { useLive } from '../lib/live';
import { go } from '../lib/router';
import { useSiloContext } from '../lib/silo';

const errorText = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Algo salió mal');

function StatusBadge({ status }: { status: EncargoStatus }) {
  const m = STATUS_META[status];
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

export function Encargos({ open }: { open?: { area: EncargoArea; id: string } | undefined }) {
  if (!open) return <EncargosList />;
  return <EncargoDetail key={`${open.area}/${open.id}`} area={open.area} id={open.id} />;
}

// ---------------------------------------------------------------------------
// Lista y alta
// ---------------------------------------------------------------------------

type ListData = { items: EncargoSummary[]; failed: Array<{ area: EncargoArea; message: string; status: number }> };

async function loadList(areas: EncargoArea[]): Promise<ListData> {
  const results = await Promise.allSettled(areas.map((a) => api<{ items: EncargoSummary[] }>(encargosPath(a))));
  const out: ListData = { items: [], failed: [] };
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') out.items.push(...r.value.items);
    else out.failed.push({ area: areas[i]!, message: errorText(r.reason), status: r.reason instanceof ApiError ? r.reason.status : 0 });
  });
  // Si no respondió ninguno es un error de la vista: se conserva lo último visto.
  if (out.failed.length === areas.length) throw new ApiError(out.failed[0]!.message, out.failed[0]!.status);
  out.items = byUpdated(out.items);
  return out;
}

function listDelay(d: ListData): number | null {
  const waits = [refreshDelay(d.items.map((i) => i.status)), ...d.failed.map((f) => errorDelay(f.status, 3))].filter((n) => n !== null);
  return waits.length ? Math.min(...waits) : null;
}

function EncargosList() {
  const { scope } = useApp();
  const [creating, setCreating] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      {creating ? (
        <CreateEncargo onClose={() => setCreating(false)} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-56 text-sm text-fg-3">Pedile a Silo que compare precios. Sólo busca y compara: no compra ni reserva.</p>
          <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
            Nuevo encargo
          </Button>
        </div>
      )}
      <ListBody key={scope} areas={areasFor(scope)} />
    </div>
  );
}

function ListBody({ areas }: { areas: EncargoArea[] }) {
  const { version } = useApp();
  const { data, error, reload } = useLive(() => loadList(areas), listDelay, [version]);
  if (!data) {
    if (!error) return <Loading label="Cargando encargos…" />;
    return <LoadError message={error.message} onRetry={reload} />;
  }
  return (
    <>
      {error ? <LoadError message={`${error.message}.`} stale onRetry={reload} /> : null}
      {data.failed.map((f) => (
        <LoadError key={f.area} message={`No se pudieron cargar los encargos de ${SCOPE_LABELS[f.area]}: ${f.message}`} onRetry={reload} />
      ))}
      {data.items.length ? (
        <ul className="silo-list">
          {data.items.map((e) => (
            <li key={`${e.area}/${e.id}`}>
              <EncargoRow encargo={e} showScope={areas.length > 1} />
            </li>
          ))}
        </ul>
      ) : data.failed.length ? null : (
        <Empty icon={ClipboardCheck} title="Todavía no hay encargos">
          Empezá con una comparación de precios de una MacBook.
        </Empty>
      )}
    </>
  );
}

function CreateEncargo({ onClose }: { onClose: () => void }) {
  const { scope } = useApp();
  const { toast } = useToast();
  const [chosen, setChosen] = useState<EncargoArea>('personal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = scope === 'all' ? chosen : scope;
  const guardRef = useRef<EncargoRequestGuard | null>(null);
  if (!guardRef.current) guardRef.current = createEncargoRequestGuard();

  const create = async (body: EncargoBody) => {
    const requestId = guardRef.current!.begin({ area, ...body });
    if (!requestId) return;
    setBusy(true);
    setError(null);
    try {
      const { item } = await api<{ item: Encargo }>(encargosPath(area), { method: 'POST', body: { ...body, requestId } });
      guardRef.current!.succeed();
      toast('Encargo creado');
      go(encargoHref(item));
    } catch (e) {
      guardRef.current!.fail();
      setError(
        e instanceof ApiError && e.status === 0
          ? 'Se cortó la conexión. Conservamos tu pedido: podés reintentar sin duplicarlo.'
          : errorText(e),
      );
      setBusy(false);
    }
  };

  return (
    <section aria-label="Nuevo encargo" className="silo-card rounded-2xl p-4 md:p-5">
      <h2 className="silo-section-title mb-3">Comparar precios de una MacBook</h2>
      <EncargoForm initial={NEW_DRAFT} submitLabel="Crear encargo" busy={busy} error={error} onSubmit={(b) => void create(b)} onCancel={onClose}>
        <Notice tone="warn" icon={FlaskConical}>
          Función en prueba: puede usar ofertas ficticias. Si es así, el resultado lo indica.
        </Notice>
        {scope === 'all' ? (
          <Field label="Ámbito">
            <select className="input" value={chosen} onChange={(e) => setChosen(e.target.value as EncargoArea)}>
              <option value="personal">Personal</option>
              <option value="work">Trabajo</option>
            </select>
          </Field>
        ) : (
          <p className="text-[0.82rem] text-fg-3">Se crea en {SCOPE_LABELS[area]}.</p>
        )}
      </EncargoForm>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Detalle
// ---------------------------------------------------------------------------

function EncargoDetail({ area, id }: { area: EncargoArea; id: string }) {
  const { version } = useApp();
  const { toast } = useToast();
  const { data: item, error, reload, put } = useLive(
    () => api<{ item: Encargo }>(encargosPath(area, id)).then((r) => r.item),
    (e) => refreshDelay([e.status]),
    [version],
  );
  const [busy, setBusy] = useState<EncargoAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  /** Revisión que se leyó al abrir la edición; null = cerrada. */
  const [editing, setEditing] = useState<number | null>(null);
  const missing = error instanceof ApiError && error.status === 404;
  const own = item && !missing && item.id === id && item.area === area ? item : null;
  const { ask } = useSiloContext(own ? encargoContext(own, Boolean(error)) : null);

  const fromActivity = new URLSearchParams(location.hash.split('?')[1]).get('desde') === 'actividad';
  const back = (
    <a href={fromActivity ? '#actividad' : '#encargos'} className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm text-fg-3 hover:text-fg md:min-h-8 [@media(pointer:coarse)]:min-h-11">
      <ArrowLeft className="size-4" aria-hidden />
      {fromActivity ? 'Actividad' : 'Encargos'}
    </a>
  );
  if (!item || missing) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        {missing ? (
          <Empty icon={ClipboardCheck} title={`No encontramos este encargo en ${SCOPE_LABELS[area]}`}>
            <p className="mb-3">Puede haber sido eliminado o pertenecer a otro ámbito.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={reload}>Actualizar</Button>
              <Button variant="primary" onClick={() => go('#encargos')}>
                Ver encargos
              </Button>
            </div>
          </Empty>
        ) : error ? (
          <LoadError message={error.message} onRetry={reload} />
        ) : (
          <Loading label="Cargando encargo…" />
        )}
      </div>
    );
  }

  const act = async (action: EncargoAction, body: { revision: number; answer?: string } & Partial<EncargoBody>, done: string): Promise<boolean> => {
    setBusy(action);
    setActionError(null);
    try {
      const res = await api<{ item: Encargo }>(encargosPath(area, id, action), { method: 'POST', body });
      put(res.item);
      toast(done);
      return true;
    } catch (e) {
      const status = e instanceof ApiError ? e.status : null;
      setActionError(
        status === 409
          ? 'El encargo cambió mientras lo mirabas y no se aplicó tu acción. Ya cargamos la versión actual: revisala y volvé a intentar.'
          : status === 0
            ? 'Se cortó la conexión y no sabemos si la acción se aplicó. Revisá el estado antes de repetirla.'
            : errorText(e),
      );
      if (status === 409 || status === 0) reload();
      return false;
    } finally {
      setBusy(null);
    }
  };

  const { status, revision } = item;
  return (
    <div className="flex flex-col gap-5">
      {back}
      {error ? <LoadError message={`${error.message}.`} stale onRetry={reload} /> : null}

      <header>
        <PageHeader className="!mb-2" eyebrow={`${SCOPE_LABELS[item.area]} / Encargo`} title={item.title} />
        <div className="flex flex-wrap items-center gap-2 text-[0.8rem] text-fg-3" role="status">
          <StatusBadge status={status} />
          <span>Actualizado {formatWhen(item.updatedAt)}</span>
        </div>
        {/* Al terminar, la nota repite el resumen del resultado. */}
        {!item.result && noteOf(item) ? <p className="mt-2 break-words text-fg-2">{noteOf(item)}</p> : null}
      </header>

      {actionError ? (
        <div role="alert" className="flex flex-col gap-2">
          <ErrorBox>{actionError}</ErrorBox>
          <Button size="sm" variant="ghost" className="self-start" onClick={reload}>
            Actualizar
          </Button>
        </div>
      ) : null}

      {status === 'waiting' ? (
        <AnswerForm key={item.question ?? ''} question={item.question} busy={busy === 'answer'} disabled={busy !== null} onSend={(answer) => act('answer', { revision, answer }, 'Respuesta enviada')} />
      ) : null}

      <div className="flex flex-wrap gap-2 empty:hidden">
        {canRetry(status) ? (
          <Button variant="primary" icon={RotateCcw} loading={busy === 'retry'} disabled={busy !== null} onClick={() => void act('retry', { revision }, 'Encargo reintentado')}>
            Reintentar
          </Button>
        ) : null}
        {canEdit(status) && editing === null ? (
          <Button icon={Pencil} disabled={busy !== null} onClick={() => setEditing(revision)}>
            Editar pedido
          </Button>
        ) : null}
        {canCancel(status) ? (
          <Button
            variant="danger"
            icon={Ban}
            loading={busy === 'cancel'}
            disabled={busy !== null}
            onClick={() => {
              if (confirm('¿Cancelar este encargo? Silo deja de trabajar en él.')) void act('cancel', { revision }, 'Encargo cancelado');
            }}
          >
            Cancelar encargo
          </Button>
        ) : null}
        {own ? <SiloAskButton onAsk={() => ask(own.result ? 'barata' : 'estado')}>{own.result ? '¿Cuál es la opción más barata?' : '¿En qué estado está?'}</SiloAskButton> : null}
      </div>

      {item.result ? <EncargoResult result={item.result} /> : null}
      {editing === null ? (
        <Request item={item} />
      ) : (
        <section aria-label="Editar pedido" className="silo-card rounded-2xl p-4 md:p-5">
          <EncargoForm
            initial={toDraft(item.goal, item.constraints)}
            submitLabel="Guardar cambios"
            busy={busy === 'edit'}
            locked={editing !== revision || !canEdit(status) || busy !== null}
            onCancel={() => setEditing(null)}
            onSubmit={(body) => void act('edit', { revision: editing, ...body }, 'Pedido actualizado').then((ok) => ok && setEditing(null))}
          >
            {!canEdit(status) ? (
              <ErrorBox>El encargo ya terminó: estos cambios no se pueden guardar.</ErrorBox>
            ) : editing !== revision ? (
              <div role="alert" className="flex flex-col gap-3 rounded-xl border border-warn/40 bg-warn/8 p-3 text-sm">
                <p className="text-warn">El pedido cambió desde que empezaste a editar. Esta es la versión actual:</p>
                <Request item={item} />
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setEditing(revision)}>
                    Reemplazarla con la mía
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                    Descartar mis cambios
                  </Button>
                </div>
              </div>
            ) : null}
          </EncargoForm>
        </section>
      )}

      <Steps item={item} />
      <History item={item} />
    </div>
  );
}

function AnswerForm({ question, busy, disabled, onSend }: { question: string | null; busy: boolean; disabled: boolean; onSend: (answer: string) => Promise<boolean> }) {
  const [answer, setAnswer] = useState('');
  const text = answer.trim();
  return (
    <form
      className="silo-card flex flex-col gap-3 rounded-2xl !border-warn/40 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (text && !disabled) void onSend(text).then((ok) => ok && setAnswer(''));
      }}
    >
      <p className="font-medium break-words whitespace-pre-line">{question ?? 'Silo necesita un dato más para seguir.'}</p>
      <Field label="Tu respuesta">
        <textarea className="input resize-y" rows={2} maxLength={2000} value={answer} onChange={(e) => setAnswer(e.target.value)} />
      </Field>
      <Button type="submit" variant="primary" icon={Send} className="self-end" loading={busy} disabled={disabled || !text}>
        Responder
      </Button>
    </form>
  );
}

function Request({ item }: { item: Encargo }) {
  const c = item.constraints;
  const limits = [
    c.maxPrice === undefined ? null : `Hasta ${c.currency ? formatPrice(c.maxPrice, c.currency) : `${c.maxPrice} (moneda sin indicar)`}`,
    c.maxPrice === undefined && c.currency ? `Moneda: ${c.currency}` : null,
    ...Object.entries(c.required ?? {}).map(([k, v]) => `${specLabel(k)}: ${v}`),
  ].filter((v) => v !== null);
  return (
    <section aria-label="Pedido">
      <SectionHead title="Pedido" />
      <p className="break-words whitespace-pre-line">{item.goal}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">{limits.length ? limits.map((l) => <Badge key={l}>{l}</Badge>) : <span className="text-[0.82rem] text-fg-3">Sin restricciones</span>}</div>
    </section>
  );
}

const STEP_META = {
  pending: { icon: Circle, label: 'Pendiente', className: 'text-fg-3' },
  running: { icon: Loader2, label: 'En curso', className: 'animate-spin text-accent' },
  done: { icon: Check, label: 'Hecho', className: 'text-ok' },
  failed: { icon: X, label: 'Falló', className: 'text-danger' },
} as const;

function Steps({ item }: { item: Encargo }) {
  if (!item.steps.length) return null;
  return (
    <section aria-label="Pasos">
      <SectionHead title="Pasos">
        <span className="text-[0.78rem] text-fg-3 tabular-nums">
          {item.stepsDone} de {item.stepsTotal}
        </span>
      </SectionHead>
      <ol className="silo-list">
        {item.steps.map((s) => {
          const m = STEP_META[s.status];
          return (
            <li key={s.key} className="flex items-start gap-3 py-3">
              <m.icon className={cx('mt-1 size-4 shrink-0', m.className)} aria-hidden />
              <div className="min-w-0">
                <p className={cx('break-words', s.status === 'pending' && 'text-fg-3')}>{s.title}</p>
                {s.detail ? <p className="text-[0.85rem] break-words text-fg-2">{s.detail}</p> : null}
                <p className="text-[0.76rem] text-fg-3">
                  {m.label}
                  {s.finishedAt ?? s.startedAt ? ` · ${formatWhen(s.finishedAt ?? s.startedAt)}` : ''}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function History({ item }: { item: Encargo }) {
  if (!item.events.length) return null;
  return (
    <details className="rounded-xl border border-line px-4 py-3">
      <summary className="-mx-4 -my-3 flex min-h-11 cursor-pointer items-center px-4 py-3 text-sm font-medium text-fg-2 md:min-h-0 [@media(pointer:coarse)]:min-h-11">Historial ({item.events.length})</summary>
      <ol className="mt-3 flex flex-col gap-2 text-sm">
        {[...item.events].reverse().map((e, i) => (
          <li key={i} className="flex flex-col sm:flex-row sm:gap-3">
            <time dateTime={e.at} className="shrink-0 text-[0.78rem] text-fg-3 tabular-nums sm:w-32 sm:pt-0.5">
              {formatWhen(e.at)}
            </time>
            <span className="min-w-0 break-words text-fg-2">{e.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
