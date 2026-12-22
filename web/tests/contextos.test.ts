import { describe, expect, it } from 'vitest';
import { answerOf, type SiloContext } from '../src/lib/contexto';
import { checklistOf, encargoContext, itemContext, projectNotesContext, projectTasksContext, type LoadedItems } from '../src/lib/contextos';
import { noteOf, type CompareResult, type Encargo, type RankedOffer } from '../src/lib/encargos.js';
import type { Item, ItemDetail, Project, RelatedItem, Scope } from '../src/lib/types';

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const item = (id: string, over: Partial<Item> = {}): Item => ({
  id, capture_id: null, scope: 'personal', kind: 'task', status: 'open', title: `Título ${id}`, summary: null, body_md: null, project_id: null, tags: [], people: [],
  priority: 'normal', due_at: null, remind_at: null, confidence: null, created_at: day(-9), updated_at: day(-9), ...over,
});
const project: Project = { id: 'p1', slug: 'viaje', name: 'Viaje', scope: 'personal', description: null, aliases: [], is_active: true, created_at: day(-9) };
const list = (items: Item[], over: Partial<LoadedItems> = {}): LoadedItems => ({ items, total: items.length, hasMore: false, filterKey: '{}', filtered: false, ...over });
const ask = (c: SiloContext, id: string) => answerOf(c.questions.find((q) => q.id === id)!);

describe('contexto de proyecto', () => {
  it('responde vencidas, próximas y prioridad con enlaces a cada tarea', () => {
    const c = projectTasksContext(project, list([item('a', { due_at: day(2) }), item('b', { due_at: day(-2) }), item('c', { remind_at: day(1), priority: 'high' }), item('d')]));
    expect(ask(c, 'vencidas')).toMatchObject({ text: 'Hay 1 tarea vencida.', facts: [{ label: 'Título b', href: '#item/b' }] });
    expect(ask(c, 'proximas')!.facts.map((f) => f.label)).toEqual(['Título c', 'Título a']);
    expect(ask(c, 'prioridad')!.facts).toHaveLength(1);
  });
  it('no usa ni nombra lo que pertenece a otro ámbito', () => {
    const c = projectTasksContext(project, list([item('a'), item('ajena', { scope: 'work', due_at: day(-1), priority: 'high' })]));
    for (const q of c.questions) {
      const a = answerOf(q)!;
      expect(JSON.stringify(a)).not.toContain('Título ajena');
      expect(a.note).toContain('1 de otro ámbito');
    }
    expect(c.area).toBe('personal');
    expect(projectTasksContext({ ...project, scope: 'work' }, list([])).area).toBe('work');
  });
  it('aclara lo que no revisó y separa conversaciones por filtro', () => {
    const items = Array.from({ length: 7 }, (_, i) => item(String(i), { due_at: day(-1 - i) }));
    const c = projectTasksContext(project, list(items, { total: 20, hasMore: true }));
    const a = ask(c, 'vencidas')!;
    expect(a.facts).toHaveLength(5);
    expect(a.note).toBe('Se muestran 5 de 7. Revisé 7 de 20.');
    expect(projectTasksContext(project, list(items, { filterKey: 'otro' })).key).not.toBe(c.key);
    expect(projectNotesContext(project, list(items)).key).not.toBe(c.key);
  });
  it('ordena las notas por último cambio y no falla sin datos', () => {
    const c = projectNotesContext(project, list([item('vieja', { kind: 'note' }), item('nueva', { kind: 'doc', updated_at: day(0) })]));
    expect(ask(c, 'cambios')!.text).toContain('Título nueva');
    expect(ask(projectNotesContext(project, list([])), 'cambios')!.facts).toEqual([{ label: 'Revisadas', value: '0' }]);
  });
});

const offer = (over: Partial<RankedOffer>): RankedOffer => ({
  title: 'Air', store: 'Uno', specs: {}, price: 100, currency: 'USD', shipping: 0, installments: null, inStock: true, url: 'https://example.com', observedAt: day(0), total: 100, warnings: [], ...over,
});
const result = (over: Partial<CompareResult> = {}): CompareResult => ({ kind: 'compare_prices', demo: false, summary: 'Listo', groups: [], excluded: [], warnings: [], ...over });
const encargo = (over: Partial<Encargo> = {}): Encargo => ({
  id: 'e1', area: 'work', kind: 'compare_prices', title: 'Comparar', status: 'done', note: 'Listo', stepsDone: 1, stepsTotal: 2, createdAt: day(-1), updatedAt: day(0), goal: 'x', constraints: {}, question: null,
  steps: [{ key: 'a', title: 'Buscar', status: 'done', detail: null, startedAt: null, finishedAt: null }, { key: 'b', title: 'Comprobar', status: 'failed', detail: null, startedAt: null, finishedAt: null }],
  events: [], result: null, revision: 1, ...over,
});

