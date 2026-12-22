import { describe, expect, it } from 'vitest';
import { accessesFor, DESTINATIONS, sectionOf, shortcutOf, shortcutTarget, tabsFor, titleOf, VIEWS } from '../src/lib/navigation';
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

  it('agrupa Mapa en Memoria y Revisar y Semanal en Hoy', () => {
    expect(sectionOf('mapa')).toBe('biblioteca');
    expect(sectionOf('revisar')).toBe('hoy');
    expect(sectionOf('semanal')).toBe('hoy');
    expect(sectionOf('tareas')).toBe('tareas');
    expect(tabsFor('semanal').map((t) => t.key)).toEqual(['hoy', 'revisar', 'semanal']);
    expect(tabsFor('biblioteca').map((t) => t.key)).toEqual(['biblioteca', 'mapa']);
    expect(tabsFor('asistente')).toEqual([]);
    expect(titleOf('semanal')).toBe('Revisión semanal');
  });

  it('deja cada vista al alcance: destino, acceso, pestaña o buscador', () => {
    const reachable = new Set([...DESTINATIONS, ...accessesFor('all'), ...DESTINATIONS.flatMap((d) => tabsFor(d).map((t) => t.key)), 'buscar']);
    expect([...VIEW_KEYS].filter((k) => !reachable.has(k))).toEqual([]);
  });

  it('oculta Compras y Finanzas solo en Trabajo', () => {
    expect(accessesFor('work')).toEqual(['tareas', 'encargos']);
    for (const s of ['all', 'personal'] as const) expect(accessesFor(s)).toEqual(['tareas', 'encargos', 'finanzas', 'compras']);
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
