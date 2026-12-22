// Estados de carga y error compartidos por las vistas: siempre dicen si lo visible quedó viejo y permiten reintentar.
import { useApp } from '../lib/app';
import type { PagedItems } from '../lib/paged';
import { Button, ErrorBox, Loading } from './ui';

export function LoadError({ message, stale = false, onRetry }: { message: string; stale?: boolean; onRetry: () => void }) {
  return (
    <div role="alert">
      <ErrorBox>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 break-words">
            {message}
            {stale ? ' Lo que ves puede estar desactualizado.' : ''}
          </span>
          <Button size="sm" onClick={onRetry}>
            Reintentar
          </Button>
        </div>
      </ErrorBox>
    </div>
  );
}

/** Carga o error de un listado paginado. Sin nada que avisar no dibuja nada. */
export function PagedState({ paged }: { paged: PagedItems }) {
  const { bump } = useApp();
  if (!paged.items && paged.loading) return <Loading />;
  if (!paged.error) return null;
  return <LoadError message={`No se pudo cargar la lista: ${paged.error.message}.`} stale={Boolean(paged.items)} onRetry={bump} />;
}
