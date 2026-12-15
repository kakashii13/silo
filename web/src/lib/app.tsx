// Estado global de la app: auth, ámbito, proyectos, silencio, contadores y "versión" de datos.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, qs } from './api';
import { setTimezone } from './format';
import { storage } from './storage';
import type { AuthStatus, Overview, Project, ScopeFilter } from './types';

export type AppApi = {
  auth: AuthStatus;
  scope: ScopeFilter;
  setScope: (s: ScopeFilter) => void;
  /** Parámetro `scope` para la API ('' = todo). */
  scopeParam: string;
  projects: Project[];
  reloadProjects: () => Promise<void>;
  projectName: (id: string | null | undefined) => string | null;
  mutedUntil: string | null;
  setMutedUntil: (v: string | null) => void;
  reviewCount: number | null;
  /** Cambia cuando algo mutó: las vistas lo usan como dependencia para refrescar. */
  version: number;
  bump: () => void;
  /** Refresca contadores (badge de revisión, silencio) con debounce. */
  refreshCounts: () => void;
  applyOverview: (o: Overview) => void;
  captureOpen: boolean;
  setCaptureOpen: (v: boolean) => void;
  logout: () => Promise<void>;
};

const Ctx = createContext<AppApi | null>(null);

export function useApp(): AppApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp fuera de AppProvider');
  return v;
}

function readScope(): ScopeFilter {
  const v = storage.get('silo.scope', 'all');
  return v === 'work' || v === 'personal' ? v : 'all';
}

export function AppProvider({ auth, onLogout, children }: { auth: AuthStatus; onLogout: () => void; children: ReactNode }) {
  const [scope, setScopeState] = useState<ScopeFilter>(readScope);
  const [projects, setProjects] = useState<Project[]>([]);
  const [mutedUntil, setMutedUntil] = useState<string | null>(null);
  const [reviewCount, setReviewCount] = useState<number | null>(null);
  const [version, setVersion] = useState(0);
  const [captureOpen, setCaptureOpen] = useState(false);
  const countsTimer = useRef<number | undefined>(undefined);

  const setScope = useCallback((s: ScopeFilter) => {
    storage.set('silo.scope', s);
    setScopeState(s);
  }, []);

  const reloadProjects = useCallback(async () => {
    const data = await api<{ projects: Project[] }>('/projects');
    setProjects(data.projects);
  }, []);

  const applyOverview = useCallback((o: Overview) => {
    setTimezone(o.timezone);
    setMutedUntil(o.mutedUntil);
    setReviewCount(o.stats.needsReview);
  }, []);

  const refreshCounts = useCallback(() => {
    window.clearTimeout(countsTimer.current);
    countsTimer.current = window.setTimeout(async () => {
      try {
        applyOverview(await api<Overview>(`/overview${qs({})}`));
      } catch {
        /* best-effort */
      }
    }, 350);
  }, [applyOverview]);

  const bump = useCallback(() => {
    setVersion((v) => v + 1);
    refreshCounts();
  }, [refreshCounts]);

  useEffect(() => {
    reloadProjects().catch(() => undefined);
    refreshCounts();
    return () => window.clearTimeout(countsTimer.current);
  }, [reloadProjects, refreshCounts]);

  // Al volver a la pestaña, los ítems pueden haber cambiado desde Telegram.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') bump();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [bump]);

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      onLogout();
    }
  }, [onLogout]);

  const value = useMemo<AppApi>(
    () => ({
      auth,
      scope,
      setScope,
      scopeParam: scope === 'all' ? '' : scope,
      projects,
      reloadProjects,
      projectName: (id) => (id ? (projects.find((p) => p.id === id)?.name ?? null) : null),
      mutedUntil,
      setMutedUntil,
      reviewCount,
      version,
      bump,
      refreshCounts,
      applyOverview,
      captureOpen,
      setCaptureOpen,
      logout,
    }),
    [auth, scope, setScope, projects, reloadProjects, mutedUntil, reviewCount, version, bump, refreshCounts, applyOverview, captureOpen, logout],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Carga asíncrona con descarte de respuestas viejas; conserva los datos previos mientras recarga. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: Error | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fnRef
      .current()
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e : new Error(String(e)));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  return { data, error, loading, reload: useCallback(() => setNonce((n) => n + 1), []) };
}
