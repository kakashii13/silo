// Shell de la app: auth fail-closed, sidebar (≥768px) / barra inferior (móvil), topbar y router.
import {
  Bell,
  BellOff,
  Briefcase,
  Home,
  Inbox,
  LayoutGrid,
  ListTodo,
  LogOut,
  Monitor,
  Moon,
  Network,
  Plus,
  Search,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { CaptureModal } from './components/CaptureModal';
import { useToast } from './components/Toast';
import { Button, cx, IconButton, Loading, Segmented } from './components/ui';
import { api, ApiError, onUnauthorized } from './lib/api';
import { AppProvider, useApp } from './lib/app';
import { formatWhen } from './lib/format';
import { go, useRoute, VIEW_KEYS, type ViewKey } from './lib/router';
import { storage } from './lib/storage';
import type { AuthStatus, ScopeFilter } from './lib/types';
import { Buscar } from './views/Buscar';
import { Hoy } from './views/Hoy';
import { Login } from './views/Login';
import { Mapa } from './views/Mapa';
import { Pendientes } from './views/Pendientes';
import { Revisar } from './views/Revisar';

// La página de ítem (Markdown/GFM) se carga aparte para mantener liviano el bundle inicial.
const ItemPage = lazy(() => import('./views/ItemPage').then((m) => ({ default: m.ItemPage })));

const NAV: Array<{ key: ViewKey; label: string; icon: LucideIcon }> = [
  { key: 'hoy', label: 'Hoy', icon: Sun },
  { key: 'pendientes', label: 'Pendientes', icon: ListTodo },
  { key: 'buscar', label: 'Buscar', icon: Search },
  { key: 'revisar', label: 'Revisar', icon: Inbox },
  { key: 'mapa', label: 'Mapa', icon: Network },
];
const TITLES: Record<ViewKey, string> = { hoy: 'Hoy', pendientes: 'Pendientes', buscar: 'Buscar', revisar: 'Revisar', mapa: 'Mapa' };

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

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const resolved = theme === 'auto' ? (mq.matches ? 'light' : 'dark') : theme;
      document.documentElement.dataset.theme = resolved;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#0e1013' : '#fbfbfa');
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
  return [theme, cycle];
}

// ---------------------------------------------------------------------------
// Raíz: resuelve la auth antes de montar nada (fail-closed)
// ---------------------------------------------------------------------------

export function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [message, setMessage] = useState<string | undefined>();
  const [checked, setChecked] = useState(false);
  const [theme, cycleTheme] = useTheme();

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
      <Shell theme={theme} cycleTheme={cycleTheme} />
    </AppProvider>
  );
}

// ---------------------------------------------------------------------------

function isTyping(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
}

