// Vista Pendientes: abiertos / hechos recientes, filtro por proyecto, nuevo proyecto y gestor.
import { FolderPlus, ListChecks, PartyPopper, Settings2, X } from 'lucide-react';
import { useState } from 'react';
import { ItemList } from '../components/ItemCard';
import { ProjectsManager } from '../components/ProjectsManager';
import { useToast } from '../components/Toast';
import { Button, Empty, ErrorBox, Loading, Pill, Segmented } from '../components/ui';
import { api, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { splitList } from '../lib/format';
import type { Item, Project, Scope } from '../lib/types';

// Preferencias de la vista que sobreviven al cambiar de vista (no a recargar).
const prefs = { projectId: '', done: false };

export function Pendientes() {
  const { scope, scopeParam, version, projects } = useApp();
  const [projectId, setProjectIdState] = useState(prefs.projectId);
  const [done, setDoneState] = useState(prefs.done);
  const [showForm, setShowForm] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const setProjectId = (v: string) => setProjectIdState((prefs.projectId = v));
  const setDone = (v: boolean) => setDoneState((prefs.done = v));

  const { data, error, loading } = useAsync(
    () => api<{ items: Item[] }>(`/items${qs({ view: 'pendientes', scope: scopeParam, projectId, status: done ? 'done' : '', limit: 100 })}`),
    [scopeParam, projectId, done, version],
  );

  const visibleProjects = projects.filter((p) => scope === 'all' || p.scope === scope);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<'open' | 'done'>
          label="Estado"
          value={done ? 'done' : 'open'}
          onChange={(v) => setDone(v === 'done')}
          options={[
            { value: 'open', label: 'Abiertos' },
            { value: 'done', label: 'Hechos recientes' },
          ]}
        />
        <span className="flex-1" />
        <Button size="sm" variant="ghost" icon={showForm ? X : FolderPlus} onClick={() => setShowForm((v) => !v)}>
          {showForm ? 'Cancelar' : 'Nuevo proyecto'}
        </Button>
        <Button size="sm" variant="ghost" icon={Settings2} onClick={() => setManagerOpen(true)} title="Gestionar proyectos">
          Proyectos
        </Button>
      </div>
      <div className="scroll-x">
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
      {showForm ? (
        <NewProjectForm
          onCreated={(p) => {
            setShowForm(false);
            setProjectId(p.id);
          }}
        />
      ) : null}
      {error && !data ? <ErrorBox>{error.message}</ErrorBox> : null}
      {!data && loading ? <Loading /> : null}
      {data && !data.items.length ? (
        done ? <Empty icon={ListChecks} title="Todavía no hay tareas hechas acá" /> : <Empty icon={PartyPopper} title="Nada pendiente. ¡Bien ahí!" />
      ) : null}
      {data?.items.length ? <ItemList items={data.items} snooze={!done} showScope={scope === 'all'} /> : null}
      {managerOpen ? (
        <ProjectsManager
          onClose={() => setManagerOpen(false)}
          onArchived={(id) => {
            if (prefs.projectId === id) setProjectId('');
          }}
        />
      ) : null}
    </div>
  );
}

function NewProjectForm({ onCreated }: { onCreated: (p: Project) => void }) {
  const { scope: globalScope, reloadProjects } = useApp();
  const { toast, toastError } = useToast();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Scope>(globalScope === 'personal' ? 'personal' : 'work');
  const [aliases, setAliases] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3 sm:flex-row sm:items-center"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const res = await api<{ project: Project }>('/projects', { method: 'POST', body: { name, scope, aliases: splitList(aliases) } });
          await reloadProjects();
          toast(`Proyecto “${res.project.name}” creado`);
          onCreated(res.project);
        } catch (err) {
          toastError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <input className="input sm:flex-1" placeholder="Nombre del proyecto" maxLength={100} required autoFocus aria-label="Nombre" value={name} onChange={(e) => setName(e.target.value)} />
      <select className="input sm:w-36" aria-label="Ámbito" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
        <option value="work">Trabajo</option>
        <option value="personal">Personal</option>
      </select>
      <input className="input sm:flex-1" placeholder="Alias (separados por coma)" aria-label="Alias" value={aliases} onChange={(e) => setAliases(e.target.value)} />
      <Button type="submit" variant="primary" loading={busy}>
        Crear
      </Button>
    </form>
  );
}
