// Página completa de ítem (#item/:id): lectura Markdown, edición, vista dividida, TOC, propiedades y relacionados.
import {
  Archive,
  ArrowLeft,
  BookOpen,
  CalendarPlus,
  Check,
  Columns2,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Link as LinkIcon,
  Lock,
  Mic,
  Paperclip,
  PanelRight,
  Pencil,
  RotateCcw,
  Save,
  ThumbsUp,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Markdown } from '../components/Markdown';
import { LoadError } from '../components/LoadState';
import { RelatedPanel } from '../components/RelatedPanel';
import { SiloAskButton } from '../components/SiloPanel';
import { useToast } from '../components/Toast';
import { Badge, Button, cx, Field, IconButton, Loading, Segmented } from '../components/ui';
import { api, patchItem } from '../lib/api';
import { useApp } from '../lib/app';
import { checklistOf, itemContext } from '../lib/contextos';
import { formatWhen, KIND_LABELS, PRIORITY_LABELS, SCOPE_LABELS, splitList, STATUS_LABELS, toLocalInput } from '../lib/format';
import { extractMarkdownHeadings, safeHref, toggleMarkdownCheckbox } from '../lib/markdown';
import { goBack, projectHref } from '../lib/router';
import { useSiloContext } from '../lib/silo';
import type { Attachment, Item, ItemDetail, ItemPatch, ItemStatus } from '../lib/types';

type Mode = 'read' | 'edit' | 'split';

