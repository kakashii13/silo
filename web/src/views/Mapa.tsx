// Vista Mapa: el motor Canvas se carga perezosamente (bundle inicial liviano).
import { lazy, Suspense } from 'react';
import { Loading } from '../components/ui';
import { useApp } from '../lib/app';

const KnowledgeGraph = lazy(() => import('../components/KnowledgeGraph'));

export function Mapa() {
  const { scopeParam } = useApp();
  return (
    <div className="h-[calc(100dvh-10.5rem)] min-h-[480px] md:h-[calc(100dvh-7.5rem)]">
      <Suspense fallback={<Loading label="Cargando mapa…" />}>
        <KnowledgeGraph key={scopeParam || 'all'} scope={scopeParam} />
      </Suspense>
    </div>
  );
}
