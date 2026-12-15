// Estado global de la app: auth, ámbito, proyectos (con conteos), silencio, contadores, modales y "versión" de datos.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, qs } from './api';
import { setTimezone } from './format';
import { storage } from './storage';
import type { AuthStatus, Kind, Overview, Project, ProjectItemCounts, ProjectsResponse, Scope, ScopeFilter } from './types';

/** Valores iniciales del modal de creación directa. */
export type CreateDefaults = { kind?: Kind; projectId?: string | null; scope?: Scope };

export const EMPTY_COUNTS: ProjectItemCounts = { openTasks: 0, knowledge: 0, totalActive: 0 };

export type AppApi = {
  auth: AuthStatus;
  scope: ScopeFilter;
  setScope: (s: ScopeFilter) => void;
  /** Parámetro `scope` para la API ('' = todo). */
  scopeParam: string;
  /** Proyectos activos con `counts` (GET /projects?withCounts=true). */
  projects: Project[];
  /** true cuando ya se cargó la lista de proyectos al menos una vez. */
  projectsLoaded: boolean;
  /** Conteos de ítems activos sin proyecto. */
  unassignedCounts: ProjectItemCounts;
  reloadProjects: () => Promise<void>;
  projectName: (id: string | null | undefined) => string | null;
  projectById: (id: string | null | undefined) => Project | null;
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
  /** Modal de creación directa (sin IA): null = cerrado. */
  createDefaults: CreateDefaults | null;
  openCreateModal: (defaults?: CreateDefaults) => void;
  closeCreateModal: () => void;
  projectsManagerOpen: boolean;
  setProjectsManagerOpen: (v: boolean) => void;
  /** Paleta de comandos (Ctrl/⌘ + K). */
  paletteOpen: boolean;
  setPaletteOpen: (v: boolean | ((prev: boolean) => boolean)) => void;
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
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [unassignedCounts, setUnassignedCounts] = useState<ProjectItemCounts>(EMPTY_COUNTS);
  const [createDefaults, setCreateDefaults] = useState<CreateDefaults | null>(null);
  const [projectsManagerOpen, setProjectsManagerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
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
    const data = await api<ProjectsResponse>('/projects?withCounts=true');
    setProjects(data.projects);
    setUnassignedCounts(data.unassignedCounts ?? EMPTY_COUNTS);
    setProjectsLoaded(true);
  }, []);

  const openCreateModal = useCallback((defaults: CreateDefaults = {}) => setCreateDefaults({ ...defaults }), []);
  const closeCreateModal = useCallback(() => setCreateDefaults(null), []);

  const applyOverview = useCallback((o: Overview) => {
    setTimezone(o.timezone);
    setMutedUntil(o.mutedUntil);
    setReviewCount(o.stats.needsReview);
  }, []);

  const refreshCounts = useCallback(() => {
    window.clearTimeout(countsTimer.current);
    countsTimer.current = window.setTimeout(async () => {
      // Contadores de revisión + conteos por proyecto del sidebar (best-effort, en paralelo).
      await Promise.all([
        api<Overview>(`/overview${qs({})}`)
          .then(applyOverview)
          .catch(() => undefined),
        reloadProjects().catch(() => undefined),
      ]);
    }, 350);
  }, [applyOverview, reloadProjects]);

  const bump = useCallback(() => {
    setVersion((v) => v + 1);
    refreshCounts();
  }, [refreshCounts]);

  useEffect(() => {
    // Primera carga inmediata (sin debounce): sidebar con proyectos y badge de revisión.
    reloadProjects().catch(() => undefined);
    api<Overview>(`/overview${qs({})}`)
      .then(applyOverview)
      .catch(() => undefined);
    return () => window.clearTimeout(countsTimer.current);
  }, [reloadProjects, applyOverview]);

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
      projectsLoaded,
      unassignedCounts,
      reloadProjects,
      projectName: (id) => (id ? (projects.find((p) => p.id === id)?.name ?? null) : null),
      projectById: (id) => (id ? (projects.find((p) => p.id === id) ?? null) : null),
      mutedUntil,
      setMutedUntil,
      reviewCount,
      version,
      bump,
      refreshCounts,
      applyOverview,
      captureOpen,
      setCaptureOpen,
      createDefaults,
      openCreateModal,
      closeCreateModal,
      projectsManagerOpen,
      setProjectsManagerOpen,
      paletteOpen,
      setPaletteOpen,
      logout,
    }),
    [
      auth,
      scope,
      setScope,
      projects,
      projectsLoaded,
      unassignedCounts,
      reloadProjects,
      mutedUntil,
      reviewCount,
      version,
      bump,
      refreshCounts,
      applyOverview,
      captureOpen,
      createDefaults,
      openCreateModal,
      closeCreateModal,
      projectsManagerOpen,
      paletteOpen,
      logout,
    ],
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
