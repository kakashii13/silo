import { describe, expect, it } from 'vitest';
import { extractMarkdownHeadings, markdownCheckboxLines, plainPreview, safeHref, slugifyHeading, toggleMarkdownCheckbox } from '../web/src/lib/markdown.js';

describe('extractMarkdownHeadings', () => {
  it('extrae h1–h3 con nivel, texto limpio, línea e IDs deterministas', () => {
    const md = ['# Plan de **lanzamiento**', '', 'texto', '## Próximos `pasos`', '### [Riesgos](https://example.com)', '#### Detalle (no entra)', '## Cierre ##'].join('\n');
    expect(extractMarkdownHeadings(md)).toEqual([
      { level: 1, text: 'Plan de lanzamiento', id: 'h-plan-de-lanzamiento', line: 1 },
      { level: 2, text: 'Próximos pasos', id: 'h-proximos-pasos', line: 4 },
      { level: 3, text: 'Riesgos', id: 'h-riesgos', line: 5 },
      { level: 2, text: 'Cierre', id: 'h-cierre', line: 7 },
    ]);
  });

  it('ignora encabezados dentro de bloques de código (``` y ~~~)', () => {
    const md = ['# Real', '```bash', '# comentario de shell', '## tampoco', '```', '~~~', '# nada', '~~~', '## Otro real'].join('\n');
    expect(extractMarkdownHeadings(md).map((h) => h.text)).toEqual(['Real', 'Otro real']);
  });

  it('genera slugs únicos para títulos repetidos y fallback para símbolos', () => {
    const md = '## Notas\n## Notas\n## Notas\n## ¡¿?!';
    expect(extractMarkdownHeadings(md).map((h) => h.id)).toEqual(['h-notas', 'h-notas-2', 'h-notas-3', 'h-seccion']);
  });

  it('requiere espacio tras # y tolera vacío / null', () => {
    expect(extractMarkdownHeadings('#hashtag\n#\n')).toEqual([]);
    expect(extractMarkdownHeadings('')).toEqual([]);
    expect(extractMarkdownHeadings(null)).toEqual([]);
  });

  it('slugifyHeading quita acentos y normaliza', () => {
    expect(slugifyHeading('  Año Ñandú: versión 2.0!  ')).toBe('ano-nandu-version-2-0');
  });
});

describe('toggleMarkdownCheckbox', () => {
  const md = ['# Tareas', '- [ ] uno', '- [x] dos', '* [ ] tres', '  - [X] anidada', '1. [ ] numerada', '- sin checkbox', '+ [ ] más'].join('\n');

  it('alterna el N-ésimo checkbox y deja el resto intacto', () => {
    expect(toggleMarkdownCheckbox(md, 0)).toBe(md.replace('- [ ] uno', '- [x] uno'));
    expect(toggleMarkdownCheckbox(md, 1)).toBe(md.replace('- [x] dos', '- [ ] dos'));
    expect(toggleMarkdownCheckbox(md, 2)).toBe(md.replace('* [ ] tres', '* [x] tres'));
    expect(toggleMarkdownCheckbox(md, 3)).toBe(md.replace('  - [X] anidada', '  - [ ] anidada'));
    expect(toggleMarkdownCheckbox(md, 4)).toBe(md.replace('1. [ ] numerada', '1. [x] numerada'));
    expect(toggleMarkdownCheckbox(md, 5)).toBe(md.replace('+ [ ] más', '+ [x] más'));
  });

  it('es reversible (toggle dos veces = original)', () => {
    const once = toggleMarkdownCheckbox(md, 2)!;
    expect(toggleMarkdownCheckbox(once, 2)).toBe(md);
  });

  it('no toca checkboxes dentro de bloques de código', () => {
    const src = ['- [ ] antes', '```md', '- [ ] dentro del código', '- [x] también', '```', '- [ ] después'].join('\n');
    expect(markdownCheckboxLines(src)).toEqual([1, 6]);
    const out = toggleMarkdownCheckbox(src, 1)!;
    expect(out).toBe(src.replace('- [ ] después', '- [x] después'));
    expect(out).toContain('- [ ] dentro del código');
    expect(out).toContain('- [x] también');
  });

  it('devuelve null con índices fuera de rango o inválidos', () => {
    expect(toggleMarkdownCheckbox(md, 6)).toBeNull();
    expect(toggleMarkdownCheckbox(md, -1)).toBeNull();
    expect(toggleMarkdownCheckbox(md, 1.5)).toBeNull();
    expect(toggleMarkdownCheckbox('sin tareas', 0)).toBeNull();
  });

  it('preserva finales de línea CRLF', () => {
    const crlf = '- [ ] a\r\n- [ ] b\r\n';
    expect(toggleMarkdownCheckbox(crlf, 1)).toBe('- [ ] a\r\n- [x] b\r\n');
  });

  it('no confunde enlaces tipo [ ] sin marcador de lista', () => {
    expect(markdownCheckboxLines('[ ] suelto\n-[ ] pegado\n- [ ]sin espacio')).toEqual([]);
  });
});

