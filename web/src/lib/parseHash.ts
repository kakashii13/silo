export const VIEW_KEYS = ['asistente', 'hoy', 'actividad', 'tareas', 'biblioteca', 'buscar', 'revisar', 'mapa', 'semanal', 'compras', 'finanzas', 'encargos'] as const;
export type ViewKey = (typeof VIEW_KEYS)[number];
export type Route =
  | { name: Exclude<ViewKey, 'biblioteca' | 'encargos'> }
  /** `open`: detalle de un encargo. El ámbito viaja en el enlace porque la API lo exige. */
  | { name: 'encargos'; open?: { area: 'personal' | 'work'; id: string } }
  | { name: 'biblioteca'; projectId?: string }
  | { name: 'proyecto'; slug: string }
  | { name: 'item'; id: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENCARGO_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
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
  const encargo = /^encargos\/(personal|work)\/([^/?#]+)$/.exec(path);
  if (encargo) {
    const id = safeDecode(encargo[2]!);
    if (id && ENCARGO_ID_RE.test(id)) return { name: 'encargos', open: { area: encargo[1] as 'personal' | 'work', id } };
  }
  // Un enlace roto a un encargo cae en la lista, no en el inicio.
  if (path.startsWith('encargos/')) return { name: 'encargos' };
  const key = ALIASES[path] ?? path;
  if (key === 'biblioteca') {
    const pid = new URLSearchParams(query).get('proyecto');
    return pid && (pid === 'none' || UUID_RE.test(pid)) ? { name: 'biblioteca', projectId: pid } : { name: 'biblioteca' };
  }
  return (VIEW_KEYS as readonly string[]).includes(key) ? ({ name: key } as Route) : { name: 'asistente' };
}

