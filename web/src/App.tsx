import { Google } from './components/Station';
// Shell de la app: auth fail-closed, sidebar con proyectos (≥768px) / barra inferior + drawer (móvil), topbar y router.
import {
  Bell,
  BellOff,
  Briefcase,
  Ellipsis,
  FolderMinus,
  Home,
  LayoutGrid,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { CaptureModal } from './components/CaptureModal';
import { CommandPalette } from './components/CommandPalette';
import { CreateItemModal } from './components/CreateItemModal';
import { ProjectsManager } from './components/ProjectsManager';
import { useToast } from './components/Toast';
import { Button, cx, IconButton, Loading, Segmented } from './components/ui';
import { api, ApiError, onUnauthorized } from './lib/api';
import { AppProvider, useApp } from './lib/app';
import { formatWhen } from './lib/format';
import { accessesFor, DESTINATIONS, sectionOf, shortcutOf, shortcutTarget, tabsFor, titleOf, VIEWS } from './lib/navigation';
import { go, projectHref, useRoute, type ViewKey } from './lib/router';
import { storage } from './lib/storage';
import type { AuthStatus, Project, ScopeFilter } from './lib/types';
import { Actividad } from './views/Actividad';
import { Asistente } from './views/Asistente';
import { Biblioteca } from './views/Biblioteca';
import { Buscar } from './views/Buscar';
import { Hoy } from './views/Hoy';
import { Login } from './views/Login';
import { Mapa } from './views/Mapa';
import { Tareas } from './views/Pendientes';
import { Proyecto } from './views/Proyecto';
import { Revisar } from './views/Revisar';
import { Semanal } from './views/Semanal';
import { Compras } from './views/Compras';
import { Encargos } from './views/Encargos';
import { Finanzas } from './views/Finanzas';

// La página de ítem (Markdown/GFM) se carga aparte para mantener liviano el bundle inicial.
const SystemPanel = lazy(() => import('./components/SystemPanel').then((m) => ({ default: m.SystemPanel })));
const ItemPage = lazy(() => import('./views/ItemPage').then((m) => ({ default: m.ItemPage })));

const BOTTOM_ITEM = 'relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[0.68rem] font-medium';
/** "⌘K" en Apple, "Ctrl K" en el resto. */
const PALETTE_HINT = /Mac|iPhone|iPad/i.test(navigator.userAgent) ? '⌘K' : 'Ctrl K';

// ---------------------------------------------------------------------------
// Tema: oscuro (default) / claro / automático
// ---------------------------------------------------------------------------

type Theme = 'dark' | 'light' | 'auto';
const THEMES: Theme[] = ['dark', 'light', 'auto'];
const THEME_META: Record<Theme, { icon: LucideIcon; label: string }> = {
  dark: { icon: Moon, label: 'Tema: oscuro' },
  light: { icon: Sun, label: 'Tema: claro' },
  auto: { icon: Monitor, label: 'Tema: automático' },
};

function readTheme(): Theme {
  const v = storage.get('silo.theme', 'dark');
  return v === 'light' || v === 'auto' ? v : 'dark';
}

function useTheme(): [Theme, () => void, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const resolved = theme === 'auto' ? (mq.matches ? 'light' : 'dark') : theme;
      document.documentElement.dataset.theme = resolved;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#09090b' : '#f4f6fa');
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
  const cycle = useCallback(() => {
    setTheme((t) => {
      const next = THEMES[(THEMES.indexOf(t) + 1) % THEMES.length]!;
      storage.set('silo.theme', next);
      return next;
    });
  }, []);
  const set = useCallback((next: Theme) => {
    storage.set('silo.theme', next);
    setTheme(next);
  }, []);
  return [theme, cycle, set];
}

// ---------------------------------------------------------------------------
// Raíz: resuelve la auth antes de montar nada (fail-closed)
// ---------------------------------------------------------------------------

export function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [message, setMessage] = useState<string | undefined>();
  const [checked, setChecked] = useState(false);
  const [theme, cycleTheme, setTheme] = useTheme();

  const boot = useCallback(async () => {
    try {
      const st = await api<AuthStatus>('/auth/status');
      setAuth(st);
      setMessage(undefined);
    } catch (err) {
      setAuth(null);
      setMessage(err instanceof ApiError && err.status === 404 ? undefined : err instanceof Error ? err.message : undefined);
    } finally {
      setChecked(true);
    }
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(
    () =>
      onUnauthorized(() => {
        setAuth((a) => (a ? { ...a, authenticated: false } : a));
      }),
    [],
  );

  useEffect(() => {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, []);

  if (!checked) return <Loading />;
  if (!auth?.authenticated) return <Login auth={auth} message={message} onLoggedIn={() => void boot()} />;
  return (
    <AppProvider auth={auth} onLogout={() => setAuth({ ...auth, authenticated: false })}>
      <Shell theme={theme} cycleTheme={cycleTheme} setTheme={setTheme} />
    </AppProvider>
  );
}

// ---------------------------------------------------------------------------

function isTyping(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
}

type Props = { theme: Theme; cycleTheme: () => void };

function Shell({ theme, cycleTheme, setTheme }: Props & { setTheme: (t: Theme) => void }) {
  const route = useRoute();
  const app = useApp();
  const { captureOpen, setCaptureOpen, openCreateModal, projects, projectsManagerOpen, setProjectsManagerOpen, paletteOpen, setPaletteOpen } = app;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const activeView: ViewKey | null = route.name === 'item' || route.name === 'proyecto' ? null : route.name;
  const activeSlug = route.name === 'proyecto' ? route.slug : null;
  const section = activeView ? sectionOf(activeView) : null;
  // Lo que no es un destino (accesos, proyectos, búsqueda) se alcanza desde "Más" en móvil.
  const moreActive = section ? !(DESTINATIONS as readonly ViewKey[]).includes(section) : route.name === 'proyecto';
  const routeKey = route.name === 'proyecto' ? `proyecto/${route.slug}` : route.name === 'item' ? `item/${route.id}` : route.name === 'encargos' && route.open ? `encargos/${route.open.id}` : route.name;
  const projectTitle = activeSlug ? (projects.find((p) => p.slug === activeSlug)?.name ?? 'Proyecto') : null;
  const title = projectTitle ?? (section ? titleOf(section) : 'Silo');

  // #pendientes (favoritos viejos) se normaliza a #tareas sin agregar una entrada al historial.
  useEffect(() => {
    if (/^#\/?pendientes$/.test(location.hash)) history.replaceState(null, '', '#tareas');
  }, [route]);

  useEffect(() => {
    if (route.name !== 'proyecto') document.title = activeView ? `${titleOf(activeView)} · Silo` : 'Silo';
  }, [activeView, route.name]);

  useEffect(() => {
    if (route.name !== 'item') window.scrollTo({ top: 0 });
    setDrawerOpen(false);
  }, [routeKey, route.name]);

  // Ctrl/⌘ + K abre/cierra la paleta desde cualquier lado (incluso escribiendo en un input).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        setDrawerOpen(false);
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [setPaletteOpen]);

  // Atajos globales: 0–9 vistas, N captura (IA), C creación directa, / buscar, Esc cierra / desenfoca.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isTyping(e.target)) (e.target as HTMLElement).blur();
        return;
      }
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || captureOpen) return;
      if (document.querySelector('[data-modal-open]')) return;
      if (/^[0-9]$/.test(e.key)) {
        const target = shortcutTarget(e.key, app.scope);
        if (!target) return;
        e.preventDefault();
        go(`#${target}`);
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        setCaptureOpen(true);
      } else if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        openCreateModal();
      } else if (e.key === '/') {
        e.preventDefault();
        go('#buscar');
        window.setTimeout(() => document.getElementById('search-input')?.focus(), 60);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [captureOpen, setCaptureOpen, openCreateModal, app.scope]);

  const settings = useRef<HTMLDialogElement>(null);
  const [settingsTab, setSettingsTab] = useState<'google' | 'system'>('google');
  const wide =
    route.name === 'mapa'
      ? 'max-w-[1400px]'
      : section === 'hoy' || route.name === 'actividad' || route.name === 'biblioteca' || route.name === 'proyecto' || route.name === 'compras' || route.name === 'finanzas'
        ? 'max-w-5xl'
        : 'max-w-3xl';

  return (
    <div className="min-h-dvh md:pl-60">
      <dialog
        id="workspace-settings"
        ref={settings}
        aria-labelledby="workspace-settings-title"
        onClose={() => setSettingsTab('google')}
        className="m-auto max-h-[min(88dvh,46rem)] w-[min(94vw,40rem)] overflow-y-auto rounded-2xl border border-line bg-surface p-4 text-fg backdrop:bg-black/60"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id="workspace-settings-title" className="text-base font-semibold">Configuración</h2>
          <IconButton icon={X} size="sm" label="Cerrar" onClick={() => settings.current?.close()} />
        </div>
        <div
          role="tablist"
          aria-label="Secciones de configuración"
          className="mb-3 inline-flex rounded-[10px] border border-line bg-surface-2 p-0.5"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
            e.preventDefault();
            const next = e.key === 'Home' ? 'google' : e.key === 'End' ? 'system' : settingsTab === 'google' ? 'system' : 'google';
            setSettingsTab(next);
            document.getElementById(`settings-tab-${next}`)?.focus();
          }}
        >
          {(
            [
              ['google', 'Google'],
              ['system', 'Sistema'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              id={`settings-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={settingsTab === key}
              aria-controls={`settings-panel-${key}`}
              tabIndex={settingsTab === key ? 0 : -1}
              onClick={() => setSettingsTab(key)}
              className={
                'h-7 rounded-lg px-3 text-[0.82rem] font-medium transition-colors ' +
                (settingsTab === key ? 'bg-surface text-fg shadow-sm ring-1 ring-line' : 'text-fg-3 hover:text-fg')
              }
            >
              {label}
            </button>
          ))}
        </div>
        <div id={`settings-panel-${settingsTab}`} role="tabpanel" aria-labelledby={`settings-tab-${settingsTab}`} tabIndex={0} className="min-w-0 focus-visible:outline-none">
          {settingsTab === 'google' ? (
            <Google key={app.scope} />
          ) : (
            <Suspense fallback={<Loading label="Cargando sistema…" />}>
              <SystemPanel />
            </Suspense>
          )}
        </div>
      </dialog>
      {/* Sidebar (desktop) */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col overflow-y-auto border-r border-line bg-canvas px-3 py-4 md:flex" aria-label="Navegación principal">
        <SidebarContent activeView={activeView} activeSlug={activeSlug} theme={theme} cycleTheme={cycleTheme} />
      </aside>

      {/* Drawer (móvil): contenido del sidebar sin los destinos de la barra inferior */}
      {drawerOpen ? <MobileDrawer onClose={() => setDrawerOpen(false)} activeView={activeView} activeSlug={activeSlug} theme={theme} cycleTheme={cycleTheme} /> : null}

      <div className="min-w-0">
        {route.name === 'item' ? (
          <Suspense fallback={<Loading />}>
            <ItemPage id={route.id} />
          </Suspense>
        ) : (
          <>
            <TopBar title={title} />
            <main id="view" className={cx('mx-auto w-full px-4 pt-5 pb-28 md:px-8 md:pb-12', wide)} tabIndex={-1}>
              {activeView ? <SectionTabs view={activeView} reviewCount={app.reviewCount} /> : null}
              {route.name === 'asistente' ? <Asistente key={app.scope} /> : null}
              {route.name === 'actividad' ? <Actividad key={app.scope} /> : null}
              {route.name === 'hoy' ? <Hoy key={app.scope} /> : null}
              {route.name === 'tareas' ? <Tareas /> : null}
              {route.name === 'biblioteca' ? <Biblioteca presetProjectId={route.projectId} presetNonce={route} /> : null}
              {route.name === 'buscar' ? <Buscar key={app.scope} /> : null}
              {route.name === 'revisar' ? <Revisar /> : null}
              {route.name === 'mapa' ? <div className="silo-map"><Mapa /></div> : null}
              {route.name === 'proyecto' ? <Proyecto slug={route.slug} /> : null}
              {route.name === 'semanal' ? <Semanal /> : null}
              {route.name === 'compras' ? <Compras /> : null}
              {route.name === 'finanzas' ? <Finanzas /> : null}
              {route.name === 'encargos' ? <Encargos open={route.open} /> : null}
            </main>
          </>
        )}
      </div>

      {/* Barra inferior (móvil): los cuatro destinos; el resto vive en "Más". */}
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-40 flex border-t border-line bg-canvas/95 backdrop-blur-md md:hidden" aria-label="Vistas">
        {DESTINATIONS.map((key) => {
          const { icon: Icon, label } = VIEWS[key];
          const review = key === 'hoy' && app.reviewCount ? app.reviewCount : 0;
          return (
            <a key={key} href={`#${key}`} aria-current={section === key ? 'page' : undefined} className={cx(BOTTOM_ITEM, section === key ? 'text-accent' : 'text-fg-3')}>
              <span className="relative">
                <Icon className="size-5" aria-hidden />
                {review ? <span className="absolute -top-0.5 -right-1 size-2 rounded-full bg-warn ring-2 ring-canvas" aria-hidden /> : null}
              </span>
              {label}
              {review ? <span className="sr-only">, {review} para revisar</span> : null}
            </a>
          );
        })}
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={drawerOpen}
          data-active={moreActive || undefined}
          data-testid="menu-button"
          className={cx(BOTTOM_ITEM, moreActive ? 'text-accent' : 'text-fg-3')}
        >
          <Ellipsis className="size-5" aria-hidden />
          Más
        </button>
      </nav>

      <CaptureModal />
      <CreateItemModal />
      {projectsManagerOpen ? <ProjectsManager onClose={() => setProjectsManagerOpen(false)} onArchived={() => undefined} /> : null}
      {paletteOpen ? <CommandPalette key={app.scope} onClose={() => setPaletteOpen(false)} setTheme={setTheme} /> : null}
    </div>
  );
}