describe('safeHref', () => {
  it('acepta http, https y mailto', () => {
    expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeHref('http://example.com')).toBe('http://example.com/');
    expect(safeHref('mailto:yo@example.com')).toBe('mailto:yo@example.com');
    expect(safeHref('  https://example.com  ')).toBe('https://example.com/');
  });

  it('rechaza javascript:, data:, vbscript:, relativas y basura', () => {
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref(' JavaScript:alert(1)')).toBeNull();
    expect(safeHref('java\tscript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeHref('vbscript:msgbox')).toBeNull();
    expect(safeHref('/api/items')).toBeNull();
    expect(safeHref('#hoy')).toBeNull();
    expect(safeHref('')).toBeNull();
    expect(safeHref(null)).toBeNull();
    expect(safeHref(undefined)).toBeNull();
  });
});

describe('plainPreview', () => {
  it('quita encabezados, énfasis, links, imágenes y código inline', () => {
    const md = '## Plan de **lanzamiento**\n\nVer [la guía](https://example.com) y ![diagrama](x.png). Usar `pnpm build` con *calma* y ~~prisa~~.';
    expect(plainPreview(md)).toBe('Plan de lanzamiento Ver la guía y diagrama. Usar pnpm build con calma y prisa.');
  });

  it('omite bloques de código cercados, separadores de tabla y pipes', () => {
    const md = ['Intro', '```ts', 'const secreto = 1;', '```', '| Col A | Col B |', '|---|:---:|', '| uno | dos |', '---', 'Fin'].join('\n');
    const out = plainPreview(md);
    expect(out).toBe('Intro Col A Col B uno dos Fin');
    expect(out).not.toMatch(/[|`#]|secreto|---/);
  });

  it('quita marcadores de lista, checklist, citas y colapsa espacios', () => {
    const md = '- [ ] comprar pan\n- [x] llamar\n* item\n1. primero\n2) segundo\n> cita   con    espacios';
    expect(plainPreview(md)).toBe('comprar pan llamar item primero segundo cita con espacios');
  });

  it('no rompe snake_case y conserva énfasis con guiones bajos', () => {
    expect(plainPreview('usar mi_variable_larga y __negrita__ o _itálica_')).toBe('usar mi_variable_larga y negrita o itálica');
  });

  it('recorta limpio con … sin cortar palabras', () => {
    const out = plainPreview('palabra '.repeat(50), 40);
    expect(out.length).toBeLessThanOrEqual(40);
    expect(out.endsWith('palabra…')).toBe(true);
    expect(plainPreview('corto', 40)).toBe('corto');
  });

  it('tolera vacío / null / sólo sintaxis', () => {
    expect(plainPreview(null)).toBe('');
    expect(plainPreview(undefined)).toBe('');
    expect(plainPreview('')).toBe('');
    expect(plainPreview('```\ncodigo\n```\n|---|---|\n## ')).toBe('');
  });
});
