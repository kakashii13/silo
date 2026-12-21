export const VIEW_KEYS = ['hoy', 'tareas', 'biblioteca', 'buscar', 'revisar', 'mapa', 'semanal', 'compras', 'finanzas'] as const;
export type ViewKey = (typeof VIEW_KEYS)[number];
export type Route =
  | { name: Exclude<ViewKey, 'biblioteca'> }
  | { name: 'biblioteca'; projectId?: string }
  | { name: 'proyecto'; slug: string }
  | { name: 'item'; id: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
/** Rutas viejas que siguen funcionando (favoritos, links compartidos). */
const ALIASES: Record<string, ViewKey> = { pendientes: 'tareas' };

function safeDecode(v: string): string | null {
  try {
    return decodeURIComponent(v);
  } catch {
    return null;
  }
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '');
  const [path = '', query = ''] = raw.split('?', 2);
  const item = /^item\/([^/?#]+)$/.exec(path);
  if (item) {
    const id = safeDecode(item[1]!);
    if (id && UUID_RE.test(id)) return { name: 'item', id };
  }
  const project = /^proyecto\/([^/?#]+)$/.exec(path);
  if (project) {
    const slug = safeDecode(project[1]!)?.toLowerCase();
    if (slug && SLUG_RE.test(slug)) return { name: 'proyecto', slug };
  }
  const key = ALIASES[path] ?? path;
  if (key === 'biblioteca') {
    const pid = new URLSearchParams(query).get('proyecto');
    return pid && (pid === 'none' || UUID_RE.test(pid)) ? { name: 'biblioteca', projectId: pid } : { name: 'biblioteca' };
  }
  return (VIEW_KEYS as readonly string[]).includes(key) ? ({ name: key } as Route) : { name: 'hoy' };
}