/** Pestañas de las vistas agrupadas en un destino (Hoy: Agenda, Revisar, Semanal; Memoria: Notas, Mapa). */
function SectionTabs({ view, reviewCount }: { view: ViewKey; reviewCount: number | null }) {
  const tabs = tabsFor(view);
  if (!tabs.length) return null;
  return (
    <nav className="scroll-x mb-5" aria-label={`Secciones de ${titleOf(sectionOf(view))}`}>
      {tabs.map(({ key, label }) => (
        <a
          key={key}
          href={`#${key}`}
          aria-current={view === key ? 'page' : undefined}
          className={cx(
            'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[0.85rem] font-medium whitespace-nowrap transition-colors',
            view === key ? 'border-accent/40 bg-accent/10 text-accent' : 'border-line text-fg-2 hover:border-line-strong hover:text-fg',
          )}
        >
          {label}
          {key === 'revisar' && reviewCount ? <ReviewBadge count={reviewCount} /> : null}
        </a>
      ))}
    </nav>
  );
}

function ReviewBadge({ count }: { count: number }) {
  return (
    <span className="rounded-full bg-warn/15 px-1.5 text-[0.72rem] font-semibold text-warn tabular-nums" data-review-count>
      {count > 99 ? '99+' : count}
      <span className="sr-only"> para revisar</span>
    </span>
  );
}

