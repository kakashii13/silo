// Router por hash: #hoy, #pendientes, #buscar, #revisar, #mapa, #item/:id.
import { useEffect, useState } from 'react';

export const VIEW_KEYS = ['hoy', 'pendientes', 'buscar', 'revisar', 'mapa'] as const;
export type ViewKey = (typeof VIEW_KEYS)[number];
export type Route = { name: ViewKey } | { name: 'item'; id: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseHash(hash: string): Route {
  const h = hash.replace(/^#\/?/, '');
  const m = /^item\/([^/?#]+)$/.exec(h);
  if (m) {
    const id = decodeURIComponent(m[1]!);
    if (UUID_RE.test(id)) return { name: 'item', id };
  }
  return (VIEW_KEYS as readonly string[]).includes(h) ? { name: h as ViewKey } : { name: 'hoy' };
}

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

/** Vuelve a la vista anterior; si se entró directo a #item/:id, va a #hoy. */
export function goBack(): void {
  if (inAppDepth > 0 && history.length > 1) {
    inAppDepth = Math.max(0, inAppDepth - 2);
    history.back();
  } else {
    go('#hoy');
  }
}
