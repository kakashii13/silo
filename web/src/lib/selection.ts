// Selección múltiple reutilizable (Tareas, Biblioteca, Hub de proyecto, Revisión semanal).
// Las tarjetas leen el contexto: si la selección está activa, el clic marca en vez de navegar.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type Selection = {
  /** Modo selección activo (checkboxes visibles en las tarjetas). */
  active: boolean;
  ids: ReadonlySet<string>;
  count: number;
  has: (id: string) => boolean;
  start: () => void;
  /** Limpia y sale del modo selección. */
  exit: () => void;
  clear: () => void;
  toggle: (id: string) => void;
  /** Agrega (o quita) varios de una vez. */
  setMany: (ids: string[], on?: boolean) => void;
};

export const SelectionContext = createContext<Selection | null>(null);

export function useSelectionContext(): Selection | null {
  return useContext(SelectionContext);
}

function isTyping(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
}

export function useSelection(): Selection {
  const [active, setActive] = useState(false);
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());

  const exit = useCallback(() => {
    setActive(false);
    setIds(new Set());
  }, []);
  const clear = useCallback(() => setIds(new Set()), []);
  const start = useCallback(() => setActive(true), []);
  const toggle = useCallback((id: string) => {
    setActive(true);
    setIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const setMany = useCallback((list: string[], on = true) => {
    setActive(true);
    setIds((prev) => {
      const next = new Set(prev);
      for (const id of list) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  // Esc sale del modo selección (salvo que haya un modal/paleta abierto o se esté escribiendo).
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isTyping(e.target)) return;
      if (document.querySelector('[data-modal-open]') || document.querySelector('[data-bulk-popover]')) return;
      exit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, exit]);

  return useMemo(
    () => ({ active, ids, count: ids.size, has: (id: string) => ids.has(id), start, exit, clear, toggle, setMany }),
    [active, ids, start, exit, clear, toggle, setMany],
  );
}