/** Contenido del sidebar: vistas, acciones rápidas, proyectos con contadores y pie. */
function SidebarContent({ activeView, activeSlug, theme, cycleTheme, onNavigate }: { activeView: ViewKey | null; activeSlug: string | null; onNavigate?: () => void } & Props) {
  const app = useApp();
  const { scope, projects, unassignedCounts, setCaptureOpen, openCreateModal, setProjectsManagerOpen, setPaletteOpen } = app;
  const ThemeIcon = THEME_META[theme].icon;
  const visible = projects.filter((p) => scope === 'all' || p.scope === scope);
  const groups: Array<{ key: string; title: string | null; list: Project[] }> =
    scope === 'all'
      ? (['work', 'personal'] as const).map((sc) => ({ key: sc, title: sc === 'work' ? 'Trabajo' : 'Personal', list: visible.filter((p) => p.scope === sc) }))
      : [{ key: scope, title: null, list: visible }];
  const after = (fn: () => void) => () => {
    onNavigate?.();
    fn();
  };
  const section = activeView ? sectionOf(activeView) : null;
  const link = (key: ViewKey) => {
    const { icon: Icon, label } = VIEWS[key];
    const active = section === key;
    const shortcut = shortcutOf(key);
    return (
      <a
        key={key}
        href={`#${key}`}
        onClick={onNavigate}
        aria-current={active ? 'page' : undefined}
        className={cx(
          'group flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[0.9rem] font-medium transition-colors',
          active ? 'bg-hover text-fg' : 'text-fg-2 hover:bg-hover/60 hover:text-fg',
        )}
      >
        <Icon className={cx('size-[18px]', active ? 'text-accent' : 'text-fg-3 group-hover:text-fg-2')} aria-hidden />
        <span className="flex-1">{label}</span>
        {key === 'hoy' && app.reviewCount ? <ReviewBadge count={app.reviewCount} /> : null}
        {shortcut ? <kbd className="hidden opacity-0 transition-opacity group-hover:opacity-100 md:inline" aria-hidden>{shortcut}</kbd> : null}
      </a>
    );
  };

  return (
    <>
      <div className="mb-5 flex items-center gap-2.5 px-2">
        <img src="/icon.svg" alt="" width={28} height={28} className="rounded-lg" />
        <span className="silo-brand text-xl font-semibold tracking-tight">Silo</span>
      </div>
      <button
        type="button"
        onClick={after(() => setPaletteOpen(true))}
        data-testid="sidebar-palette"
        className="mb-3 flex h-9 shrink-0 items-center gap-2 rounded-lg border border-line bg-surface-2/60 px-2.5 text-left text-[0.85rem] text-fg-3 transition-colors hover:border-line-strong hover:text-fg-2"
      >
        <Search className="size-4 shrink-0" aria-hidden />
        <span className="flex-1">Buscar…</span>
        <kbd>{PALETTE_HINT}</kbd>
      </button>
      <nav className="flex flex-col gap-0.5" aria-label="Vistas">
        {/* En el drawer móvil los destinos ya están en la barra inferior. */}
        {onNavigate ? null : DESTINATIONS.map(link)}
        <h2 className="px-2.5 pt-3 pb-1 text-[0.72rem] font-semibold tracking-wider text-fg-3 uppercase">Accesos</h2>
        {accessesFor(scope).map(link)}
      </nav>
      <div className="mt-4 grid grid-cols-[1fr_auto] gap-1.5">
        <Button variant="primary" icon={Sparkles} className="min-w-0 px-3" onClick={after(() => setCaptureOpen(true))} title="Captura con IA (N)">
          Capturar
        </Button>
        <Button icon={Plus} className="px-3" onClick={after(() => openCreateModal())} title="Nuevo ítem sin IA (C)" data-testid="sidebar-new">
          Nuevo
        </Button>
      </div>

      <div className="mt-5 flex min-h-40 flex-1 flex-col">
        <div className="mb-1 flex items-center px-2.5">
          <h2 className="flex-1 text-[0.72rem] font-semibold tracking-wider text-fg-3 uppercase">Proyectos</h2>
          <IconButton icon={Settings2} size="sm" label="Gestionar proyectos" onClick={after(() => setProjectsManagerOpen(true))} />
        </div>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2" data-testid="sidebar-projects">
          {groups.map((g) =>
            g.list.length ? (
              <div key={g.key} className="mb-2">
                {g.title ? <div className="px-2.5 pt-1.5 pb-1 text-[0.7rem] font-medium text-fg-3/80">{g.title}</div> : null}
                {g.list.map((p) => {
                  const active = activeSlug === p.slug;
                  const n = p.counts?.totalActive ?? 0;
                  return (
                    <a
                      key={p.id}
                      href={projectHref(p.slug)}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      data-project-link={p.slug}
                      className={cx(
                        'flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[0.86rem] transition-colors',
                        active ? 'bg-hover font-medium text-fg' : 'text-fg-2 hover:bg-hover/60 hover:text-fg',
                      )}
                    >
                      <span className={cx('size-2 shrink-0 rounded-full', p.scope === 'work' ? 'bg-work' : 'bg-personal')} aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{p.name}</span>
                      {n ? <span className="text-[0.72rem] text-fg-3 tabular-nums" data-count>{n}</span> : null}
                    </a>
                  );
                })}
              </div>
            ) : null,
          )}
          {!visible.length ? <p className="px-2.5 py-1.5 text-[0.8rem] text-fg-3">Sin proyectos activos</p> : null}
          {unassignedCounts.totalActive > 0 ? (
            <a
              href="#biblioteca?proyecto=none"
              onClick={onNavigate}
              data-testid="sidebar-unassigned"
              className="mt-1 flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[0.82rem] text-fg-3 transition-colors hover:bg-hover/60 hover:text-fg"
            >
              <FolderMinus className="size-3.5 shrink-0" aria-hidden />
              <span className="flex-1">Sin proyecto</span>
              {unassignedCounts.knowledge ? <span className="text-[0.72rem] tabular-nums">{unassignedCounts.knowledge}</span> : null}
            </a>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-2 border-t border-line px-1 pt-3">
        <Button variant="ghost" icon={Settings2} onClick={after(()=>document.querySelector<HTMLDialogElement>('#workspace-settings')?.showModal())}>Configuración</Button>
        {app.auth.email ? (
          <span className="truncate text-[0.78rem] text-fg-3" title={app.auth.email} data-testid="who">
            {app.auth.email}
          </span>
        ) : null}
        <div className="flex items-center gap-1">
          <IconButton icon={ThemeIcon} label={THEME_META[theme].label} onClick={cycleTheme} size="sm" />
          {app.auth.mode === 'token' ? (
            <Button size="sm" variant="ghost" icon={LogOut} onClick={() => void app.logout()} className="ml-auto">
              Salir
            </Button>
          ) : null}
        </div>
      </div>
    </>
  );
}

function MobileDrawer({ onClose, ...rest }: { onClose: () => void; activeView: ViewKey | null; activeSlug: string | null } & Props) {
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 md:hidden" data-modal-open data-testid="mobile-drawer">
      <button type="button" aria-label="Cerrar menú" className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Menú"
        className="safe-bottom absolute inset-y-0 left-0 flex w-[min(300px,85vw)] flex-col overflow-y-auto border-r border-line bg-canvas px-3 py-4 shadow-pop outline-none"
      >
        <IconButton icon={X} label="Cerrar menú (Esc)" onClick={onClose} className="absolute top-3 right-3" />
        <SidebarContent {...rest} onNavigate={onClose} />
      </aside>
    </div>
  );
}

function TopBar({ title }: { title: string }) {
  const { scope, setScope, setCaptureOpen, setPaletteOpen } = useApp();
  return (
    <header className="sticky top-0 z-30 border-b border-line/70 bg-canvas/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-2 px-4 md:px-8">
        <h1 className="mr-auto min-w-0 truncate text-[1.15rem] font-semibold tracking-tight">{title}</h1>
        <Segmented<ScopeFilter>
          label="Filtro de ámbito"
          size="sm"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'all', label: <><LayoutGrid className="size-3.5" aria-hidden /><span className="hidden sm:inline">Todo</span></>, title: 'Todo' },
            { value: 'work', label: <><Briefcase className="size-3.5" aria-hidden /><span className="hidden sm:inline">Trabajo</span></>, title: 'Trabajo' },
            { value: 'personal', label: <><Home className="size-3.5" aria-hidden /><span className="hidden sm:inline">Personal</span></>, title: 'Personal' },
          ]}
        />
        <IconButton icon={Search} label="Buscar" onClick={() => setPaletteOpen(true)} className="md:hidden" data-testid="topbar-palette" />
        <SilenceMenu />
        <IconButton icon={Plus} label="Capturar (N)" onClick={() => setCaptureOpen(true)} className="bg-fg text-canvas hover:opacity-90 md:hidden" />
      </div>
    </header>
  );
}

