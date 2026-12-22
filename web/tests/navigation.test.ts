import { describe, expect, it } from 'vitest';
import { allViews, DESTINATIONS, sectionOf, shortcutOf, shortcutTarget, spacesFor, tabsFor, titleOf, VIEWS } from '../src/lib/navigation';
import { parseHash, VIEW_KEYS } from '../src/lib/parseHash';

const ID = '0b8f7a52-6f0e-4a53-9a55-0a4f5f1f2c11';

describe('parseHash', () => {
  it('abre Asistente por defecto y ante una ruta desconocida', () => {
    for (const h of ['', '#', '#/', '#asistente', '#noexiste', '#item/roto', '#proyecto/%E0']) expect(parseHash(h)).toEqual({ name: 'asistente' });
  });

  it('conserva todos los enlaces anteriores', () => {
    for (const k of ['hoy', 'tareas', 'biblioteca', 'buscar', 'revisar', 'mapa', 'semanal', 'compras', 'finanzas', 'encargos']) {
      expect(parseHash(`#${k}`)).toEqual({ name: k });
      expect(parseHash(`#/${k}`)).toEqual({ name: k });
    }
    expect(parseHash('#pendientes')).toEqual({ name: 'tareas' });
    expect(parseHash('#biblioteca?proyecto=none')).toEqual({ name: 'biblioteca', projectId: 'none' });
    expect(parseHash(`#biblioteca?proyecto=${ID}`)).toEqual({ name: 'biblioteca', projectId: ID });
    expect(parseHash('#biblioteca?proyecto=otro')).toEqual({ name: 'biblioteca' });
    expect(parseHash(`#item/${ID}`)).toEqual({ name: 'item', id: ID });
    expect(parseHash('#proyecto/mi-proyecto')).toEqual({ name: 'proyecto', slug: 'mi-proyecto' });
    expect(parseHash('#encargos/work/abc')).toEqual({ name: 'encargos', open: { area: 'work', id: 'abc' } });
    expect(parseHash('#encargos/otro/abc')).toEqual({ name: 'encargos' });
  });

  it('reconoce Actividad', () => expect(parseHash('#actividad')).toEqual({ name: 'actividad' }));
});

describe('navegación', () => {
  it('tiene cuatro destinos en orden', () => {
    expect(DESTINATIONS.map((k) => VIEWS[k].label)).toEqual(['Asistente', 'Hoy', 'Actividad', 'Memoria']);
  });

  it('agrupa Mapa en Memoria, Revisar y Semanal en Hoy, y Tareas y Encargos en Actividad', () => {
    expect(sectionOf('mapa')).toBe('biblioteca');
    expect(sectionOf('revisar')).toBe('hoy');
    expect(sectionOf('semanal')).toBe('hoy');
    for (const k of ['tareas', 'encargos'] as const) expect(sectionOf(k)).toBe('actividad');
    expect(sectionOf('finanzas')).toBe('finanzas');
    expect(tabsFor('tareas').map((t) => t.key)).toEqual(['actividad', 'tareas', 'encargos']);
    expect(tabsFor('semanal').map((t) => t.key)).toEqual(['hoy', 'revisar', 'semanal']);
    expect(tabsFor('biblioteca').map((t) => t.key)).toEqual(['biblioteca', 'mapa']);
    expect(tabsFor('asistente')).toEqual([]);
    expect(titleOf('semanal')).toBe('Revisión semanal');
  });

  it('deja cada vista al alcance una sola vez', () => {
    expect([...allViews('all')].sort()).toEqual([...VIEW_KEYS].sort());
    // Ningún espacio repite un destino ni una pestaña.
    const grouped = DESTINATIONS.flatMap((d) => [d, ...tabsFor(d).map((t) => t.key)]);
    expect(spacesFor('all').filter((k) => grouped.includes(k))).toEqual([]);
  });

  it('oculta Compras y Finanzas solo en Trabajo', () => {
    expect(spacesFor('work')).toEqual([]);
    expect(allViews('work')).toEqual(expect.arrayContaining(['tareas', 'encargos', 'revisar', 'semanal', 'mapa', 'buscar']));
    for (const k of ['finanzas', 'compras'] as const) expect(allViews('work')).not.toContain(k);
    for (const s of ['all', 'personal'] as const) expect(spacesFor(s)).toEqual(['finanzas', 'compras']);
  });

  it('mantiene los atajos 1–9 y suma el 0', () => {
    expect([...'0123456789'].map((k) => shortcutTarget(k, 'all'))).toEqual(['asistente', 'hoy', 'tareas', 'biblioteca', 'buscar', 'revisar', 'mapa', 'semanal', 'compras', 'finanzas']);
    expect(shortcutTarget('8', 'work')).toBeNull();
    expect(shortcutTarget('9', 'work')).toBeNull();
    expect(shortcutTarget('x', 'all')).toBeNull();
    expect(shortcutOf('mapa')).toBe('6');
    expect(shortcutOf('actividad')).toBeUndefined();
  });
});
