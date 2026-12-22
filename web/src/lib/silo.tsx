// Estado del panel de Silo. Las vistas registran su selección con useSiloContext; el shell la muestra.
// La conversación vive en memoria, atada a ámbito + ruta + selección, y desaparece con cualquiera de ellos o al cerrar sesión.
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { matchQuestion, resolveContext, threadKey, type Registration, type Resolved, type SiloContext } from './contexto';
import type { ScopeFilter } from './types';

/** Se guarda la pregunta y no la respuesta: así se recalcula con los datos actuales de la vista. */
export type ThreadEntry = { n: number; text: string; questionId: string | null };
const MAX_ENTRIES = 20;

type Registrar = { routeKey: string; scope: ScopeFilter; register: (id: string, r: Registration) => void; unregister: (id: string) => void; ask: (questionId?: string) => void };
type Panel = {
  open: boolean;
  setOpen: (v: boolean) => void;
  resolved: Resolved;
  threadKey: string;
  entries: readonly ThreadEntry[];
  /** Pregunta sugerida, por id. */
  askQuestion: (questionId: string) => void;
  /** Texto libre: se compara localmente con las preguntas sugeridas. */
  askText: (text: string) => void;
};

const RegistrarCtx = createContext<Registrar | null>(null);
const PanelCtx = createContext<Panel | null>(null);

export function useSiloPanel(): Panel {
  const v = useContext(PanelCtx);
  if (!v) throw new Error('useSiloPanel fuera de SiloProvider');
  return v;
}

/**
 * Registra la selección actual de una vista. Pasar null mientras no haya datos de esa selección.
 * No hace falta memorizar el objeto. Devuelve `ask`, que abre el panel y, con un id, hace esa pregunta.
 */
export function useSiloContext(context: SiloContext | null): { ask: (questionId?: string) => void } {
  const reg = useContext(RegistrarCtx);
  if (!reg) throw new Error('useSiloContext fuera de SiloProvider');
  const id = useId();
  const { routeKey, scope, register, unregister, ask } = reg;
  // En cada render: las respuestas siempre leen los datos vigentes de la vista.
  useLayoutEffect(() => register(id, { routeKey, scope, context }));
  useLayoutEffect(() => () => unregister(id), [id, unregister]);
  return { ask };
}

export function SiloProvider({ routeKey, scope, base, children }: { routeKey: string; scope: ScopeFilter; base: SiloContext | null; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [registrations, setRegistrations] = useState<ReadonlyMap<string, Registration>>(() => new Map());
  const register = useCallback((id: string, r: Registration) => setRegistrations((prev) => new Map(prev).set(id, r)), []);
  const unregister = useCallback(
    (id: string) =>
      setRegistrations((prev) => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      }),
    [],
  );

  const resolved = resolveContext({ scope, routeKey, registrations: registrations.values(), base });
  const key = threadKey(scope, routeKey, resolved);
  const [thread, setThread] = useState<{ key: string; entries: ThreadEntry[] }>({ key, entries: [] });
  // Se descarta durante el render: nunca se pinta la conversación de otra selección ni vuelve al regresar.
  if (thread.key !== key) setThread({ key, entries: [] });
  const entries = thread.key === key ? thread.entries : [];

  const lastScope = useRef(scope);
  useEffect(() => {
    if (lastScope.current === scope) return;
    lastScope.current = scope;
    setOpen(false);
  }, [scope]);

  const latest = useRef({ key, resolved });
  useLayoutEffect(() => {
    latest.current = { key, resolved };
  });
  const push = useCallback((text: string, questionId: string | null) => {
    const { key: at } = latest.current;
    setThread((t) => (t.key === at ? { key: at, entries: [...t.entries, { n: (t.entries.at(-1)?.n ?? 0) + 1, text, questionId }].slice(-MAX_ENTRIES) } : t));
  }, []);
  const askQuestion = useCallback(
    (questionId: string) => {
      const { resolved: r } = latest.current;
      const q = r.status === 'ready' ? r.context.questions.find((x) => x.id === questionId) : undefined;
      if (q) push(q.label, q.id);
    },
    [push],
  );
  const askText = useCallback(
    (raw: string) => {
      const text = raw.trim();
      const { resolved: r } = latest.current;
      if (text && r.status === 'ready') push(text, matchQuestion(text, r.context)?.id ?? null);
    },
    [push],
  );
  const ask = useCallback(
    (questionId?: string) => {
      setOpen(true);
      if (questionId) askQuestion(questionId);
    },
    [askQuestion],
  );

  const registrar = useMemo<Registrar>(() => ({ routeKey, scope, register, unregister, ask }), [routeKey, scope, register, unregister, ask]);
  return (
    <RegistrarCtx.Provider value={registrar}>
      <PanelCtx.Provider value={{ open, setOpen, resolved, threadKey: key, entries, askQuestion, askText }}>{children}</PanelCtx.Provider>
    </RegistrarCtx.Provider>
  );
}