function Shell({ theme, cycleTheme }: { theme: Theme; cycleTheme: () => void }) {
  const route = useRoute();
  const app = useApp();
  const { captureOpen, setCaptureOpen } = app;
  const activeView: ViewKey | null = route.name === 'item' ? null : route.name;

  useEffect(() => {
    document.title = activeView ? `${TITLES[activeView]} · Silo` : 'Silo';
  }, [activeView]);

  useEffect(() => {
    if (route.name !== 'item') window.scrollTo({ top: 0 });
  }, [route.name]);

  // Atajos globales: 1–5 vistas, N captura, / buscar, Esc cierra / desenfoca.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isTyping(e.target)) (e.target as HTMLElement).blur();
        return;
      }
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || captureOpen) return;
      if (document.querySelector('[data-modal-open]')) return;
      if (/^[1-5]$/.test(e.key)) {
        e.preventDefault();
        go(`#${VIEW_KEYS[Number(e.key) - 1]}`);
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        setCaptureOpen(true);
      } else if (e.key === '/') {
        e.preventDefault();
        go('#buscar');
        window.setTimeout(() => document.getElementById('search-input')?.focus(), 60);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [captureOpen, setCaptureOpen]);

  const ThemeIcon = THEME_META[theme].icon;

  return (
    <div className="min-h-dvh md:pl-60">
      {/* Sidebar (desktop) */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r border-line bg-canvas px-3 py-4 md:flex" aria-label="Navegación principal">
        <div className="mb-6 flex items-center gap-2.5 px-2">
          <img src="/icon.svg" alt="" width={28} height={28} className="rounded-lg" />
          <span className="text-[1.05rem] font-semibold tracking-tight">Silo</span>
        </div>
        <nav className="flex flex-col gap-0.5" aria-label="Vistas">
          {NAV.map((n, i) => (
            <a
              key={n.key}
              href={`#${n.key}`}
              aria-current={activeView === n.key ? 'page' : undefined}
              className={cx(
                'group flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[0.9rem] font-medium transition-colors',
                activeView === n.key ? 'bg-hover text-fg' : 'text-fg-2 hover:bg-hover/60 hover:text-fg',
              )}
            >
              <n.icon className={cx('size-[18px]', activeView === n.key ? 'text-accent' : 'text-fg-3 group-hover:text-fg-2')} aria-hidden />
              <span className="flex-1">{n.label}</span>
              {n.key === 'revisar' && app.reviewCount ? (
                <span className="rounded-full bg-warn/15 px-1.5 text-[0.72rem] font-semibold text-warn tabular-nums" data-review-count>
                  {app.reviewCount > 99 ? '99+' : app.reviewCount}
                </span>
              ) : null}
              <kbd className="opacity-0 transition-opacity group-hover:opacity-100">{i + 1}</kbd>
            </a>
          ))}
        </nav>
        <Button variant="primary" icon={Plus} className="mt-5 w-full" onClick={() => setCaptureOpen(true)}>
          Capturar <kbd className="ml-auto border-white/25 bg-white/10 text-current opacity-80">N</kbd>
        </Button>
        <div className="mt-auto flex flex-col gap-2 border-t border-line px-1 pt-3">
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
      </aside>

      <div className="min-w-0">
        {route.name === 'item' ? (
          <Suspense fallback={<Loading />}>
            <ItemPage id={route.id} />
          </Suspense>
        ) : (
          <>
            <TopBar title={TITLES[route.name]} theme={theme} cycleTheme={cycleTheme} />
            <main id="view" className={cx('mx-auto w-full px-4 pt-5 pb-28 md:px-8 md:pb-12', route.name === 'mapa' ? 'max-w-[1400px]' : 'max-w-3xl')} tabIndex={-1}>
              {route.name === 'hoy' ? <Hoy /> : null}
              {route.name === 'pendientes' ? <Pendientes /> : null}
              {route.name === 'buscar' ? <Buscar /> : null}
              {route.name === 'revisar' ? <Revisar /> : null}
              {route.name === 'mapa' ? <Mapa /> : null}
            </main>
          </>
        )}
      </div>

      {/* Barra inferior (móvil) */}
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-40 flex border-t border-line bg-canvas/95 backdrop-blur-md md:hidden" aria-label="Vistas">
        {NAV.map((n) => (
          <a
            key={n.key}
            href={`#${n.key}`}
            aria-current={activeView === n.key ? 'page' : undefined}
            className={cx('relative flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[0.68rem] font-medium', activeView === n.key ? 'text-accent' : 'text-fg-3')}
          >
            <n.icon className="size-5" aria-hidden />
            {n.label}
            {n.key === 'revisar' && app.reviewCount ? (
              <span className="absolute top-1.5 left-1/2 ml-1.5 rounded-full bg-warn px-1 text-[0.62rem] leading-4 font-bold text-canvas">{app.reviewCount > 99 ? '99+' : app.reviewCount}</span>
            ) : null}
          </a>
        ))}
      </nav>

      <CaptureModal />
    </div>
  );
}

function TopBar({ title, theme, cycleTheme }: { title: string; theme: Theme; cycleTheme: () => void }) {
  const { scope, setScope, setCaptureOpen } = useApp();
  const ThemeIcon = THEME_META[theme].icon;
  return (
    <header className="sticky top-0 z-30 border-b border-line/70 bg-canvas/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-2 px-4 md:px-8">
        <img src="/icon.svg" alt="" width={24} height={24} className="rounded-md md:hidden" />
        <h1 className="mr-auto text-[1.15rem] font-semibold tracking-tight">{title}</h1>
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
        <SilenceMenu />
        <IconButton icon={ThemeIcon} label={THEME_META[theme].label} onClick={cycleTheme} className="md:hidden" />
        <IconButton icon={Plus} label="Capturar (N)" onClick={() => setCaptureOpen(true)} className="bg-accent text-accent-fg hover:bg-accent-strong hover:text-accent-fg md:hidden" />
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
