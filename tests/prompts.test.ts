import { describe, expect, it } from 'vitest';
import { buildAnswerPrompt, buildClassificationSystemPrompt, buildClassificationUserPrompt, buildEditPrompt } from '../src/ai/prompts.js';
import type { Correction, Project } from '../src/domain.js';
import { classifiedToDraft, resolveProject } from '../src/pipeline/process-capture.js';
import { makeItem } from './helpers/fakes.js';

const TZ = 'America/Argentina/Buenos_Aires';
const now = new Date('2026-12-15T13:30:00Z'); // martes 10:30 en Buenos Aires

const projects: Project[] = [
  { id: 'p1', scope: 'work', name: 'Migración ERP', slug: 'migracion-erp', description: null, aliases: ['erp', 'sap'], is_active: true, created_at: now },
  { id: 'p2', scope: 'personal', name: 'Casa', slug: 'casa', description: null, aliases: [], is_active: true, created_at: now },
];

const corrections: Array<Correction & { item_title: string | null }> = [
  { id: 'c1', item_id: 'i1', raw_snippet: 'pagar expensas', field: 'scope', old_value: 'work', new_value: 'personal', created_at: now, item_title: 'Pagar expensas' },
  { id: 'c2', item_id: 'i2', raw_snippet: null, field: 'kind', old_value: 'note', new_value: 'idea', created_at: now, item_title: 'App de recetas' },
];

describe('prompt de clasificación', () => {
  const system = buildClassificationSystemPrompt({ now, timezone: TZ, projects, overrides: {}, corrections });

  it('incluye fecha, día de la semana y zona horaria', () => {
    expect(system).toContain('martes 2026-12-15 10:30');
    expect(system).toContain(TZ);
    expect(system).toContain('UTC-03:00');
  });

  it('lista proyectos activos con alias', () => {
    expect(system).toContain('migracion-erp [work] "Migración ERP" · alias: erp, sap');
    expect(system).toContain('casa [personal] "Casa"');
  });

  it('incluye correcciones como ejemplos few-shot (con fallback al título)', () => {
    expect(system).toContain('"pagar expensas" → scope: work ⇒ personal');
    expect(system).toContain('"App de recetas" → kind: note ⇒ idea');
  });

  it('pide descomposición atómica', () => {
    expect(system).toMatch(/Descomposición atómica/);
  });

  it('agrega overrides de atajos cuando existen', () => {
    const s = buildClassificationSystemPrompt({ now, timezone: TZ, projects: [], overrides: { scope: 'work', kind: 'task' }, corrections: [] });
    expect(s).toContain('scope = work, kind = task');
    expect(s).toContain('project_slug siempre null');
    expect(s).not.toContain('Correcciones recientes');
  });

  it('prompt de usuario describe adjuntos y contenido extraído', () => {
    const u = buildClassificationUserPrompt({
      text: 'mirá esto',
      forwardedFrom: ['Ana (@ana)'],
      attachments: [
        { index: 0, kind: 'link', mimeType: null, filename: null, sourceUrl: 'https://x.com', extractedText: 'Artículo sobre IA', sentAsFile: false },
        { index: 1, kind: 'audio', mimeType: 'audio/ogg', filename: 'voz.ogg', sourceUrl: null, extractedText: null, sentAsFile: true },
      ],
    });
    expect(u).toContain('reenviado desde: Ana (@ana)');
    expect(u).toContain('[0] link https://x.com');
    expect(u).toContain('Artículo sobre IA');
    expect(u).toContain('[1] audio (audio/ogg) "voz.ogg" → archivo adjunto');
  });
});

describe('classifiedToDraft (umbral de confianza y fechas)', () => {
  const base = {
    scope: 'work' as const,
    kind: 'task' as const,
    title: 'Enviar presupuesto',
    summary: 's',
    body_md: 'b',
    project_slug: 'erp',
    tags: ['#Ventas', 'ventas', ' urgente '],
    people: ['Juan'],
    priority: 'high' as const,
    due_at: '2026-12-19T10:00',
    remind_at: null,
    missing_date_hint: false,
    confidence: 0.9,
  };
  const cfg = { timezone: TZ, confidenceThreshold: 0.75 };

  it('confianza alta y fecha clara → open, resolviendo proyecto por alias y fechas locales', () => {
    const d = classifiedToDraft(base, {}, projects, cfg);
    expect(d.status).toBe('open');
    expect(d.project_id).toBe('p1');
    expect(d.due_at?.toISOString()).toBe('2026-12-19T13:00:00.000Z');
    expect(d.tags).toEqual(['ventas', 'urgente']);
  });

  it('confianza baja → needs_review', () => {
    expect(classifiedToDraft({ ...base, confidence: 0.6 }, {}, projects, cfg).status).toBe('needs_review');
  });

  it('missing_date_hint → needs_review aunque la confianza sea alta', () => {
    expect(classifiedToDraft({ ...base, missing_date_hint: true }, {}, projects, cfg).status).toBe('needs_review');
  });

  it('los overrides de atajos ganan y con ámbito+tipo explícitos la confianza es 1', () => {
    const d = classifiedToDraft({ ...base, confidence: 0.3 }, { scope: 'personal', kind: 'reminder' }, projects, cfg);
    expect(d.scope).toBe('personal');
    expect(d.kind).toBe('reminder');
    expect(d.confidence).toBe(1);
    expect(d.status).toBe('open');
    expect(d.remind_at?.toISOString()).toBe('2026-12-19T13:00:00.000Z'); // recordatorio hereda due_at
  });

  it('resolveProject por slug, nombre o alias (case-insensitive)', () => {
    expect(resolveProject('MIGRACION-ERP', projects)?.id).toBe('p1');
    expect(resolveProject('casa', projects)?.id).toBe('p2');
    expect(resolveProject('SAP', projects)?.id).toBe('p1');
    expect(resolveProject('otro', projects)).toBeNull();
  });
});

describe('prompts de edición y RAG', () => {
  it('edición incluye ítem actual con fechas locales e instrucción', () => {
    const item = makeItem({ due_at: new Date('2026-12-16T12:00:00Z') });
    const { system, user } = buildEditPrompt({ now, timezone: TZ, item, projects, instruction: 'pasalo al viernes 10hs' });
    expect(system).toContain('martes');
    expect(user).toContain('"due_at": "2026-12-16T09:00"');
    expect(user).toContain('pasalo al viernes 10hs');
  });

  it('RAG numera las fuentes para citar', () => {
    const { user, system } = buildAnswerPrompt('¿qué tengo con Juan?', [{ n: 1, item: makeItem({ title: 'Llamar a Juan' }) }], now, TZ);
    expect(user).toContain('[1] Llamar a Juan');
    expect(system).toContain('[n]');
  });
});
