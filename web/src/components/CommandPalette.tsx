// Paleta de comandos (Ctrl/⌘ + K): navegar, buscar ítems (ILIKE en Postgres, sin gastar IA) y ejecutar acciones.
import {
  Bell,
  BellOff,
  BookOpen,
  Briefcase,
  CalendarCheck,
  ClipboardCheck,
  FolderClosed,
  FolderMinus,
  Home,
  Inbox,
  LayoutGrid,
  ListTodo,
  Loader2,
  MessageSquareText,
  Monitor,
  Moon,
  Network,
  Plus,
  Search,
  Settings2,
  ShoppingCart,
  Sparkles,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, qs } from '../lib/api';
import { useApp } from '../lib/app';
import { formatWhen, KIND_LABELS, SCOPE_LABELS, truncate } from '../lib/format';
import { go, openItem, projectHref } from '../lib/router';
import type { Item, ItemsPage, Scope, ScopeFilter } from '../lib/types';
import { requestSearch } from '../views/Buscar';
import { useToast } from './Toast';
import { cx, KIND_ICONS } from './ui';

export type ThemeChoice = 'dark' | 'light' | 'auto';
type Group = 'Acciones rápidas' | 'Vistas' | 'Proyectos' | 'Ítems';
type Command = {
  id: string;
  group: Group;
  label: string;
  icon: LucideIcon;
  hint?: string;
  keywords?: string;
  dot?: Scope;
  /** Siempre visible (no se filtra por texto), p. ej. "Preguntar a Silo: «…»". */
  pinned?: boolean;
  /** Alternativa genérica (RAG / búsqueda): no se preselecciona si hay otra coincidencia. */
  fallback?: boolean;
  run: () => void;
};

const GROUP_ORDER: Group[] = ['Acciones rápidas', 'Vistas', 'Proyectos', 'Ítems'];

