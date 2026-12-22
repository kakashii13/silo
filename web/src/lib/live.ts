// Carga con refresco automático mientras haga falta. Descarta respuestas viejas y conserva lo último visto ante un error.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';
import { errorDelay } from './encargos';

export type Live<T> = {
  data: T | undefined;
  error: Error | null;
  /** Vuelve a pedir ahora. */
  reload: () => void;
  /** Reemplaza los datos (respuesta de una escritura) y descarta cualquier lectura en vuelo. */
  put: (data: T) => void;
};

/** `delay` decide cuánto esperar según los datos; null corta el refresco. */
export function useLive<T>(load: () => Promise<T>, delay: (data: T) => number | null, deps: unknown[]): Live<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const fns = useRef({ load, delay });
  fns.current = { load, delay };
  const seq = useRef(0);
  const failures = useRef(0);
  const timer = useRef<number | undefined>(undefined);

  const run = useRef<() => void>(() => undefined);
  const schedule = useCallback((ms: number | null) => {
    window.clearTimeout(timer.current);
    if (ms === null) return;
    timer.current = window.setTimeout(() => {
      // Con la pestaña oculta no se consulta; al volver, la app cambia `version` y se recarga.
      if (document.visibilityState === 'visible') run.current();
    }, ms);
  }, []);

  const put = useCallback(
    (next: T) => {
      seq.current++;
      failures.current = 0;
      setData(next);
      setError(null);
      schedule(fns.current.delay(next));
    },
    [schedule],
  );

  run.current = () => {
    window.clearTimeout(timer.current);
    const mine = ++seq.current;
    fns.current.load().then(
      (next) => {
        if (mine === seq.current) put(next);
      },
      (e: unknown) => {
        if (mine !== seq.current) return;
        setError(e instanceof Error ? e : new Error(String(e)));
        schedule(errorDelay(e instanceof ApiError ? e.status : 0, ++failures.current));
      },
    );
  };
  const reload = useCallback(() => run.current(), []);

  useEffect(() => {
    run.current();
    return () => {
      seq.current++;
      window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error, reload, put };
}
