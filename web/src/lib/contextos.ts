// Contextos del panel de Silo para proyecto, encargo e ítem. Funciones puras sobre datos que la vista ya cargó.
// Solo usan datos del mismo ámbito que la selección: lo de otro ámbito se cuenta como omitido, sin mostrar su contenido.
import type { SiloAnswer, SiloContext, SiloFact, SiloQuestion } from './contexto';
import { canRetry, formatPrice, isDemo, noteOf, STATUS_META, type Encargo } from './encargos.js';
import { formatDay, formatWhen, itemDate, KIND_LABELS, PRIORITY_LABELS, SCOPE_LABELS, STATUS_LABELS } from './format';
import { markdownCheckboxLines, plainPreview } from './markdown';
import type { Item, ItemDetail, Project, Scope } from './types';

const MAX = 5;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const itemHref = (i: Pick<Item, 'id'>) => `#item/${encodeURIComponent(i.id)}`;

/** Hasta cinco datos, o el de reserva si no hay ninguno: una respuesta siempre lleva respaldo. */
function facts<T>(list: readonly T[], toFact: (v: T) => SiloFact, fallback: SiloFact): SiloAnswer['facts'] {
  const [first, ...rest] = list.slice(0, MAX).map(toFact);
  return first ? [first, ...rest] : [fallback];
}
const shownNote = (n: number) => (n > MAX ? `Se muestran ${MAX} de ${n}.` : '');
function note(...parts: string[]): { note?: string } {
  const text = parts.filter(Boolean).join(' ');
  return text ? { note: text } : {};
}

// ---------------------------------------------------------------------------
// Proyecto
// ---------------------------------------------------------------------------

/** Lo cargado de un listado del proyecto, con el filtro que lo produjo. */
export type LoadedItems = { items: readonly Item[]; total: number; hasMore: boolean; filterKey: string; filtered: boolean };

function ownItems(p: Project, list: LoadedItems) {
  const items = list.items.filter((i) => i.scope === p.scope);
  const others = list.items.length - items.length;
  const limits = [
    list.hasMore ? `Revisé ${list.items.length} de ${list.total}.` : '',
    others ? `${others === 1 ? 'Hay 1 de otro ámbito, que no uso' : `Hay ${others} de otro ámbito, que no uso`}.` : '',
  ];
  return { items, limits, checked: { label: 'Revisadas', value: String(items.length) } satisfies SiloFact };
}

export function projectTasksContext(p: Project, list: LoadedItems): SiloContext {
  const own = ownItems(p, list);
  const source = 'Tareas cargadas del proyecto';
  const dated = own.items.flatMap((i) => {
    const date = itemDate(i);
    return date ? [{ i, date, at: new Date(date).getTime() }] : [];
  });
  dated.sort((a, b) => a.at - b.at);
  const dateFact = ({ i, date }: { i: Item; date: string }): SiloFact => ({ label: i.title, value: formatWhen(date), href: itemHref(i) });
  return {
    key: `proyecto:${p.id}:tareas:${list.filterKey}`,
    area: p.scope,
    title: p.name,
    detail: list.filtered ? 'Tareas abiertas, con filtro de fechas' : 'Tareas abiertas',
    limits: ['Uso el título, la fecha y la prioridad de las tareas cargadas. No leo su contenido.'],
    questions: [
      {
        id: 'vencidas',
        label: '¿Qué tareas están vencidas?',
        keywords: ['atrasadas', 'vencieron', 'pendientes'],
        answer: () => {
          const now = Date.now();
          const late = dated.filter((d) => d.at < now);
          return {
            text: late.length ? `Hay ${plural(late.length, 'tarea vencida', 'tareas vencidas')}.` : 'Ninguna de las tareas cargadas está vencida.',
            facts: facts(late, dateFact, own.checked),
            source,
            ...note(shownNote(late.length), ...own.limits),
          };
        },
      },
      {
        id: 'proximas',
        label: '¿Qué vence primero?',
        keywords: ['próximas', 'siguiente', 'fecha', 'plazo'],
        answer: () => {
          const now = Date.now();
          const next = dated.filter((d) => d.at >= now);
          return {
            text: next[0] ? `Lo próximo es «${next[0].i.title}», ${formatWhen(next[0].date)}.` : 'Ninguna de las tareas cargadas tiene una fecha futura.',
            facts: facts(next, dateFact, own.checked),
            source,
            ...note(shownNote(next.length), ...own.limits),
          };
        },
      },
      {
        id: 'prioridad',
        label: '¿Cuáles tienen prioridad alta?',
        keywords: ['importantes', 'urgentes'],
        answer: () => {
          const high = own.items.filter((i) => i.priority === 'high');
          return {
            text: high.length ? `Hay ${plural(high.length, 'tarea', 'tareas')} con prioridad alta.` : 'Ninguna de las tareas cargadas tiene prioridad alta.',
            facts: facts(high, (i) => ({ label: i.title, value: formatWhen(itemDate(i)) || 'Sin fecha', href: itemHref(i) }), own.checked),
            source,
            ...note(shownNote(high.length), ...own.limits),
          };
        },
      },
    ],
  };
}

