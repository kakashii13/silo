import { describe, expect, it } from 'vitest';
import { extractUrls, isDirectQuestion, mergeOverrides, parseShortcuts, stripQuestionMark } from '../src/ingest/shortcuts.js';

describe('parseShortcuts', () => {
  it('sin atajos devuelve el texto tal cual', () => {
    expect(parseShortcuts('comprar pan')).toEqual({ overrides: {}, text: 'comprar pan' });
  });

  it('interpreta ámbito y tipo combinados en cualquier orden', () => {
    expect(parseShortcuts('w: t: llamar a Juan')).toEqual({ overrides: { scope: 'work', kind: 'task' }, text: 'llamar a Juan' });
    expect(parseShortcuts('r:p: turno dentista')).toEqual({ overrides: { scope: 'personal', kind: 'reminder' }, text: 'turno dentista' });
  });

  it('acepta mayúsculas y espacios', () => {
    expect(parseShortcuts('  I :  una app de recetas').overrides).toEqual({ kind: 'idea' });
    expect(parseShortcuts('N: dato').overrides).toEqual({ kind: 'note' });
    expect(parseShortcuts('d: manual').overrides).toEqual({ kind: 'doc' });
  });

  it('un prefijo repetido no pisa el primero y queda como texto', () => {
    const r = parseShortcuts('w: p: algo');
    expect(r.overrides).toEqual({ scope: 'work' });
    expect(r.text).toBe('p: algo');
  });

  it('no confunde palabras normales ni URLs con prefijos', () => {
    expect(parseShortcuts('pedir turno').overrides).toEqual({});
    expect(parseShortcuts('https://example.com').overrides).toEqual({});
    expect(parseShortcuts('tarea: algo').overrides).toEqual({});
  });

  it('#privado en cualquier lugar marca privado y se quita del texto', () => {
    expect(parseShortcuts('clave del wifi es 1234 #privado')).toEqual({ overrides: { isPrivate: true }, text: 'clave del wifi es 1234' });
    expect(parseShortcuts('p: #privada nota médica').overrides).toEqual({ isPrivate: true, scope: 'personal' });
    expect(parseShortcuts('#privadosss no').overrides).toEqual({});
  });

  it('es estable en llamadas sucesivas (regex global sin estado colgado)', () => {
    expect(parseShortcuts('a #privado').overrides.isPrivate).toBe(true);
    expect(parseShortcuts('b #privado').overrides.isPrivate).toBe(true);
  });

  it('tolera null/undefined', () => {
    expect(parseShortcuts(undefined)).toEqual({ overrides: {}, text: '' });
  });
});

describe('mergeOverrides', () => {
  it('gana el primero definido y privado se propaga', () => {
    expect(mergeOverrides([{}, { scope: 'work' }, { scope: 'personal', kind: 'idea' }, { isPrivate: true }])).toEqual({
      scope: 'work',
      kind: 'idea',
      isPrivate: true,
    });
  });
});

describe('preguntas directas y URLs', () => {
  it('detecta ¿ y ?', () => {
    expect(isDirectQuestion('¿cuándo es la reunión?')).toBe(true);
    expect(isDirectQuestion('? algo')).toBe(true);
    expect(isDirectQuestion('reunión?')).toBe(false);
    expect(stripQuestionMark('?? qué dijo Ana')).toBe('qué dijo Ana');
  });

  it('extrae URLs sin puntuación final y sin duplicados', () => {
    expect(extractUrls('mirá https://a.com/x?y=1, y (https://b.org). https://a.com/x?y=1')).toEqual(['https://a.com/x?y=1', 'https://b.org']);
  });
});
