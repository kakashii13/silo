// Contexto del panel de Silo: qué selección se está mirando y qué se puede responder con sus datos.
// Todo se calcula en el navegador con datos que la vista ya cargó. Este módulo no hace pedidos de red ni guarda nada.
import { projectHref, type Route } from './router';
import type { Project, ScopeFilter } from './types';

/** Dato que respalda una respuesta. `href` solo admite enlaces internos (`#…`). */
export type SiloFact = { label: string; value: string; href?: string };

export type SiloAnswer = {
  text: string;
  /** Al menos un dato visible: sin respaldo no hay respuesta. */
  facts: readonly [SiloFact, ...SiloFact[]];
  /** De dónde salen los datos, en palabras. Ej.: "Movimientos cargados en Finanzas". */
  source: string;
  /** Límite propio de esta respuesta. */
  note?: string;
};

export type SiloQuestion = {
  /** Estable dentro de la selección. */
  id: string;
  label: string;
  /** Palabras que también llevan a esta pregunta al escribir. */
  keywords?: readonly string[];
  /** Síncrona y sin efectos. null = los datos cargados no alcanzan. */
  answer: () => SiloAnswer | null;
};

export type SiloContext = {
  /** Identidad de la selección. Si cambia, la conversación empieza de nuevo. */
  key: string;
  /** Ámbito de los datos. 'all' solo si mezcla Personal y Trabajo a propósito. */
  area: ScopeFilter;
  title: string;
  detail?: string;
  questions: readonly SiloQuestion[];
  /** Qué no puede contestar Silo sobre esta selección. */
  limits?: readonly string[];
};

/** Lo que registró una vista, con la ruta y el ámbito que estaban vigentes en ese momento. */
export type Registration = { routeKey: string; scope: ScopeFilter; context: SiloContext | null };

export type Resolved = { status: 'ready'; context: SiloContext } | { status: 'blocked'; area: ScopeFilter } | { status: 'empty' };

export function routeKeyOf(route: Route): string {
  if (route.name === 'proyecto') return `proyecto/${route.slug}`;
  if (route.name === 'item') return `item/${route.id}`;
  if (route.name === 'encargos' && route.open) return `encargos/${route.open.area}/${route.open.id}`;
  if (route.name === 'biblioteca' && route.projectId) return `biblioteca/${route.projectId}`;
  return route.name;
}

export function admits(area: ScopeFilter, scope: ScopeFilter): boolean {
  return scope === 'all' || area === scope;
}

/**
 * Contexto vigente. Gana la última registración de esta ruta y este ámbito; si no hay, vale el contexto base.
 * Una registración de otra ruta u otro ámbito se ignora aunque la vista todavía no se haya desmontado.
 */
export function resolveContext(input: { scope: ScopeFilter; routeKey: string; registrations: Iterable<Registration>; base: SiloContext | null }): Resolved {
  let context = input.base;
  for (const r of input.registrations) if (r.context && r.routeKey === input.routeKey && r.scope === input.scope) context = r.context;
  if (!context) return { status: 'empty' };
  return admits(context.area, input.scope) ? { status: 'ready', context } : { status: 'blocked', area: context.area };
}

/** Clave de la conversación: cambia con el ámbito, la ruta o la selección. */
export function threadKey(scope: ScopeFilter, routeKey: string, resolved: Resolved): string {
  return JSON.stringify([scope, routeKey, resolved.status, resolved.status === 'ready' ? [resolved.context.area, resolved.context.key] : null]);
}

/** Ejecuta la pregunta y descarta lo que no traiga datos y fuente. */
export function answerOf(question: SiloQuestion): SiloAnswer | null {
  try {
    const a = question.answer();
    return a && a.text.trim() && a.source.trim() && a.facts.length ? a : null;
  } catch {
    return null;
  }
}

/** Solo enlaces internos: el panel no lleva a otros sitios. */
export function internalHref(href: string | undefined): string | null {
  return href && /^#[a-z]/.test(href) ? href : null;
}

const STOP = new Set(
  'a al algo como con cual cuales cuando cuanta cuantas cuanto cuantos de del donde el en es esa ese eso esta estan estas este esto estos fue ha hay la las lo los me mi mis mas menos no o para pero por porque que quien se si silo sin sobre son su sus te tengo tiene tienen un una uno unos y ya yo'.split(' '),
);

function words(s: string): string[] {
  const plain = s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return [...new Set(plain.split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)))];
}

/** Misma palabra o misma raíz larga (gasté ≈ gasto, tareas ≈ tarea). */
function similar(a: string, b: string): boolean {
  if (a === b) return true;
  const n = Math.max(4, Math.min(a.length, b.length) - 1);
  return a.length >= 4 && b.length >= 4 && a.slice(0, n) === b.slice(0, n);
}

