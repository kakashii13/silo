// Toasts con acción opcional (Deshacer / Ver).
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../lib/api';

export type ToastAction = { label: string; run: () => void };
type ToastState = { id: number; message: string; tone: 'info' | 'error'; action?: ToastAction | undefined };

type ToastApi = {
  toast: (message: string, action?: ToastAction) => void;
  toastError: (err: unknown) => void;
};

const Ctx = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useToast fuera de ToastProvider');
  return v;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<ToastState | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const seq = useRef(0);

  const show = useCallback((message: string, tone: 'info' | 'error', action?: ToastAction) => {
    window.clearTimeout(timer.current);
    const id = ++seq.current;
    setCurrent({ id, message, tone, action });
    timer.current = window.setTimeout(() => setCurrent((c) => (c?.id === id ? null : c)), action ? 6500 : 3200);
  }, []);

  const value = useMemo<ToastApi>(
    () => ({
      toast: (message, action) => show(message, 'info', action),
      toastError: (err) => {
        if (err instanceof ApiError && err.status === 401) return;
        show(err instanceof Error && err.message ? err.message : 'Algo salió mal', 'error');
      },
    }),
    [show],
  );

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toast-dock pointer-events-none fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[70] flex justify-center px-4 md:bottom-6" role="status" aria-live="polite">
        {current ? (
          <div key={current.id} className="pointer-events-auto flex max-w-[min(32rem,100%)] items-center gap-3 rounded-xl border border-line bg-surface py-2.5 pr-2 pl-3.5 text-sm text-fg shadow-pop">
            {current.tone === 'error' ? <AlertTriangle className="size-4 shrink-0 text-danger" aria-hidden /> : <CheckCircle2 className="size-4 shrink-0 text-ok" aria-hidden />}
            <span className="min-w-0 flex-1 truncate" data-testid="toast-msg">
              {current.message}
            </span>
            {current.action ? (
              <button
                type="button"
                className="rounded-lg px-2.5 py-1 font-semibold text-accent hover:bg-accent/10"
                onClick={() => {
                  const a = current.action;
                  setCurrent(null);
                  a?.run();
                }}
              >
                {current.action.label}
              </button>
            ) : null}
            <button type="button" aria-label="Cerrar aviso" className="rounded-md p-1 text-fg-3 hover:text-fg" onClick={() => setCurrent(null)}>
              <X className="size-3.5" aria-hidden />
            </button>
          </div>
        ) : null}
      </div>
    </Ctx.Provider>
  );
}
