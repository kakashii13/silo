// Creación directa de ítems (POST /api/items), sin pasar por la IA: tipo, título, proyecto, ámbito,
// prioridad, fecha, etiquetas y contenido Markdown opcional.
import { CalendarPlus, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useApp, type CreateDefaults } from '../lib/app';
import { KIND_LABELS, splitList, truncate } from '../lib/format';
import { openItem } from '../lib/router';
import type { Item, Kind, Priority, Scope } from '../lib/types';
import { useToast } from './Toast';
import { Button, cx, Field, IconButton, KIND_ICONS } from './ui';

const KIND_ORDER: Kind[] = ['note', 'task', 'doc', 'idea', 'reminder'];
const DATED_KINDS: Kind[] = ['task', 'reminder'];

export function CreateItemModal() {
  const { createDefaults, closeCreateModal } = useApp();
  if (!createDefaults) return null;
  // `key` nuevo por apertura: el formulario arranca limpio con los defaults recibidos.
  return <CreateItemForm defaults={createDefaults} onClose={closeCreateModal} />;
}

function CreateItemForm({ defaults, onClose }: { defaults: CreateDefaults; onClose: () => void }) {
  const { projects, scope: globalScope, bump, projectById } = useApp();
  const { toast, toastError } = useToast();
  const initialProject = defaults.projectId ? projectById(defaults.projectId) : null;
  const [kind, setKind] = useState<Kind>(defaults.kind ?? 'note');
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState<string>(defaults.projectId ?? '');
  const [scope, setScope] = useState<Scope>(defaults.scope ?? initialProject?.scope ?? (globalScope === 'all' ? 'personal' : globalScope));
  const [scopeTouched, setScopeTouched] = useState(Boolean(defaults.scope));
  const [priority, setPriority] = useState<Priority>('normal');
  const [due, setDue] = useState('');
  const [showDate, setShowDate] = useState(false);
  const [tags, setTags] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const dated = DATED_KINDS.includes(kind) || showDate;

  useEffect(() => {
    window.setTimeout(() => titleRef.current?.focus(), 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const onProject = (id: string) => {
    setProjectId(id);
    const p = projects.find((x) => x.id === id);
    if (p && !scopeTouched) setScope(p.scope);
  };

  const submit = async () => {
    const t = title.trim();
    if (!t || busy) return;
    setBusy(true);
    try {
      const res = await api<{ item: Item }>('/items', {
        method: 'POST',
        body: {
          title: t,
          kind,
          scope,
          priority,
          project_id: projectId || null,
          tags: splitList(tags),
          ...(body.trim() ? { body_md: body } : {}),
          ...(dated && due ? { due_at: due } : {}),
        },
      });
      bump();
      onClose();
      const item = res.item;
      if (DATED_KINDS.includes(item.kind)) {
        toast(`Creado · ${truncate(item.title, 40)}`, { label: 'Abrir', run: () => openItem(item.id) });
      } else {
        openItem(item.id);
      }
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  const grouped = (['work', 'personal'] as const).map((sc) => ({ sc, list: projects.filter((p) => p.scope === sc) }));

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto px-4 py-[8vh]" data-modal-open>
      <button type="button" aria-label="Cerrar" className="fixed inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} />
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-title"
        data-testid="create-modal"
        className="relative w-full max-w-xl rounded-2xl border border-line bg-surface p-5 shadow-pop"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void submit();
          }
        }}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 id="create-title" className="text-[1rem] font-semibold">
            Nuevo ítem
          </h2>
          <IconButton icon={X} label="Cerrar (Esc)" onClick={onClose} />
        </div>

        <div role="radiogroup" aria-label="Tipo" className="mb-3 flex flex-wrap gap-1.5">
          {KIND_ORDER.map((k) => {
            const Icon = KIND_ICONS[k];
            return (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => setKind(k)}
                className={cx(
                  'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[0.82rem] font-medium transition-colors',
                  kind === k ? 'border-accent/40 bg-accent/12 text-accent' : 'border-line bg-surface text-fg-2 hover:border-line-strong hover:text-fg',
                )}
              >
                <Icon className="size-3.5" aria-hidden />
                {KIND_LABELS[k]}
              </button>
            );
          })}
        </div>

        <input
          ref={titleRef}
          className="input text-[1rem] font-medium"
          placeholder={kind === 'task' ? '¿Qué hay que hacer?' : kind === 'reminder' ? '¿Qué hay que recordar?' : 'Título'}
          aria-label="Título"
          maxLength={200}
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />

        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <Field label="Proyecto" className="col-span-2 sm:col-span-1">
            <select className="input" value={projectId} onChange={(e) => onProject(e.target.value)} aria-label="Proyecto">
              <option value="">Sin proyecto</option>
              {grouped.map(({ sc, list }) =>
                list.length ? (
                  <optgroup key={sc} label={sc === 'work' ? 'Trabajo' : 'Personal'}>
                    {list.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null,
              )}
            </select>
          </Field>
          <Field label="Ámbito">
            <select
              className="input"
              value={scope}
              onChange={(e) => {
                setScope(e.target.value as Scope);
                setScopeTouched(true);
              }}
            >
              <option value="work">Trabajo</option>
              <option value="personal">Personal</option>
            </select>
          </Field>
          <Field label="Prioridad">
            <select className="input" value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
              <option value="high">Alta</option>
              <option value="normal">Normal</option>
              <option value="low">Baja</option>
            </select>
          </Field>
          {dated ? (
            <Field label="Fecha" className="col-span-2 sm:col-span-1">
              <input type="datetime-local" className="input" value={due} onChange={(e) => setDue(e.target.value)} />
            </Field>
          ) : null}
          <Field label="Etiquetas (separadas por coma)" className={dated ? 'col-span-2' : 'col-span-2 sm:col-span-3'}>
            <input className="input" placeholder="ideas, lectura" value={tags} onChange={(e) => setTags(e.target.value)} />
          </Field>
        </div>
        {!dated ? (
          <button type="button" className="mt-2 inline-flex items-center gap-1.5 text-[0.8rem] font-medium text-fg-3 hover:text-fg" onClick={() => setShowDate(true)}>
            <CalendarPlus className="size-3.5" aria-hidden />
            Agregar fecha
          </button>
        ) : null}

        <Field label="Contenido (Markdown, opcional)" className="mt-3">
          <textarea
            className="input resize-y font-mono text-[0.85rem] leading-relaxed"
            rows={kind === 'task' || kind === 'reminder' ? 3 : 6}
            maxLength={50000}
            placeholder={kind === 'task' ? '- [ ] primer paso' : '## Ideas\n\nEscribí libremente…'}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </Field>

        <div className="mt-4 flex items-center justify-end gap-2">
          <span className="mr-auto hidden text-[0.75rem] text-fg-3 sm:inline">
            Sin IA · <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd>
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" icon={Plus} loading={busy} disabled={!title.trim()}>
            Crear
          </Button>
        </div>
      </form>
    </div>
  );
}