function SilenceMenu() {
  const { mutedUntil, setMutedUntil } = useApp();
  const { toast, toastError } = useToast();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const muted = Boolean(mutedUntil && new Date(mutedUntil).getTime() > Date.now());

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const set = async (hours: number) => {
    setOpen(false);
    try {
      const res = await api<{ mutedUntil: string | null }>('/silence', { method: 'POST', body: { hours } });
      setMutedUntil(res.mutedUntil);
      toast(res.mutedUntil ? `Silencio hasta ${formatWhen(res.mutedUntil)}` : 'Avisos reactivados');
    } catch (err) {
      toastError(err);
    }
  };

  return (
    <div className="relative" ref={ref}>
      <IconButton
        icon={muted ? BellOff : Bell}
        label={muted ? `Silenciado hasta ${formatWhen(mutedUntil)}` : 'Silenciar avisos'}
        aria-haspopup="menu"
        aria-expanded={open}
        active={open}
        className={muted ? 'text-warn' : undefined}
        onClick={() => setOpen((v) => !v)}
      />
      {open ? (
        <div role="menu" className="absolute top-11 right-0 z-50 w-52 rounded-xl border border-line bg-surface p-1 shadow-pop">
          <div className="px-2.5 pt-1.5 pb-1.5 text-[0.75rem] text-fg-3">{muted ? `Silenciado hasta ${formatWhen(mutedUntil)}` : 'Avisos activos'}</div>
          {[1, 3, 8, 24].map((h) => (
            <button key={h} type="button" role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-fg-2 hover:bg-hover hover:text-fg" onClick={() => void set(h)}>
              <BellOff className="size-3.5" aria-hidden />
              Silenciar {h} {h === 1 ? 'hora' : 'horas'}
            </button>
          ))}
          <button type="button" role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-fg-2 hover:bg-hover hover:text-fg" onClick={() => void set(0)}>
            <Bell className="size-3.5" aria-hidden />
            Reactivar
          </button>
        </div>
      ) : null}
    </div>
  );
}
