// Router por hash: #asistente (inicio), #hoy, #actividad, #tareas (alias #pendientes), #biblioteca, #buscar, #revisar, #mapa, #semanal,
// #encargos, #encargos/:ambito/:id, #proyecto/:slug e #item/:id. #biblioteca acepta ?proyecto=<id|none> como filtro inicial.
import { useEffect, useState } from 'react';

import { parseHash, type Route } from './parseHash.js';
export * from './parseHash.js';

/** Cantidad de navegaciones dentro de la app (para decidir si "Volver" puede usar history.back()). */
let inAppDepth = 0;

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  useEffect(() => {
    const onHash = () => {
      inAppDepth++;
      setRoute(parseHash(location.hash));
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return route;
}

export function go(hash: string): void {
  if (location.hash === hash) return;
  location.hash = hash;
}

export function openItem(id: string): void {
  go(`#item/${encodeURIComponent(id)}`);
}

export function projectHref(slug: string): string {
  return `#proyecto/${encodeURIComponent(slug)}`;
}

export function openProject(slug: string): void {
  go(projectHref(slug));
}

/** Vuelve a la vista anterior; si se entró directo a #item/:id, va al inicio. */
export function goBack(): void {
  if (inAppDepth > 0 && history.length > 1) {
    inAppDepth = Math.max(0, inAppDepth - 2);
    history.back();
  } else {
    go('#asistente');
  }
}
