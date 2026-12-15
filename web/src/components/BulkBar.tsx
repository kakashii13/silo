// Acciones en lote: barra flotante inferior (PATCH /api/items/bulk) con Deshacer, y el botón
// "Seleccionar" que activa el modo selección en cada vista.
import { Archive, Check, CheckCheck, Flag, FolderInput, Shapes, SquareCheck, Tag, X, Briefcase, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { bulkPatch, bulkRestore } from '../lib/api';
import { useApp } from '../lib/app';
import { KIND_LABELS, PRIORITY_LABELS, SCOPE_LABELS } from '../lib/format';
import type { Selection } from '../lib/selection';
import type { BulkPatch, Kind, Priority, Scope } from '../lib/types';
import { useToast } from './Toast';
import { Button, cx, KIND_ICONS } from './ui';

/** Botones del toolbar: "Seleccionar" ↔ "Seleccionar visibles (N)" + "Cancelar". */
export function SelectToggle({ selection, visibleIds }: { selection: Selection; visibleIds: string[] }) {
  if (!selection.active) {
    return (
      <Button size="sm" variant="ghost" icon={SquareCheck} onClick={selection.start} data-testid="select-mode" title="Seleccionar varios (Esc para salir)">
        <span className="hidden sm:inline">Seleccionar</span>
      </Button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" icon={CheckCheck} onClick={() => selection.setMany(visibleIds)} disabled={!visibleIds.length} data-testid="select-visible">
        <span className="hidden sm:inline">Seleccionar visibles</span>
        <span className="tabular-nums sm:hidden">{visibleIds.length}</span>
      </Button>
      <Button size="sm" variant="ghost" icon={X} onClick={selection.exit} data-testid="select-cancel">
        Cancelar
      </Button>
    </span>
  );
}

type Panel = 'move' | 'scope' | 'kind' | 'priority' | 'tag' | null;
type MoveScope = 'inherit' | Scope;

const KINDS: Kind[] = ['task', 'reminder', 'note', 'doc', 'idea'];
const PRIORITIES: Priority[] = ['high', 'normal', 'low'];

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function BulkBar({ selection, visibleIds, onApplied }: { selection: Selection; visibleIds: string[]; onApplied?: () => void }) {
  const { projects, bump } = useApp();
  const { toast, toastError } = useToast();
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [moveScope, setMoveScope] = useState<MoveScope>('inherit');
  const [tag, setTag] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  // Popover: Esc y clic afuera lo cierran (sin salir del modo selección).
  useEffect(() => {
    if (!panel) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setPanel(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPanel(null);
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [panel]);

  if (selection.count === 0) return null;
  const count = selection.count;

  const apply = async (patch: BulkPatch, label: string) => {
    if (busy) return;
    setBusy(true);
    setPanel(null);
    try {
      const res = await bulkPatch([...selection.ids], patch);
      selection.exit();
      bump();
      onApplied?.();
      const msg = res.updated ? `${label} · ${plural(res.updated, 'ítem', 'ítems')}` : 'Sin cambios';
      toast(
        msg,
        res.previous.length
          ? {
              label: 'Deshacer',
              run: async () => {
                try {
                  await bulkRestore(res.previous);
                  toast(`Restaurado · ${plural(res.previous.length, 'ítem', 'ítems')}`);
                  bump();
                } catch (err) {
                  toastError(err);
                }
              },
            }
          : undefined,
      );
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  const move = () => {
    const target = projectId === 'none' ? null : projectId;
    const project = target ? projects.find((p) => p.id === target) : null;
    const patch: BulkPatch = { project_id: target };
    if (target && moveScope === 'inherit') patch.inherit_project_scope = true;
    if (moveScope !== 'inherit') patch.scope = moveScope;
    void apply(patch, project ? `Movidos a ${project.name}` : 'Sin proyecto');
  };

  const tagValue = tag.trim().replace(/^#/, '').toLowerCase();

  const actions: Array<{ key: Exclude<Panel, null>; label: string; icon: LucideIcon }> = [
    { key: 'move', label: 'Mover', icon: FolderInput },
    { key: 'scope', label: 'Ámbito', icon: Briefcase },
    { key: 'kind', label: 'Tipo', icon: Shapes },
    { key: 'priority', label: 'Prioridad', icon: Flag },
    { key: 'tag', label: 'Etiqueta', icon: Tag },
  ];

  return (
    <>
    {/* Espacio para que la barra fija no tape el final de la lista. */}
    <div className="h-28 md:h-16" aria-hidden />
    <div
      ref={ref}
      className="pointer-events-none fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom)+0.5rem)] z-[45] px-3 md:bottom-5 md:pl-64"
      data-testid="bulk-bar"
      data-bulk-bar
    >
      <div className="pointer-events-auto relative mx-auto w-full max-w-5xl">
        {panel ? (
          <div
            data-bulk-popover
            role="dialog"
            aria-label="Acción en lote"
            className="absolute inset-x-0 bottom-full mb-2 rounded-2xl border border-line bg-surface p-3 shadow-pop"
          >
            {panel === 'move' ? (
              <div className="flex flex-col gap-2.5">
                <label className="flex flex-col gap-1">
                  <span className="text-[0.75rem] font-medium text-fg-3">Proyecto destino</span>
                  <select className="input" aria-label="Proyecto destino" value={projectId} onChange={(e) => setProjectId(e.target.value)} data-testid="bulk-project">
                    <option value="">Elegí un proyecto…</option>
                    <option value="none">Sin proyecto</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {SCOPE_LABELS[p.scope]}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Ámbito al mover">
                  {(
                    [
                      ['inherit', projectId && projectId !== 'none' ? 'Heredar del proyecto' : 'Mantener ámbito'],
                      ['work', 'Trabajo'],
                      ['personal', 'Personal'],
                    ] as Array<[MoveScope, string]>
                  ).map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={moveScope === v}
                      onClick={() => setMoveScope(v)}
                      className={cx(
                        'h-7 rounded-full border px-2.5 text-[0.78rem] font-medium',
                        moveScope === v ? 'border-accent/40 bg-accent/12 text-accent' : 'border-line text-fg-2 hover:text-fg',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                  <span className="flex-1" />
                  <Button size="sm" variant="primary" disabled={!projectId || busy} onClick={move} data-testid="bulk-move-apply">
                    Mover {count}
                  </Button>
                </div>
              </div>
            ) : null}
            {panel === 'scope' ? (
              <PanelButtons>
                {(['work', 'personal'] as const).map((sc) => (
                  <Button key={sc} size="sm" onClick={() => void apply({ scope: sc }, SCOPE_LABELS[sc])}>
                    {SCOPE_LABELS[sc]}
                  </Button>
                ))}
              </PanelButtons>
            ) : null}
            {panel === 'kind' ? (
              <PanelButtons>
                {KINDS.map((k) => (
                  <Button key={k} size="sm" icon={KIND_ICONS[k]} onClick={() => void apply({ kind: k }, KIND_LABELS[k])}>
                    {KIND_LABELS[k]}
                  </Button>
                ))}
              </PanelButtons>
            ) : null}
            {panel === 'priority' ? (
              <PanelButtons>
                {PRIORITIES.map((p) => (
                  <Button key={p} size="sm" onClick={() => void apply({ priority: p }, `Prioridad ${PRIORITY_LABELS[p].toLowerCase()}`)}>
                    {PRIORITY_LABELS[p]}
                  </Button>
                ))}
              </PanelButtons>
            ) : null}
            {panel === 'tag' ? (
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (tagValue) void apply({ add_tags: [tagValue] }, `#${tagValue} agregada`);
                }}
              >
                <input
                  className="input h-8 min-w-0 flex-1 py-0"
                  placeholder="etiqueta"
                  aria-label="Etiqueta"
                  maxLength={80}
                  autoFocus
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  data-testid="bulk-tag-input"
                />
                <Button size="sm" variant="primary" type="submit" disabled={!tagValue}>
                  Agregar
                </Button>
                <Button size="sm" variant="ghost" disabled={!tagValue} onClick={() => void apply({ remove_tags: [tagValue] }, `#${tagValue} quitada`)}>
                  Quitar
                </Button>
              </form>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-2 rounded-2xl border border-line-strong bg-surface/95 p-2 shadow-pop backdrop-blur-md xl:flex-row xl:items-center">
          <div className="flex items-center gap-1 pl-1">
            <span className="mr-1 text-[0.86rem] font-semibold whitespace-nowrap text-fg tabular-nums" data-testid="bulk-count">
              {plural(count, 'seleccionado', 'seleccionados')}
            </span>
            <Button size="sm" variant="ghost" onClick={() => selection.setMany(visibleIds)} title="Seleccionar todos los visibles">
              Todos
            </Button>
            <Button size="sm" variant="ghost" onClick={selection.clear}>
              Limpiar
            </Button>
            <button type="button" aria-label="Salir de la selección (Esc)" title="Salir (Esc)" onClick={selection.exit} className="ml-auto grid size-8 place-items-center rounded-lg text-fg-3 hover:bg-hover hover:text-fg xl:hidden">
              <X className="size-4" aria-hidden />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1 xl:ml-auto">
            {actions.map((a) => (
              <Button
                key={a.key}
                size="sm"
                variant={panel === a.key ? 'secondary' : 'ghost'}
                icon={a.icon}
                aria-expanded={panel === a.key}
                disabled={busy}
                onClick={() => setPanel((p) => (p === a.key ? null : a.key))}
                data-bulk-action={a.key}
                className="px-2"
              >
                {a.label}
              </Button>
            ))}
            <Button size="sm" variant="ghost" icon={Check} disabled={busy} onClick={() => void apply({ status: 'done' }, 'Hecho')} data-bulk-action="done" className="px-2">
              Hecho
            </Button>
            <Button size="sm" variant="danger" icon={Archive} disabled={busy} onClick={() => void apply({ status: 'archived' }, 'Archivado')} data-bulk-action="archive" className="px-2">
              Archivar
            </Button>
            <button type="button" aria-label="Salir de la selección (Esc)" title="Salir (Esc)" onClick={selection.exit} className="hidden size-8 place-items-center rounded-lg text-fg-3 hover:bg-hover hover:text-fg xl:grid">
              <X className="size-4" aria-hidden />
            </button>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}

function PanelButtons({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-1.5">{children}</div>;
}