/** minúsculas y sin tildes, para filtrar "revision" ≈ "Revisión". */
function norm(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function matches(cmd: Command, tokens: string[]): boolean {
  if (cmd.pinned || !tokens.length) return true;
  const hay = norm(`${cmd.label} ${cmd.keywords ?? ''} ${cmd.group}`);
  return tokens.every((t) => hay.includes(t));
}

export function CommandPalette({ onClose, setTheme }: { onClose: () => void; setTheme: (t: ThemeChoice) => void }) {
  const app = useApp();
  const { projects, unassignedCounts, setScope, setCaptureOpen, openCreateModal, setProjectsManagerOpen, setMutedUntil } = app;
  const { toast, toastError } = useToast();
  const [q, setQ] = useState('');
  /** null = selección automática (primera coincidencia concreta); número = el usuario navegó. */
  const [cursor, setCursor] = useState<number | null>(null);
  const [items, setItems] = useState<{ q: string; list: Item[] } | null>(null);
  const [loadingItems, setLoadingItems] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const reqRef = useRef(0);
  const text = q.trim();

  // Ítems: GET /api/items?q=…&limit=8 con debounce (no usa embeddings ni cuota de IA).
  useEffect(() => {
    const req = ++reqRef.current;
    if (text.length < 2) {
      setItems(null);
      setLoadingItems(false);
      return;
    }
    setLoadingItems(true);
    const t = window.setTimeout(() => {
      api<ItemsPage>(`/items${qs({ q: text, limit: 8, scope: app.scopeParam })}`)
        .then((d) => {
          if (req === reqRef.current) setItems({ q: text, list: d.items });
        })
        .catch(() => {
          if (req === reqRef.current) setItems({ q: text, list: [] });
        })
        .finally(() => {
          if (req === reqRef.current) setLoadingItems(false);
        });
    }, 180);
    return () => window.clearTimeout(t);
  }, [text]);

  const silence = async (hours: number) => {
    try {
      const res = await api<{ mutedUntil: string | null }>('/silence', { method: 'POST', body: { hours } });
      setMutedUntil(res.mutedUntil);
      toast(res.mutedUntil ? `Silencio hasta ${formatWhen(res.mutedUntil)}` : 'Avisos reactivados');
    } catch (err) {
      toastError(err);
    }
  };

  const commands = useMemo<Command[]>(() => {
    const out: Command[] = [];
    if (text.length >= 3) {
      out.push(
        { id: 'ask', group: 'Acciones rápidas', pinned: true, fallback: true, icon: MessageSquareText, label: `Preguntar a Silo (RAG): «${truncate(text, 60)}»`, run: () => requestSearch(text, 'ask', app.scope) },
        { id: 'hybrid', group: 'Acciones rápidas', pinned: true, fallback: true, icon: Search, label: `Búsqueda híbrida: «${truncate(text, 60)}»`, run: () => requestSearch(text, 'search', app.scope) },
      );
    }
    const scopeCmd = (value: ScopeFilter, label: string, icon: LucideIcon) => ({
      id: `scope-${value}`,
      group: 'Acciones rápidas' as const,
      icon,
      label: `Ámbito: ${label}`,
      keywords: 'cambiar ambito filtro scope',
      run: () => setScope(value),
    });
    const themeCmd = (value: ThemeChoice, label: string, icon: LucideIcon) => ({
      id: `theme-${value}`,
      group: 'Acciones rápidas' as const,
      icon,
      label: `Tema: ${label}`,
      keywords: 'cambiar tema apariencia modo',
      run: () => setTheme(value),
    });
    out.push(
      { id: 'capture', group: 'Acciones rápidas', icon: Sparkles, label: 'Capturar con IA', hint: 'N', keywords: 'nueva captura texto', run: () => setCaptureOpen(true) },
      { id: 'create', group: 'Acciones rápidas', icon: Plus, label: 'Crear nuevo ítem', hint: 'C', keywords: 'nota tarea doc idea agregar', run: () => openCreateModal() },
      { id: 'weekly', group: 'Acciones rápidas', icon: CalendarCheck, label: 'Ir a Revisión semanal', keywords: 'semana repaso', run: () => go('#semanal') },
      { id: 'projects', group: 'Acciones rápidas', icon: Settings2, label: 'Gestionar proyectos', keywords: 'editar archivar crear', run: () => setProjectsManagerOpen(true) },
      { id: 'mute1', group: 'Acciones rápidas', icon: BellOff, label: 'Silenciar avisos 1 hora', keywords: 'silencio mute', run: () => void silence(1) },
      { id: 'mute3', group: 'Acciones rápidas', icon: BellOff, label: 'Silenciar avisos 3 horas', keywords: 'silencio mute', run: () => void silence(3) },
      { id: 'unmute', group: 'Acciones rápidas', icon: Bell, label: 'Reactivar avisos', keywords: 'silencio desilenciar unmute', run: () => void silence(0) },
      themeCmd('dark', 'Oscuro', Moon),
      themeCmd('light', 'Claro', Sun),
      themeCmd('auto', 'Automático', Monitor),
      scopeCmd('all', 'Todo', LayoutGrid),
      scopeCmd('work', 'Trabajo', Briefcase),
      scopeCmd('personal', 'Personal', Home),
    );
    const views: Array<[string, string, LucideIcon, string]> = [
      ['hoy', 'Hoy', Sun, '1'],
      ['tareas', 'Tareas', ListTodo, '2'],
      ['biblioteca', 'Biblioteca', BookOpen, '3'],
      ['buscar', 'Buscar', Search, '4'],
      ['revisar', 'Revisar', Inbox, '5'],
      ['mapa', 'Mapa', Network, '6'],
      ['semanal', 'Semanal', CalendarCheck, '7'],
      ...(app.scope !== 'work' ? ([['compras', 'Compras', ShoppingCart, '8']] as Array<[string, string, LucideIcon, string]>) : []),
      ['encargos', 'Encargos', ClipboardCheck, ''],
    ];
    for (const [key, label, icon, hint] of views) {
      out.push({ id: `view-${key}`, group: 'Vistas', icon, label, ...(hint ? { hint } : {}), keywords: `ir a vista ${key}`, run: () => go(`#${key}`) });
    }
    for (const p of projects) {
      if (app.scope !== 'all' && p.scope !== app.scope) continue;
      const n = p.counts?.totalActive ?? 0;
      out.push({
        id: `project-${p.id}`,
        group: 'Proyectos',
        icon: FolderClosed,
        dot: p.scope,
        label: p.name,
        ...(n ? { hint: String(n) } : {}),
        keywords: `proyecto ${p.slug} ${p.aliases.join(' ')} ${SCOPE_LABELS[p.scope]}`,
        run: () => go(projectHref(p.slug)),
      });
    }
    out.push({
      id: 'project-none',
      group: 'Proyectos',
      icon: FolderMinus,
      label: 'Sin proyecto',
      ...(unassignedCounts.totalActive ? { hint: String(unassignedCounts.totalActive) } : {}),
      keywords: 'proyecto ninguno sueltos clasificar',
      run: () => go('#biblioteca?proyecto=none'),
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, projects, unassignedCounts, app.scope]);

  const visible = useMemo(() => {
    const tokens = norm(text).split(/\s+/).filter(Boolean);
    const filtered = commands.filter((c) => matches(c, tokens));
    const itemCmds: Command[] =
      items && items.q === text
        ? items.list.map((i) => ({
            id: `item-${i.id}`,
            group: 'Ítems' as const,
            icon: KIND_ICONS[i.kind],
            dot: i.scope,
            label: i.title,
            hint: KIND_LABELS[i.kind],
            pinned: true,
            run: () => openItem(i.id),
          }))
        : [];
    const all = [...filtered, ...itemCmds];
    return GROUP_ORDER.flatMap((g) => all.filter((c) => c.group === g));
  }, [commands, items, text]);

  // Se calcula en el render (no en un efecto) para que un Enter inmediato tras tipear ejecute la coincidencia correcta.
  const autoIndex = Math.max(0, visible.findIndex((c) => !c.fallback));
  const active = cursor === null ? autoIndex : Math.min(cursor, Math.max(0, visible.length - 1));
  const setActive = (next: number) => setCursor(next);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-cmd-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, visible]);

  useEffect(() => {
    inputRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const runAt = (index: number) => {
    const cmd = visible[index];
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(visible.length ? (active + 1) % visible.length : 0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(visible.length ? (active - 1 + visible.length) % visible.length : 0);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(Math.max(0, visible.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runAt(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  let lastGroup: Group | null = null;
  const activeId = visible[active] ? `cmd-${visible[active]!.id}` : undefined;

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center px-3 pt-[12vh] md:pt-[14vh]" data-modal-open data-testid="command-palette">
      <button type="button" aria-label="Cerrar paleta" tabIndex={-1} className="absolute inset-0 bg-black/45 backdrop-blur-[2px]" onClick={onClose} data-testid="palette-backdrop" />
      <div role="dialog" aria-modal="true" aria-label="Paleta de comandos" className="relative flex max-h-[min(70vh,560px)] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-pop" onKeyDown={onKeyDown}>
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search className="size-[18px] shrink-0 text-fg-3" aria-hidden />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmd-list"
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
            placeholder="Buscar ítems, proyectos, vistas o acciones…"
            className="h-13 min-w-0 flex-1 bg-transparent py-3.5 text-[1rem] text-fg outline-none placeholder:text-fg-3"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setCursor(null);
            }}
            data-testid="palette-input"
          />
          {loadingItems ? <Loader2 className="size-4 shrink-0 animate-spin text-fg-3" aria-label="Buscando ítems" /> : null}
          <kbd className="hidden sm:inline">Esc</kbd>
        </div>
        <div ref={listRef} id="cmd-list" role="listbox" aria-label="Resultados" className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {visible.length === 0 ? <p className="px-3 py-6 text-center text-sm text-fg-3">{loadingItems ? 'Buscando…' : 'Sin resultados'}</p> : null}
          {visible.map((cmd, index) => {
            const header = cmd.group !== lastGroup ? cmd.group : null;
            lastGroup = cmd.group;
            const Icon = cmd.icon;
            return (
              <div key={cmd.id}>
                {header ? <div className="px-2.5 pt-2.5 pb-1 text-[0.7rem] font-semibold tracking-wider text-fg-3 uppercase">{header}</div> : null}
                <div
                  id={`cmd-${cmd.id}`}
                  role="option"
                  aria-selected={index === active}
                  data-cmd-index={index}
                  data-cmd-id={cmd.id}
                  onMouseMove={() => index !== active && setActive(index)}
                  onClick={() => runAt(index)}
                  className={cx('flex h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[0.9rem]', index === active ? 'bg-hover text-fg' : 'text-fg-2')}
                >
                  {cmd.dot ? <span className={cx('size-2 shrink-0 rounded-full', cmd.dot === 'work' ? 'bg-work' : 'bg-personal')} aria-hidden /> : null}
                  <Icon className={cx('size-4 shrink-0', index === active ? 'text-accent' : 'text-fg-3')} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{cmd.label}</span>
                  {cmd.hint ? <span className="shrink-0 text-[0.75rem] text-fg-3 tabular-nums">{cmd.hint}</span> : null}
                </div>
              </div>
            );
          })}
        </div>
        <div className="hidden items-center gap-3 border-t border-line px-4 py-2 text-[0.72rem] text-fg-3 sm:flex">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> navegar
          </span>
          <span>
            <kbd>Enter</kbd> abrir
          </span>
          <span>
            <kbd>Esc</kbd> cerrar
          </span>
          <span className="ml-auto">Los ítems se buscan por título y resumen</span>
        </div>
      </div>
    </div>
  );
}
