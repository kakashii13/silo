// Gestión de proyectos (drawer): editar nombre/ámbito/alias/descripción, archivar/reactivar con Deshacer.
import { Archive, FolderKanban, FolderPlus, Pencil, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { SCOPE_LABELS, splitList, truncate } from '../lib/format';
import type { Project, Scope } from '../lib/types';
import { useToast } from './Toast';
import { Badge, Button, Empty, ErrorBox, Field, IconButton, Loading, Row, SectionHead } from './ui';

export function ProjectsManager({ onClose, onArchived }: { onClose: () => void; onArchived: (id: string) => void }) {
  const { reloadProjects, bump } = useApp();
  const { toast, toastError } = useToast();
  const [list, setList] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const panelRef = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await api<{ projects: Project[] }>('/projects?includeInactive=true');
      setList(data.projects);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error');
    }
  }, []);

  useEffect(() => {
    void refresh();
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [refresh, onClose]);

  const patchProject = async (id: string, body: Record<string, unknown>) => {
    await api(`/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body });
    if (body.is_active === false) onArchived(id);
    await Promise.all([reloadProjects(), refresh()]);
    bump();
  };

  const setActive = async (p: Project, active: boolean) => {
    try {
      await patchProject(p.id, { is_active: active });
      if (active) toast(`“${truncate(p.name, 40)}” reactivado`);
      else
        toast(`“${truncate(p.name, 40)}” archivado`, {
          label: 'Deshacer',
          run: async () => {
            try {
              await patchProject(p.id, { is_active: true });
              toast('Proyecto restaurado');
            } catch (err) {
              toastError(err);
            }
          },
        });
    } catch (err) {
      toastError(err);
    }
  };

  const visible = (list ?? []).filter((p) => showArchived || p.is_active);
  const archivedCount = (list ?? []).filter((p) => !p.is_active).length;

  return (
    <div className="fixed inset-0 z-50" data-modal-open>
      <button type="button" aria-label="Cerrar" className="absolute inset-0 bg-black/45" onClick={onClose} />
      <section ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="pm-title" className="absolute inset-y-0 right-0 flex h-dvh w-[min(480px,100vw)] flex-col border-l border-line bg-canvas shadow-pop outline-none">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-line px-4">
          <h2 id="pm-title" className="flex items-center gap-2 text-[0.95rem] font-semibold">
            <FolderKanban className="size-4 text-fg-3" aria-hidden />
            Gestionar proyectos
          </h2>
          <IconButton icon={X} label="Cerrar (Esc)" onClick={onClose} />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mb-4">
            {creating ? (
              <NewProjectForm
                onCancel={() => setCreating(false)}
                onCreated={async () => {
                  setCreating(false);
                  await refresh();
                }}
              />
            ) : (
              <Button size="sm" icon={FolderPlus} onClick={() => setCreating(true)}>
                Nuevo proyecto
              </Button>
            )}
          </div>
          <label className="mb-4 flex min-h-10 cursor-pointer items-center gap-2 text-sm text-fg-2 sm:min-h-0">
            <input type="checkbox" aria-label="Mostrar proyectos archivados" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="size-4 accent-[var(--accent)]" />
            Mostrar archivados{archivedCount ? ` (${archivedCount})` : ''}
          </label>
          {error ? <ErrorBox>{error}</ErrorBox> : null}
          {!list && !error ? <Loading /> : null}
          {list && !visible.length ? <Empty icon={FolderKanban} title="Todavía no hay proyectos" /> : null}
          {(['work', 'personal'] as const).map((scope) => {
            const group = visible.filter((p) => p.scope === scope).sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name, 'es'));
            if (!group.length) return null;
            return (
              <div key={scope} className="mb-6">
                <SectionHead title={SCOPE_LABELS[scope]} count={group.length} />
                <ul className="silo-list">
                  {group.map((p) =>
                    editingId === p.id ? (
                      <li key={p.id} className="py-2">
                        <ProjectEditForm
                          project={p}
                          onCancel={() => setEditingId(null)}
                          onSave={async (body) => {
                            try {
                              await patchProject(p.id, body);
                              setEditingId(null);
                              toast('Proyecto actualizado');
                            } catch (err) {
                              toastError(err);
                            }
                          }}
                        />
                      </li>
                    ) : (
                      <li key={p.id} className={`flex flex-wrap items-center gap-2 py-1 ${p.is_active ? '' : 'opacity-65'}`}>
                        <Row
                          className="min-w-0 flex-1"
                          icon={FolderKanban}
                          tone={scope === 'work' ? 'work' : 'accent'}
                          title={
                            <span className="flex flex-wrap items-center gap-2">
                              <span>{p.name}</span>
                              <code className="rounded bg-surface-2 px-1 font-mono text-[0.72rem] text-fg-3">{p.slug}</code>
                              {p.is_active ? null : <Badge>Archivado</Badge>}
                            </span>
                          }
                          meta={
                            <>
                              {p.description ? <span>{p.description}</span> : null}
                              {p.aliases.length ? (
                                <span className="mt-1 flex flex-wrap gap-1">
                                  {p.aliases.map((a) => (
                                    <span key={a} className="rounded-md bg-surface-2 px-1.5 text-[0.72rem] text-fg-3">
                                      {a}
                                    </span>
                                  ))}
                                </span>
                              ) : null}
                            </>
                          }
                        />
                        <div className="flex shrink-0 gap-1">
                          <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditingId(p.id)}>
                            Editar
                          </Button>
                          {p.is_active ? (
                            <Button size="sm" variant="danger" icon={Archive} onClick={() => void setActive(p, false)}>
                              Archivar
                            </Button>
                          ) : (
                            <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => void setActive(p, true)}>
                              Reactivar
                            </Button>
                          )}
                        </div>
                      </li>
                    ),
                  )}
                </ul>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function ProjectEditForm({ project, onCancel, onSave }: { project: Project; onCancel: () => void; onSave: (body: Record<string, unknown>) => Promise<void> }) {
  const [name, setName] = useState(project.name);
  const [scope, setScope] = useState<Scope>(project.scope);
  const [aliases, setAliases] = useState(project.aliases.join(', '));
  const [description, setDescription] = useState(project.description ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-accent/40 bg-surface p-3"
      autoComplete="off"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await onSave({ name, scope, aliases: splitList(aliases), description: description.trim() || null });
        setBusy(false);
      }}
    >
      <code className="font-mono text-[0.72rem] text-fg-3">{project.slug}</code>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Field label="Nombre">
          <input className="input" aria-label="Nombre del proyecto" value={name} maxLength={100} required autoFocus onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Ámbito">
          <select className="input" aria-label="Ámbito del proyecto" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
            <option value="work">Trabajo</option>
            <option value="personal">Personal</option>
          </select>
        </Field>
      </div>
      <Field label="Alias (separados por coma)">
        <input className="input" aria-label="Alias del proyecto" value={aliases} placeholder="alias1, alias2" onChange={(e) => setAliases(e.target.value)} />
      </Field>
      <Field label="Descripción">
        <textarea className="input" aria-label="Descripción del proyecto" rows={2} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button size="sm" variant="primary" type="submit" loading={busy}>
          Guardar
        </Button>
      </div>
    </form>
  );
}

function NewProjectForm({ onCreated, onCancel }: { onCreated: (p: Project) => void | Promise<void>; onCancel: () => void }) {
  const { scope: globalScope, reloadProjects } = useApp();
  const { toast, toastError } = useToast();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Scope>(globalScope === 'personal' ? 'personal' : 'work');
  const [aliases, setAliases] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const res = await api<{ project: Project }>('/projects', { method: 'POST', body: { name, scope, aliases: splitList(aliases) } });
          await reloadProjects();
          toast(`Proyecto “${res.project.name}” creado`);
          await onCreated(res.project);
        } catch (err) {
          toastError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Field label="Nombre">
          <input className="input" aria-label="Nombre del nuevo proyecto" placeholder="Nombre del proyecto" maxLength={100} required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Ámbito">
          <select className="input w-32" aria-label="Ámbito del nuevo proyecto" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
            <option value="work">Trabajo</option>
            <option value="personal">Personal</option>
          </select>
        </Field>
      </div>
      <Field label="Alias (separados por coma)">
        <input className="input" aria-label="Alias del nuevo proyecto" placeholder="alias1, alias2" value={aliases} onChange={(e) => setAliases(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button size="sm" type="submit" variant="primary" loading={busy}>
          Crear
        </Button>
      </div>
    </form>
  );
}