export function projectNotesContext(p: Project, list: LoadedItems): SiloContext {
  const own = ownItems(p, list);
  return {
    key: `proyecto:${p.id}:notas:${list.filterKey}`,
    area: p.scope,
    title: p.name,
    detail: list.filtered ? 'Notas y docs, con filtros' : 'Notas y docs',
    limits: ['Uso el título y la fecha de las notas cargadas. No resumo su contenido.'],
    questions: [
      {
        id: 'cambios',
        label: '¿Qué cambió último?',
        keywords: ['reciente', 'recientes', 'actualizado', 'nuevas'],
        answer: () => {
          const recent = [...own.items].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
          return {
            text: recent[0] ? `Lo último que cambió entre lo cargado es «${recent[0].title}».` : 'No hay notas ni docs cargados.',
            facts: facts(recent, (i) => ({ label: i.title, value: formatDay(i.updated_at), href: itemHref(i) }), own.checked),
            source: 'Notas y docs cargados del proyecto',
            ...note(shownNote(recent.length), ...own.limits),
          };
        },
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Encargo
// ---------------------------------------------------------------------------

export function encargoContext(e: Encargo, stale: boolean): SiloContext {
  const status = STATUS_META[e.status];
  const old = stale ? 'No se pudo actualizar: puede haber cambiado.' : '';
  const base = [
    { label: 'Estado', value: status.label },
    { label: 'Actualizado', value: formatWhen(e.updatedAt) },
  ] as const;
  const { result } = e;
  const demo = result ? isDemo(result) : false;
  const questions: SiloQuestion[] = [
    {
      id: 'estado',
      label: '¿En qué estado está?',
      keywords: ['avance', 'espera', 'falta', 'progreso'],
      answer: () => {
        const detail = e.status === 'waiting' ? e.question : result ? null : noteOf(e);
        const text = [`${status.label}.`, detail ?? '', canRetry(e.status) ? 'No avanza solo: podés reintentarlo o editar el pedido.' : ''].filter(Boolean).join(' ');
        return {
          text,
          facts: e.stepsTotal ? [...base, { label: 'Pasos hechos', value: `${e.stepsDone} de ${e.stepsTotal}` }] : base,
          source: 'Encargo guardado en Silo',
          ...note(old),
        };
      },
    },
  ];
  if (e.steps.length) {
    questions.push({
      id: 'pasos',
      label: '¿Qué pasos quedan?',
      keywords: ['pendientes', 'terminar'],
      answer: () => {
        const left = e.steps.filter((s) => s.status !== 'done');
        const labels = { pending: 'Pendiente', running: 'En curso', failed: 'Falló' } as const;
        return {
          text: left.length ? `${left.length === 1 ? 'Queda 1 paso' : `Quedan ${left.length} pasos`} sin completar.` : 'Todos los pasos están hechos.',
          facts: facts(left, (s) => ({ label: s.title, value: s.status === 'done' ? 'Hecho' : labels[s.status] }), { label: 'Pasos hechos', value: `${e.stepsDone} de ${e.stepsTotal}` }),
          source: 'Pasos del encargo',
          ...note(shownNote(left.length), e.status === 'cancelled' ? 'El encargo está cancelado.' : '', old),
        };
      },
    });
  }
  if (result) {
    questions.push({
      id: 'barata',
      label: '¿Cuál es la opción más barata?',
      keywords: ['precio', 'conviene', 'barato', 'oferta', 'mejor'],
      answer: () => {
        // Las variantes no son equivalentes entre sí y pueden tener otra moneda: se elige dentro de cada una.
        const best = result.groups.flatMap((g) => {
          const [first] = g.offers.flatMap((o) => (o.total !== null && o.inStock !== false ? [{ g, o, total: o.total }] : [])).sort((a, b) => a.total - b.total);
          return first ? [first] : [];
        });
        const [first] = best;
        if (!first) return null;
        const offers = result.groups.flatMap((g) => g.offers);
        const unknown = offers.filter((o) => o.total === null).length;
        const unsure = best.filter((b) => b.o.inStock === null).length;
        return {
          text: best.length === 1 ? `La más barata es ${first.o.title}, en ${first.o.store}.` : 'Las variantes no son equivalentes. Esta es la más barata de cada una.',
          facts: facts(best, (b) => ({ label: `${b.g.label} · ${b.o.store}`, value: formatPrice(b.total, b.o.currency) }), base[0]),
          source: demo ? 'Resultado de demostración' : 'Resultado guardado del encargo',
          ...note(
            demo ? 'Las ofertas y los precios son ficticios.' : '',
            shownNote(best.length),
            unknown ? `${plural(unknown, 'oferta no informa', 'ofertas no informan')} el total y no se ${unknown === 1 ? 'compara' : 'comparan'}.` : '',
            unsure ? 'Falta confirmar el stock.' : '',
            old,
          ),
        };
      },
    });
  }
  return {
    key: `encargo:${e.area}/${e.id}`,
    area: e.area,
    title: e.title,
    detail: 'Encargo',
    limits: ['Uso lo guardado en el encargo. No consulto tiendas ni cambio el pedido.'],
    questions,
  };
}

// ---------------------------------------------------------------------------
// Ítem
// ---------------------------------------------------------------------------

/** Casillas del contenido, fuera de los bloques de código. */
export function checklistOf(md: string | null): Array<{ text: string; done: boolean }> {
  const lines = (md ?? '').split('\n');
  return markdownCheckboxLines(md).map((n) => {
    const line = lines[n - 1] ?? '';
    return { text: plainPreview(line, 80) || 'Sin texto', done: /\[([ xX])\]/.exec(line)?.[1] !== ' ' };
  });
}

/** `project` se pasa solo si se conoce. Si es de otro ámbito no se nombra. */
export function itemContext(d: ItemDetail, project: { name: string; slug: string; scope: Scope } | null): SiloContext {
  const { item } = d;
  const state: SiloFact = { label: 'Estado', value: STATUS_LABELS[item.status] };
  const closed = item.status === 'done' || item.status === 'archived';
  const source = 'Ítem guardado en Silo';
  return {
    key: `item:${item.id}`,
    area: item.scope,
    title: item.title,
    detail: KIND_LABELS[item.kind],
    limits: ['Uso la versión guardada, sin los cambios que tengas en el editor. No interpreto el texto.'],
    questions: [
      {
        id: 'pendiente',
        label: '¿Qué queda pendiente?',
        keywords: ['falta', 'casillas', 'checklist', 'estado'],
        answer: () => {
          const list = checklistOf(item.body_md);
          const left = list.filter((c) => !c.done);
          const text = !list.length
            ? 'No tiene una lista de casillas para revisar.'
            : left.length
              ? `${left.length === 1 ? 'Queda 1 casilla' : `Quedan ${left.length} casillas`} sin marcar de ${list.length}.`
              : `Todas las casillas están marcadas (${list.length}).`;
          return { text, facts: facts(left, (c) => ({ label: c.text, value: 'Pendiente' }), state), source, ...note(shownNote(left.length), closed && left.length ? `Figura como ${STATUS_LABELS[item.status].toLowerCase()}.` : '') };
        },
      },
      {
        id: 'fecha',
        label: '¿Para cuándo es?',
        keywords: ['vence', 'vencimiento', 'fecha', 'plazo', 'aviso'],
        answer: () => {
          const date = itemDate(item);
          const late = date !== null && !closed && new Date(date).getTime() < Date.now();
          return {
            text: !date ? 'No tiene fecha.' : item.due_at ? `${late ? 'Venció' : 'Vence'} ${formatWhen(date)}.` : `El aviso es ${formatWhen(date)}.`,
            facts: [
              state,
              { label: 'Prioridad', value: PRIORITY_LABELS[item.priority] },
              ...(item.due_at ? [{ label: 'Vencimiento', value: formatWhen(item.due_at) }] : []),
              ...(item.remind_at ? [{ label: 'Aviso', value: formatWhen(item.remind_at) }] : []),
            ],
            source,
          };
        },
      },
      {
        id: 'relacionado',
        label: '¿Con qué está relacionado?',
        keywords: ['relacionados', 'vínculos', 'vinculado', 'proyecto'],
        answer: () => {
          const own = d.related.filter((r) => r.item.scope === item.scope);
          const others = d.related.length - own.length;
          const linked = own.filter((r) => r.reason === 'manual').length;
          const inProject = project && project.scope === item.scope ? ` Está en el proyecto ${project.name}.` : '';
          return {
            text: `${own.length ? `Tiene ${plural(linked, 'vínculo hecho a mano', 'vínculos hechos a mano')} y ${plural(own.length - linked, 'sugerido', 'sugeridos')}.` : 'No hay relacionados para mostrar.'}${inProject}`,
            facts: facts(
              [...own].sort((a, b) => Number(b.reason === 'manual') - Number(a.reason === 'manual')),
              (r) => ({ label: r.item.title, value: r.reason === 'manual' ? 'Vinculado' : 'Sugerido', href: itemHref(r.item) }),
              { label: 'Relacionados', value: '0' },
            ),
            source: 'Relacionados al abrir el ítem',
            ...note(shownNote(own.length), others ? `${plural(others, 'relacionado es', 'relacionados son')} de ${SCOPE_LABELS[item.scope === 'work' ? 'personal' : 'work']} y no se ${others === 1 ? 'usa' : 'usan'}.` : ''),
          };
        },
      },
    ],
  };
}