/**
 * Busca la pregunta sugerida que corresponde a un texto libre. Es una comparación de palabras, no IA:
 * ante la duda devuelve null, porque contestar otra cosa es peor que no contestar.
 */
export function matchQuestion(text: string, context: SiloContext): SiloQuestion | null {
  const exact = words(text).join(' ');
  // Las palabras del título ("diciembre") no distinguen una pregunta de otra.
  const about = words(`${context.title} ${context.detail ?? ''}`);
  const asked = words(text).filter((w) => !about.includes(w));
  let best: { q: SiloQuestion; score: number } | null = null;
  let tie = false;
  for (const q of context.questions) {
    if (exact && words(q.label).join(' ') === exact) return q;
    const known = words([q.label, ...(q.keywords ?? [])].join(' '));
    const score = asked.length ? asked.filter((w) => known.some((k) => similar(w, k))).length / asked.length : 0;
    if (score <= 0.5) continue;
    if (!best || score > best.score) {
      best = { q, score };
      tie = false;
    } else if (score === best.score) tie = true;
  }
  return best && !tie ? best.q : null;
}

// ---------------------------------------------------------------------------
// Contexto base: lo que el shell ya sabe (proyectos y conteos) cuando la vista no registró nada.
// ---------------------------------------------------------------------------

const PROJECT_ROUTES: ReadonlySet<Route['name']> = new Set<Route['name']>(['asistente', 'hoy', 'actividad', 'tareas', 'biblioteca', 'mapa', 'revisar', 'semanal']);
const COUNTS_SOURCE = 'Conteos de proyectos activos en Silo';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function baseContext(route: Route, app: { scope: ScopeFilter; projects: readonly Project[]; projectsLoaded: boolean }, viewTitle: string): SiloContext | null {
  if (!app.projectsLoaded) return null;
  if (route.name === 'proyecto') {
    const p = app.projects.find((x) => x.slug === route.slug);
    return p ? projectContext(p) : null;
  }
  if (!PROJECT_ROUTES.has(route.name)) return null;
  const list = app.projects.filter((p) => admits(p.scope, app.scope));
  return {
    key: 'proyectos',
    area: app.scope,
    title: viewTitle,
    detail: 'Proyectos activos',
    limits: ['Uso solo los conteos de tus proyectos activos. No leo el contenido de esta vista ni lo que no tiene proyecto.'],
    questions: [
      {
        id: 'proyectos-con-tareas',
        label: '¿Qué proyectos tienen más tareas abiertas?',
        keywords: ['pendientes', 'pendiente'],
        answer: () => {
          // Un proyecto sin conteo no es un proyecto en cero.
          const counted = list.flatMap((p) => (p.counts ? [{ p, n: p.counts.openTasks }] : []));
          if (!counted.length) return null;
          const open = counted.filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.p.name.localeCompare(b.p.name, 'es'));
          const [first, ...rest] = open.slice(0, 5).map(({ p, n }): SiloFact => ({ label: p.name, value: plural(n, 'tarea', 'tareas'), href: projectHref(p.slug) }));
          const missing = list.length - counted.length;
          const notes = [
            open.length > 5 ? `Se muestran 5 de ${open.length}.` : '',
            missing ? `${plural(missing, 'proyecto no informa', 'proyectos no informan')} su conteo.` : '',
          ].filter(Boolean);
          return {
            text: first
              ? `${plural(open.length, 'proyecto tiene', 'proyectos tienen')} tareas abiertas: ${open.reduce((s, x) => s + x.n, 0)} en total.`
              : 'Ninguno de tus proyectos activos tiene tareas abiertas.',
            facts: first ? [first, ...rest] : [{ label: 'Proyectos revisados', value: String(counted.length) }],
            source: COUNTS_SOURCE,
            ...(notes.length ? { note: notes.join(' ') } : {}),
          };
        },
      },
    ],
  };
}

function projectContext(p: Project): SiloContext {
  return {
    key: `proyecto:${p.id}`,
    area: p.scope,
    title: p.name,
    detail: 'Proyecto',
    limits: ['Conozco los conteos del proyecto, no el contenido de sus tareas y notas.'],
    questions: [
      {
        id: 'que-hay',
        label: '¿Cuántas tareas quedan abiertas?',
        keywords: ['pendiente', 'pendientes', 'notas'],
        answer: () =>
          p.counts
            ? {
                text: p.counts.openTasks ? `En ${p.name} ${p.counts.openTasks === 1 ? 'queda 1 tarea abierta' : `quedan ${p.counts.openTasks} tareas abiertas`}.` : `No quedan tareas abiertas en ${p.name}.`,
                facts: [
                  { label: 'Tareas abiertas', value: String(p.counts.openTasks) },
                  { label: 'Notas y docs', value: String(p.counts.knowledge) },
                ],
                source: COUNTS_SOURCE,
              }
            : null,
      },
    ],
  };
}
