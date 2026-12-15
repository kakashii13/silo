import { describe, expect, it } from 'vitest';
import { buildItemChunks, chunkText, MIN_ATTACHMENT_FOR_CHUNKING, MIN_BODY_FOR_CHUNKING } from '../src/search/chunker.js';

const para = (n: number, word = 'palabra') => Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ') + '.';

describe('chunkText', () => {
  it('texto vacío o sólo espacios → []', () => {
    expect(chunkText('')).toEqual([]);
    expect(chunkText(' \r\n\r\n\n\n  ')).toEqual([]);
  });

  it('texto corto queda en un solo chunk normalizado', () => {
    expect(chunkText('Hola\r\nmundo\n\n\n\nSegundo párrafo')).toEqual(['Hola\nmundo\n\nSegundo párrafo']);
  });

  it('empaqueta párrafos sin pasarse de maxChars (más overlap)', () => {
    const text = Array.from({ length: 12 }, (_, i) => para(20, `p${i}w`)).join('\n\n');
    const chunks = chunkText(text, { maxChars: 400, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(Math.round(400 * 1.15));
    // ningún párrafo se parte: cada uno aparece entero en algún chunk
    for (let i = 0; i < 12; i++) expect(chunks.some((c) => c.includes(para(20, `p${i}w`)))).toBe(true);
  });

  it('mantiene el encabezado Markdown junto al párrafo siguiente', () => {
    const filler = para(60, 'relleno');
    const text = `${filler}\n\n## Sección clave\n\n${para(30, 'detalle')}`;
    const chunks = chunkText(text, { maxChars: 500, overlapChars: 0 });
    const withHeading = chunks.find((c) => c.includes('## Sección clave'));
    expect(withHeading).toBeDefined();
    expect(withHeading).toContain('detalle0');
    expect(withHeading!.trim().endsWith('## Sección clave')).toBe(false);
  });

  it('aplica overlap alineado a palabra al inicio del chunk siguiente', () => {
    const text = Array.from({ length: 6 }, (_, i) => para(30, `b${i}x`)).join('\n\n');
    const chunks = chunkText(text, { maxChars: 300, overlapChars: 80 });
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i++) {
      const firstLine = chunks[i]!.split('\n')[0]!;
      const firstWord = firstLine.split(' ')[0]!;
      // el overlap arranca con una palabra completa que existe en el chunk anterior
      expect(chunks[i - 1]!.split(/\s+/)).toContain(firstWord);
      expect(firstLine.length).toBeLessThanOrEqual(80);
    }
  });

  it('parte un párrafo gigante por oraciones', () => {
    const sentences = Array.from({ length: 40 }, (_, i) => `Esta es la oración número ${i} del documento largo.`);
    const chunks = chunkText(sentences.join(' '), { maxChars: 300, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(300);
      expect(c.endsWith('.')).toBe(true); // corta en límite de oración
    }
  });

  it('sin puntuación, parte por palabras sin cortarlas', () => {
    const words = Array.from({ length: 400 }, (_, i) => `token${i}`);
    const chunks = chunkText(words.join(' '), { maxChars: 250, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThan(5);
    const rejoined = chunks.join(' ').split(' ');
    expect(rejoined).toEqual(words);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(250);
  });

  it('fusiona una cola chica con el chunk anterior', () => {
    const text = `${para(40, 'a')}\n\n${para(40, 'b')}\n\nFin corto.`;
    const chunks = chunkText(text, { maxChars: 400, overlapChars: 0 });
    expect(chunks.at(-1)!.endsWith('Fin corto.')).toBe(true);
    expect(chunks.at(-1)!.length).toBeGreaterThan(120);
  });

  it('respeta maxChunks', () => {
    const text = Array.from({ length: 100 }, (_, i) => para(40, `m${i}x`)).join('\n\n');
    expect(chunkText(text, { maxChars: 300, maxChunks: 5 })).toHaveLength(5);
    expect(chunkText(text).length).toBeLessThanOrEqual(40);
  });
});

describe('buildItemChunks', () => {
  const longText = (seed: string) => Array.from({ length: 30 }, (_, i) => para(25, `${seed}${i}x`)).join('\n\n');

  it('no chunquea notas cortas ni adjuntos con poco texto', () => {
    const out = buildItemChunks(
      { title: 'T', summary: null, body_md: 'x'.repeat(MIN_BODY_FOR_CHUNKING) },
      [{ id: 'a1', kind: 'pdf', original_filename: 'f.pdf', source_url: null, extracted_text: 'y'.repeat(MIN_ATTACHMENT_FOR_CHUNKING - 1) }],
    );
    expect(out).toEqual([]);
  });

  it('etiqueta chunks de nota y de adjuntos (archivo, url, kind)', () => {
    const out = buildItemChunks({ title: 'T', summary: null, body_md: longText('n') }, [
      { id: 'a1', kind: 'pdf', original_filename: 'informe.pdf', source_url: null, extracted_text: longText('p') },
      { id: 'a2', kind: 'link', original_filename: null, source_url: 'https://ej.com/art', extracted_text: longText('l') },
      { id: 'a3', kind: 'audio', original_filename: null, source_url: null, extracted_text: 'z '.repeat(150) },
    ], { maxChunks: 100 });
    const labels = new Set(out.map((c) => c.source_label));
    expect(labels).toEqual(new Set(['nota', 'informe.pdf', 'https://ej.com/art', 'audio']));
    expect(out.find((c) => c.source_label === 'nota')!.attachment_id).toBeNull();
    expect(out.find((c) => c.source_label === 'informe.pdf')!.attachment_id).toBe('a1');
  });

  it('aplica el tope global de chunks sumando nota + adjuntos', () => {
    const out = buildItemChunks({ title: 'T', summary: null, body_md: longText('n') }, [
      { id: 'a1', kind: 'pdf', original_filename: 'x.pdf', source_url: null, extracted_text: longText('p') },
    ], { maxChars: 300, maxChunks: 10 });
    expect(out).toHaveLength(10);
    const def = buildItemChunks({ title: 'T', summary: null, body_md: longText('n').repeat(10) }, [
      { id: 'a1', kind: 'pdf', original_filename: 'x.pdf', source_url: null, extracted_text: longText('p').repeat(10) },
    ]);
    expect(def).toHaveLength(40);
  });
});