function useMediaQuery(q: string): boolean {
  const [match, setMatch] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const on = () => setMatch(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return match;
}

type Draft = { title: string; summary: string; body: string };
const draftOf = (item: Item): Draft => ({ title: item.title, summary: item.summary ?? '', body: item.body_md ?? '' });

export function ItemPage({ id }: { id: string }) {
  const { bump, projectById, scope } = useApp();
  const { toast, toastError } = useToast();
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('read');
  const [draft, setDraft] = useState<Draft>({ title: '', summary: '', body: '' });
  const [saving, setSaving] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const savedRef = useRef<Draft>({ title: '', summary: '', body: '' });

  const load = useCallback(async () => {
    try {
      const data = await api<ItemDetail>(`/items/${encodeURIComponent(id)}`);
      setDetail(data);
      setError(null);
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error');
      return null;
    }
  }, [id]);

  const syncDraft = (fresh: Item) => {
    savedRef.current = draftOf(fresh);
    setDraft(savedRef.current);
  };

  useEffect(() => {
    setDetail(null);
    setMode('read');
    setPanelOpen(false);
    void load().then((d) => {
      if (!d) return;
      syncDraft(d.item);
    });
    window.scrollTo({ top: 0 });
  }, [id, load]);

  useEffect(() => {
    if (mode === 'split' && !isDesktop) setMode('edit');
  }, [isDesktop, mode]);

  const item = detail?.item;
  const dirty = Boolean(item) && (draft.title !== savedRef.current.title || draft.summary !== savedRef.current.summary || draft.body !== savedRef.current.body);

  /** Aplica un item fresco del servidor y sincroniza el borrador de los campos no tocados. */
  const applyItem = useCallback((fresh: Item, gcalUrl?: string | null) => {
    setDetail((d) => (d ? { ...d, item: fresh, ...(gcalUrl !== undefined ? { gcalUrl } : {}) } : d));
    const next = draftOf(fresh);
    setDraft((cur) => {
      const prev = savedRef.current;
      return {
        title: cur.title === prev.title ? next.title : cur.title,
        summary: cur.summary === prev.summary ? next.summary : cur.summary,
        body: cur.body === prev.body ? next.body : cur.body,
      };
    });
    savedRef.current = next;
  }, []);

  const patch = useCallback(
    async (body: ItemPatch, message?: string) => {
      if (!item) return null;
      try {
        const res = await patchItem(item.id, body);
        applyItem(res.item, res.gcalUrl);
        if (message) toast(message);
        bump();
        return res;
      } catch (err) {
        toastError(err);
        return null;
      }
    },
    [item, applyItem, toast, toastError, bump],
  );

  const save = useCallback(async () => {
    if (!item || saving) return;
    const body: ItemPatch = {};
    const title = draft.title.trim();
    if (!title) {
      toastError(new Error('El título no puede estar vacío'));
      return;
    }
    if (title !== savedRef.current.title) body.title = title;
    if (draft.summary !== savedRef.current.summary) body.summary = draft.summary.trim() || null;
    if (draft.body !== savedRef.current.body) body.body_md = draft.body.trim() ? draft.body : null;
    if (!Object.keys(body).length) {
      toast('Sin cambios');
      return;
    }
    setSaving(true);
    try {
      const res = await patchItem(item.id, body);
      savedRef.current = draftOf(res.item);
      setDraft(draftOf(res.item));
      setDetail((d) => (d ? { ...d, item: res.item, gcalUrl: res.gcalUrl } : d));
      toast('Guardado');
      bump();
    } catch (err) {
      toastError(err);
    } finally {
      setSaving(false);
    }
  }, [item, saving, draft, toast, toastError, bump]);

  const back = useCallback(() => {
    if (dirty && !window.confirm('Tenés cambios sin guardar. ¿Salir igual?')) return;
    goBack();
  }, [dirty]);

  // Atajos: Ctrl/⌘+S guarda; Esc vuelve (si no se está escribiendo y no hay modal abierto).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
        return;
      }
      if (e.key === 'Escape' && !e.defaultPrevented) {
        const t = e.target as HTMLElement | null;
        if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
        if (document.querySelector('[data-modal-open]')) return;
        if (panelOpen && !isDesktop) {
          setPanelOpen(false);
          return;
        }
        back();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save, back, panelOpen, isDesktop]);

  const toggleCheckbox = useCallback(
    async (index: number) => {
      if (!item) return;
      const before = item.body_md ?? '';
      const after = toggleMarkdownCheckbox(before, index);
      if (after === null) return;
      // Optimista: se pinta ya; si falla, rollback.
      const optimistic = { ...item, body_md: after };
      setDetail((d) => (d ? { ...d, item: optimistic } : d));
      const bodyUntouched = draft.body === savedRef.current.body;
      savedRef.current = { ...savedRef.current, body: after };
      if (bodyUntouched) setDraft((d) => ({ ...d, body: after }));
      try {
        const res = await patchItem(item.id, { body_md: after });
        setDetail((d) => (d ? { ...d, item: res.item } : d));
      } catch (err) {
        setDetail((d) => (d ? { ...d, item: { ...d.item, body_md: before } } : d));
        savedRef.current = { ...savedRef.current, body: before };
        if (bodyUntouched) setDraft((d) => ({ ...d, body: before }));
        toastError(err);
      }
    },
    [item, draft.body, toastError],
  );

  const startWriting = () => {
    setMode(isDesktop ? 'split' : 'edit');
    window.setTimeout(() => editorRef.current?.focus(), 40);
  };

  const headings = useMemo(() => extractMarkdownHeadings(mode === 'read' ? (item?.body_md ?? '') : draft.body), [mode, item?.body_md, draft.body]);

  // Al pasar de un ítem a otro, `detail` es del anterior hasta que carga el nuevo.
  const own = detail && detail.item.id.toLowerCase() === id.toLowerCase() ? detail : null;
  const { ask } = useSiloContext(own ? itemContext(own, projectById(own.item.project_id)) : null);

  if (error && !detail) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <Button variant="ghost" icon={ArrowLeft} onClick={goBack} className="mb-4">
          Volver
        </Button>
        <LoadError message={`No se pudo cargar el ítem: ${error}.`} onRetry={() => void load().then((d) => d && syncDraft(d.item))} />
      </div>
    );
  }
  if (!detail || !item) return <div className="mx-auto max-w-3xl px-4"><Loading /></div>;

  const project = projectById(item.project_id);
  const gcal = detail.gcalUrl ? safeHref(detail.gcalUrl) : null;
  const done = item.status === 'done' || item.status === 'archived';
  const summary = item.summary && item.summary.trim() !== item.title.trim() ? item.summary : null;

  const statusAction = async (status: ItemStatus, message: string) => {
    const prev = item.status;
    const res = await patch({ status });
    if (!res) return;
    toast(message, {
      label: 'Deshacer',
      run: () => void patch({ status: prev }, 'Restaurado'),
    });
  };

  /** Un enlace que sale de la página pregunta antes de perder lo escrito, igual que Volver. */
  const keepDraft = (e: MouseEvent) => {
    if (dirty && !window.confirm('Tenés cambios sin guardar. ¿Salir igual?')) e.preventDefault();
  };
  const hasChecklist = checklistOf(item.body_md).length > 0;
  const canAsk = Boolean(own) && hasChecklist && (scope === 'all' || scope === item.scope);

  const readView = (
    <article className="mx-auto w-full max-w-3xl">
      <p className="silo-eyebrow">
        {SCOPE_LABELS[item.scope]} / {KIND_LABELS[item.kind]}
        {project ? (
          <>
            {' / '}
            <a href={projectHref(project.slug)} onClick={keepDraft} className="hover:underline">
              {project.name}
            </a>
          </>
        ) : null}
      </p>
      <h1 className="silo-title md:text-[2rem]">{item.title}</h1>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <Badge tone={item.status === 'needs_review' ? 'warn' : item.status === 'done' ? 'ok' : 'neutral'}>{STATUS_LABELS[item.status]}</Badge>
        {item.priority !== 'normal' ? <Badge tone={item.priority === 'high' ? 'danger' : 'neutral'}>Prioridad {PRIORITY_LABELS[item.priority].toLowerCase()}</Badge> : null}
        {item.due_at ? <Badge tone={new Date(item.due_at).getTime() < Date.now() && !done ? 'danger' : 'accent'}>Vence {formatWhen(item.due_at)}</Badge> : null}
        {detail.isPrivate ? (
          <Badge icon={Lock} title="No se envía a IA externa">
            Privado
          </Badge>
        ) : null}
      </div>
      {summary ? <p className="mt-5 text-[1rem] leading-relaxed break-words whitespace-pre-line text-fg-2">{summary}</p> : null}
      <div className="mt-7">
        {item.body_md?.trim() ? (
          <Markdown source={item.body_md} onToggleCheckbox={toggleCheckbox} />
        ) : (
          <button type="button" onClick={startWriting} className="inline-flex items-center gap-2 rounded-lg border border-dashed border-line px-3.5 py-2.5 text-sm text-fg-3 hover:border-line-strong hover:text-fg">
            <Pencil className="size-4" aria-hidden />
            Escribir contenido
          </button>
        )}
      </div>
      {canAsk ? (
        <div className="mt-7">
          <SiloAskButton onAsk={() => ask('pendiente')}>¿Qué queda pendiente?</SiloAskButton>
        </div>
      ) : null}
      {dirty ? <p className="mt-6 text-[0.8rem] text-warn">Tenés cambios sin guardar en el editor.</p> : null}
    </article>
  );

  const editor = (
    <div className="flex min-w-0 flex-col gap-3">
      <input
        className="w-full border-0 bg-transparent text-[1.6rem] leading-tight font-semibold tracking-[-0.02em] text-fg outline-none placeholder:text-fg-3"
        value={draft.title}
        maxLength={200}
        aria-label="Título"
        placeholder="Título"
        onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
      />
      <details className="group rounded-xl border border-line bg-surface" open={Boolean(draft.summary)}>
        <summary className="cursor-pointer list-none px-3 py-2 text-[0.8rem] font-medium text-fg-3 select-none hover:text-fg">Resumen (opcional)</summary>
        <textarea
          className="block w-full resize-y border-0 border-t border-line bg-transparent px-3 py-2 text-[0.9rem] outline-none"
          rows={2}
          maxLength={2000}
          value={draft.summary}
          aria-label="Resumen"
          onChange={(e) => setDraft((d) => ({ ...d, summary: e.target.value }))}
        />
      </details>
      <textarea
        ref={editorRef}
        className="min-h-[60vh] w-full resize-y rounded-xl border border-line bg-surface px-4 py-3 font-mono text-[0.88rem] leading-relaxed text-fg outline-none focus:border-accent focus:ring-3 focus:ring-accent/20"
        value={draft.body}
        spellCheck
        aria-label="Contenido (Markdown)"
        placeholder={'# Título\n\nEscribí en Markdown: **negrita**, listas, - [ ] tareas, tablas…'}
        onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
      />
      <div className="flex items-center justify-between gap-2 text-[0.78rem] text-fg-3">
        <span>{dirty ? <span className="text-warn">● Cambios sin guardar</span> : 'Todo guardado'}</span>
        <span className="hidden sm:inline">
          <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>S</kbd> para guardar
        </span>
      </div>
    </div>
  );

  const showToc = headings.length >= 3;
  const panel = (
    <div className="flex flex-col gap-7">
      {/* En el teléfono estas acciones no entran en la barra superior. */}
      {gcal || item.status !== 'archived' ? (
        <div className="flex flex-wrap gap-2 sm:hidden">
          {gcal ? (
            <a href={gcal} target="_blank" rel="noopener noreferrer" className="silo-btn silo-btn-secondary silo-btn-sm">
              <CalendarPlus className="size-4" aria-hidden />
              Google Calendar
            </a>
          ) : null}
          {item.status !== 'archived' ? (
            <Button size="sm" variant="danger" icon={Archive} onClick={() => void statusAction('archived', 'Archivado')}>
              Archivar
            </Button>
          ) : null}
        </div>
      ) : null}
      {showToc ? (
        <nav aria-label="Índice">
          <h2 className="silo-section-title mb-2">Índice</h2>
          <ul className="flex flex-col border-l border-line">
            {headings.map((h) => (
              <li key={h.id}>
                <a
                  href={`#item/${item.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    if (mode !== 'read') setMode('read');
                    window.setTimeout(() => document.getElementById(h.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), mode === 'read' ? 0 : 60);
                    if (!isDesktop) setPanelOpen(false);
                  }}
                  className={cx('-ml-px block truncate border-l border-transparent py-1.5 text-[0.83rem] text-fg-2 hover:border-accent hover:text-fg', h.level === 1 ? 'pl-3 font-medium' : h.level === 2 ? 'pl-3' : 'pl-6 text-fg-3')}
                >
                  {h.text}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      <Properties item={item} detail={detail} patch={patch} />
      {detail.attachments.length ? <Attachments attachments={detail.attachments} /> : null}
      <RelatedPanel item={item} initial={detail.related} />
    </div>
  );

  return (
    <div className="min-h-dvh">
      {/* Barra superior */}
      <div className="sticky top-0 z-30 border-b border-line bg-canvas">
        <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-2 px-3 md:px-5">
          <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={back} title="Volver (Esc)">
            <span className="hidden sm:inline">Volver</span>
          </Button>
          <div className="mx-auto">
            <Segmented<Mode>
              label="Modo"
              size="sm"
              value={mode}
              onChange={(m) => {
                setMode(m);
                if (m !== 'read') window.setTimeout(() => editorRef.current?.focus(), 40);
              }}
              options={[
                { value: 'read', label: <><BookOpen className="size-3.5" aria-hidden /><span className="hidden sm:inline">Leer</span></>, title: 'Leer' },
                { value: 'edit', label: <><Pencil className="size-3.5" aria-hidden /><span className="hidden sm:inline">Editar</span></>, title: 'Editar' },
                ...(isDesktop ? [{ value: 'split' as const, label: <><Columns2 className="size-3.5" aria-hidden /><span>Dividida</span></>, title: 'Vista dividida' }] : []),
              ]}
            />
          </div>
          <div className="flex items-center gap-1">
            {dirty || mode !== 'read' ? (
              <Button size="sm" variant={dirty ? 'primary' : 'secondary'} icon={Save} onClick={() => void save()} loading={saving} disabled={!dirty} title="Guardar (Ctrl/⌘+S)">
                <span className="hidden sm:inline">Guardar</span>
              </Button>
            ) : null}
            {item.status === 'needs_review' ? (
              <Button size="sm" variant="primary" icon={ThumbsUp} onClick={() => void patch({ confirm: true }, 'Confirmado')}>
                <span className="hidden lg:inline">Confirmar</span>
              </Button>
            ) : null}
            {done ? (
              <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => void statusAction('open', 'Reabierto')} title="Reabrir">
                <span className="hidden lg:inline">Reabrir</span>
              </Button>
            ) : (
              <Button size="sm" variant="ghost" icon={Check} onClick={() => void statusAction('done', 'Marcado como hecho')} title="Marcar hecho">
                <span className="hidden lg:inline">Hecho</span>
              </Button>
            )}
            {gcal ? (
              <a href={gcal} target="_blank" rel="noopener noreferrer" title="Agregar a Google Calendar" className="silo-btn silo-btn-ghost silo-btn-sm max-sm:hidden">
                <CalendarPlus className="size-4" aria-hidden />
                <span className="hidden lg:inline">GCal</span>
              </a>
            ) : null}
            {item.status !== 'archived' ? <IconButton icon={Archive} label="Archivar" onClick={() => void statusAction('archived', 'Archivado')} className="hover:text-danger max-sm:hidden" /> : null}
            <IconButton icon={PanelRight} label="Propiedades" active={panelOpen} onClick={() => setPanelOpen((v) => !v)} className="lg:hidden" aria-expanded={panelOpen} />
          </div>
        </div>
      </div>

      <div className="mx-auto grid max-w-[1400px] gap-8 px-4 pt-8 pb-28 md:px-8 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0">
          {mode === 'read' ? readView : null}
          {mode === 'edit' ? <div className="mx-auto w-full max-w-3xl">{editor}</div> : null}
          {mode === 'split' ? (
            <div className="grid grid-cols-2 gap-6">
              {editor}
              <div className="min-w-0 rounded-2xl border border-line bg-surface px-6 py-5">
                <p className="silo-eyebrow mb-4">Vista previa</p>
                <h1 className="silo-title mb-5">{draft.title || 'Sin título'}</h1>
                {draft.body.trim() ? <Markdown source={draft.body} /> : <p className="text-sm text-fg-3">Escribí algo a la izquierda para ver la vista previa.</p>}
              </div>
            </div>
          ) : null}
        </div>

        {/* Panel lateral: sticky en desktop, deslizable en móvil/tablet */}
        {isDesktop ? (
          <aside className="sticky top-20 max-h-[calc(100dvh-6rem)] self-start overflow-y-auto pr-1 pb-20" aria-label="Propiedades">
            {panel}
          </aside>
        ) : panelOpen ? (
          <div className="fixed inset-0 z-50" data-modal-open>
            <button type="button" aria-label="Cerrar panel" className="absolute inset-0 bg-black/45" onClick={() => setPanelOpen(false)} />
            <aside className="absolute inset-y-0 right-0 flex w-[min(360px,92vw)] flex-col border-l border-line bg-canvas shadow-pop" aria-label="Propiedades">
              <div className="flex h-14 items-center justify-between border-b border-line px-4">
                <span className="text-sm font-semibold">Propiedades</span>
                <IconButton icon={X} label="Cerrar" onClick={() => setPanelOpen(false)} />
              </div>
              <div className="flex-1 overflow-y-auto p-4 pb-24">{panel}</div>
            </aside>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="silo-section-title mb-2.5">{title}</h2>
      {children}
    </section>
  );
}

function Properties({ item, detail, patch }: { item: Item; detail: ItemDetail; patch: (b: ItemPatch, msg?: string) => Promise<unknown> }) {
  const { projects } = useApp();
  const [tags, setTags] = useState(item.tags.join(', '));
  const [people, setPeople] = useState(item.people.join(', '));
  const [due, setDue] = useState(toLocalInput(item.due_at));

  useEffect(() => setTags(item.tags.join(', ')), [item.tags]);
  useEffect(() => setPeople(item.people.join(', ')), [item.people]);
  useEffect(() => setDue(toLocalInput(item.due_at)), [item.due_at]);

  const projectOptions = projects.map((p) => ({ value: p.id, label: `${p.name} · ${SCOPE_LABELS[p.scope]}` }));
  if (item.project_id && !projects.some((p) => p.id === item.project_id)) projectOptions.push({ value: item.project_id, label: '(proyecto inactivo)' });

  const commitList = (field: 'tags' | 'people', value: string) => {
    const next = splitList(value);
    const cur = item[field];
    if (next.join('\u0000') === cur.join('\u0000')) return;
    void patch({ [field]: next }, field === 'tags' ? 'Etiquetas guardadas' : 'Personas guardadas');
  };

  return (
    <PanelSection title="Propiedades">
      <div className="grid grid-cols-2 gap-x-2.5 gap-y-3">
        <Field label="Ámbito">
          <select className="input" value={item.scope} onChange={(e) => void patch({ scope: e.target.value as Item['scope'] }, 'Ámbito actualizado')}>
            {Object.entries(SCOPE_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Tipo">
          <select className="input" value={item.kind} onChange={(e) => void patch({ kind: e.target.value as Item['kind'] }, 'Tipo actualizado')}>
            {Object.entries(KIND_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Estado">
          <select className="input" value={item.status} onChange={(e) => void patch({ status: e.target.value as ItemStatus }, 'Estado actualizado')}>
            {Object.entries(STATUS_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Prioridad">
          <select className="input" value={item.priority} onChange={(e) => void patch({ priority: e.target.value as Item['priority'] }, 'Prioridad actualizada')}>
            {Object.entries(PRIORITY_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Proyecto" className="col-span-2">
          <select className="input" value={item.project_id ?? ''} onChange={(e) => void patch({ project_id: e.target.value || null }, 'Proyecto actualizado')}>
            <option value="">Sin proyecto</option>
            {projectOptions.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Fecha" className="col-span-2">
          <div className="flex gap-1.5">
            <input
              type="datetime-local"
              className="input"
              value={due}
              onChange={(e) => setDue(e.target.value)}
              onBlur={() => {
                if (due !== toLocalInput(item.due_at)) void patch({ due_at: due || null }, due ? 'Fecha guardada' : 'Fecha quitada');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
            {item.due_at ? <IconButton icon={X} label="Quitar fecha" onClick={() => void patch({ due_at: null }, 'Fecha quitada')} /> : null}
          </div>
        </Field>
        <Field label="Etiquetas" className="col-span-2">
          <input className="input" value={tags} placeholder="ventas, cliente" onChange={(e) => setTags(e.target.value)} onBlur={() => commitList('tags', tags)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
        </Field>
        <Field label="Personas" className="col-span-2">
          <input className="input" value={people} placeholder="Juan, Ana" onChange={(e) => setPeople(e.target.value)} onBlur={() => commitList('people', people)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
        </Field>
      </div>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[0.78rem] text-fg-3">
        {item.remind_at ? (
          <>
            <dt>Aviso</dt>
            <dd className="text-fg-2">{formatWhen(item.remind_at)}</dd>
          </>
        ) : null}
        <dt>Creado</dt>
        <dd className="text-fg-2">{formatWhen(item.created_at)}</dd>
        <dt>Actualizado</dt>
        <dd className="text-fg-2">{formatWhen(item.updated_at)}</dd>
        {detail.isPrivate ? (
          <>
            <dt>Privacidad</dt>
            <dd className="text-fg-2">No se envía a IA externa</dd>
          </>
        ) : null}
      </dl>
    </PanelSection>
  );
}

const ATT_ICONS = { link: LinkIcon, pdf: FileText, image: ImageIcon, audio: Mic, file: Paperclip } as const;

function Attachments({ attachments }: { attachments: Attachment[] }) {
  return (
    <PanelSection title="Adjuntos">
      <ul className="flex flex-col gap-1">
        {attachments.map((a) => {
          const href = a.source_url ? safeHref(a.source_url) : null;
          const label = a.title || a.original_filename || a.source_url || a.kind;
          const Icon = ATT_ICONS[a.kind] ?? Paperclip;
          return (
            <li key={a.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[0.84rem] hover:bg-hover">
              <Icon className="size-4 shrink-0 text-fg-3" aria-hidden />
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" className="flex min-w-0 flex-1 items-center gap-1 text-fg hover:text-accent" title={label}>
                  <span className="truncate">{label}</span>
                  <ExternalLink className="size-3 shrink-0 text-fg-3" aria-hidden />
                </a>
              ) : (
                <span className="min-w-0 flex-1 truncate text-fg-2" title={label}>
                  {label}
                </span>
              )}
              {a.has_file ? (
                <a href={`/api/attachments/${encodeURIComponent(a.id)}/file`} target="_blank" rel="noopener" title="Abrir archivo" aria-label="Abrir archivo" className="grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-surface hover:text-fg">
                  <Download className="size-3.5" aria-hidden />
                </a>
              ) : null}
            </li>
          );
        })}
      </ul>
    </PanelSection>
  );
}