describe('contexto de encargo', () => {
  it('conserva el ámbito y cuenta qué espera', () => {
    const c = encargoContext(encargo({ status: 'waiting', note: 'Espera tu respuesta', question: '¿Dólares o pesos?' }), false);
    expect(c.area).toBe('work');
    expect(ask(c, 'estado')!.text).toBe('Necesita tu respuesta. ¿Dólares o pesos?');
    expect(ask(c, 'pasos')!.facts).toEqual([{ label: 'Comprobar', value: 'Falló' }]);
    expect(c.questions.some((q) => q.id === 'barata')).toBe(false);
  });
  it('avisa si los datos quedaron viejos', () => {
    expect(ask(encargoContext(encargo(), true), 'estado')!.note).toContain('puede haber cambiado');
    expect(ask(encargoContext(encargo(), false), 'estado')!.note).toBeUndefined();
  });
  it('compara solo totales conocidos y con posible stock', () => {
    const offers = [offer({ store: 'Sin total', total: null, price: 1 }), offer({ store: 'Agotada', total: 50, inStock: false }), offer({ store: 'Cara', total: 90 }), offer({ store: 'Barata', total: 80, inStock: null })];
    const a = ask(encargoContext(encargo({ result: result({ groups: [{ label: 'Air 16 GB', currency: 'USD', offers }] }) }), false), 'barata')!;
    expect(a.text).toContain('Barata');
    expect(a.note).toBe('1 oferta no informa el total y no se compara. Falta confirmar el stock.');
    expect(ask(encargoContext(encargo({ result: result({ groups: [{ label: 'X', currency: 'USD', offers: [offers[0]!] }] }) }), false), 'barata')).toBeNull();
  });
  it('no compara variantes ni monedas distintas, y marca la demo', () => {
    const groups = [{ label: 'A', currency: 'USD' as const, offers: [offer({})] }, { label: 'B', currency: 'ARS' as const, offers: [offer({ currency: 'ARS', total: 5 })] }];
    const a = ask(encargoContext(encargo({ result: result({ demo: undefined as unknown as boolean, groups }) }), false), 'barata')!;
    expect(a.text).toContain('no son equivalentes');
    expect(a.facts).toHaveLength(2);
    expect(`${a.source} ${a.note}`).toMatch(/demostración.*ficticios/);
  });
  it('omite la nota que repite el estado', () => {
    expect(noteOf({ status: 'pending', note: 'En cola' })).toBeNull();
    expect(noteOf({ status: 'waiting', note: 'Espera tu respuesta' })).toBeNull();
    expect(noteOf({ status: 'failed', note: 'Sin catálogo' })).toBe('Sin catálogo');
  });
});

describe('contexto de ítem', () => {
  const related = (id: string, scope: Scope, reason: RelatedItem['reason']): RelatedItem => ({ item: item(id, { scope }), reason, score: 1, detail: null });
  const detail = (over: Partial<Item> = {}, rel: RelatedItem[] = []): ItemDetail => ({ item: item('i', over), attachments: [], isPrivate: false, gcalUrl: null, related: rel });

  it('lee las casillas fuera de los bloques de código', () => {
    const md = '- [ ] **Llamar** [a Ana](x)\n- [x] Pagar [ ]\n```\n- [ ] código\n```\n1. [ ] Reservar';
    expect(checklistOf(md)).toEqual([{ text: 'Llamar a Ana', done: false }, { text: 'Pagar [ ]', done: true }, { text: 'Reservar', done: false }]);
    const a = ask(itemContext(detail({ body_md: md, status: 'done' }), null), 'pendiente')!;
    expect(a.text).toBe('Quedan 2 casillas sin marcar de 3.');
    expect(a.note).toBe('Figura como hecho.');
  });
  it('sin casillas ni fecha lo dice, con el estado como dato', () => {
    const c = itemContext(detail(), null);
    expect(ask(c, 'pendiente')).toMatchObject({ text: 'No tiene una lista de casillas para revisar.', facts: [{ label: 'Estado', value: 'Abierto' }] });
    expect(ask(c, 'fecha')!.text).toBe('No tiene fecha.');
    expect(ask(itemContext(detail({ due_at: day(-3) }), null), 'fecha')!.text).toMatch(/^Venció/);
  });
  it('no nombra relacionados ni proyecto de otro ámbito', () => {
    const c = itemContext(detail({}, [related('propio', 'personal', 'semantic'), related('fijado', 'personal', 'manual'), related('ajeno', 'work', 'manual')]), { ...project, name: 'Secreto', scope: 'work' });
    const a = ask(c, 'relacionado')!;
    expect(a.facts.map((f) => f.label)).toEqual(['Título fijado', 'Título propio']);
    expect(a.note).toBe('1 relacionado es de Trabajo y no se usa.');
    expect(JSON.stringify(a)).not.toMatch(/ajeno|Secreto/);
  });
});
