import type { CaptureOverrides, Correction, Item, Project } from '../domain.js';
import { nowIn, weekdayEs } from '../time.js';

export interface PromptAttachment {
  index: number;
  kind: string;
  mimeType: string | null;
  filename: string | null;
  sourceUrl: string | null;
  /** Texto ya extraído localmente (links, PDFs) */
  extractedText: string | null;
  /** true si el archivo se envía como parte multimodal al modelo */
  sentAsFile: boolean;
}

export interface ClassificationPromptInput {
  now: Date;
  timezone: string;
  projects: Project[];
  overrides: CaptureOverrides;
  corrections: Array<Correction & { item_title?: string | null }>;
  text: string;
  forwardedFrom?: string[];
  attachments: PromptAttachment[];
}

const KIND_ES: Record<string, string> = {
  task: 'tarea',
  reminder: 'recordatorio',
  idea: 'idea',
  note: 'nota',
  doc: 'documento',
};

export function describeNow(now: Date, timezone: string): string {
  const dt = nowIn(timezone, now);
  return `${weekdayEs(dt)} ${dt.toFormat('yyyy-LL-dd HH:mm')} (zona ${timezone}, UTC${dt.toFormat('ZZ')})`;
}

export function buildClassificationSystemPrompt(input: Pick<ClassificationPromptInput, 'now' | 'timezone' | 'projects' | 'overrides' | 'corrections'>): string {
  const lines: string[] = [];
  lines.push(
    'Sos el clasificador de "Silo", el segundo cerebro personal de un usuario hispanohablante de Argentina.',
    'Recibís capturas rápidas (texto, notas de voz, fotos, PDFs, links, reenvíos) y las convertís en ítems estructurados.',
    '',
    `Fecha y hora actual: ${describeNow(input.now, input.timezone)}.`,
    'Resolvé fechas relativas ("mañana", "el viernes", "en 2 horas", "fin de mes") contra esa fecha, en hora LOCAL, formato YYYY-MM-DDTHH:mm.',
    'Si mencionan día pero no hora: tareas de trabajo 09:00, personales 10:00; "a la tarde" 15:00, "a la noche" 20:00.',
    '',
    'Reglas:',
    '- Descomposición atómica: si la captura contiene varias cosas independientes, devolvé un ítem por cada una.',
    '- kind: task = algo para hacer; reminder = aviso en un momento puntual; idea = ocurrencia o propuesta; note = información para guardar; doc = documento/artículo/link de referencia.',
    '- scope: work si es del trabajo (clientes, reuniones, proyectos laborales, colegas); personal en otro caso.',
    '- remind_at: para recordatorios siempre; para tareas con fecha, igual a due_at salvo que pidan avisar antes.',
    '- missing_date_hint = true si es tarea/recordatorio que claramente necesita un momento pero es ambiguo ("la semana que viene", "pronto", "después").',
    '- confidence: qué tan seguro estás del scope y kind (0..1). Bajá la confianza si dudás.',
    '- Títulos breves, en español, en infinitivo para tareas ("Llamar a Juan por el presupuesto").',
    '- Para notas de voz e imágenes, transcribí/describí cada adjunto en attachment_extractions.',
    '- No inventes datos que no estén en la captura.',
  );

  if (input.projects.length > 0) {
    lines.push('', 'Proyectos activos (usá project_slug sólo si la captura claramente corresponde):');
    for (const p of input.projects) {
      const aliases = p.aliases.length ? ` · alias: ${p.aliases.join(', ')}` : '';
      lines.push(`- ${p.slug} [${p.scope}] "${p.name}"${aliases}`);
    }
  } else {
    lines.push('', 'No hay proyectos cargados: project_slug siempre null.');
  }

  const forced: string[] = [];
  if (input.overrides.scope) forced.push(`scope = ${input.overrides.scope}`);
  if (input.overrides.kind) forced.push(`kind = ${input.overrides.kind}`);
  if (forced.length) {
    lines.push('', `El usuario indicó explícitamente con atajos: ${forced.join(', ')}. Respetalo en TODOS los ítems y usá confidence 1 para esos campos.`);
  }

  if (input.corrections.length > 0) {
    lines.push('', 'Correcciones recientes del usuario (aprendé de sus preferencias):');
    for (const c of input.corrections) {
      const snippet = (c.raw_snippet ?? c.item_title ?? '').replace(/\s+/g, ' ').slice(0, 120);
      lines.push(`- "${snippet}" → ${c.field}: ${c.old_value ?? '∅'} ⇒ ${c.new_value ?? '∅'}`);
    }
  }
  return lines.join('\n');
}

export function buildClassificationUserPrompt(input: Pick<ClassificationPromptInput, 'text' | 'attachments' | 'forwardedFrom'>): string {
  const parts: string[] = [];
  if (input.forwardedFrom?.length) parts.push(`(Mensaje reenviado desde: ${input.forwardedFrom.join(', ')})`);
  parts.push('Captura:', input.text.trim() ? input.text.trim() : '(sin texto, ver adjuntos)');
  if (input.attachments.length) {
    parts.push('', 'Adjuntos:');
    for (const a of input.attachments) {
      const head = `[${a.index}] ${a.kind}${a.mimeType ? ` (${a.mimeType})` : ''}${a.filename ? ` "${a.filename}"` : ''}${a.sourceUrl ? ` ${a.sourceUrl}` : ''}`;
      parts.push(head + (a.sentAsFile ? ' → archivo adjunto a este mensaje' : ''));
      if (a.extractedText) parts.push(`Contenido extraído:\n${truncate(a.extractedText, 6000)}`);
      else if (!a.sentAsFile) parts.push('(contenido no disponible)');
    }
  }
  return parts.join('\n');
}

export interface EditPromptInput {
  now: Date;
  timezone: string;
  item: Item;
  projects: Project[];
  instruction: string;
}

export function buildEditPrompt(input: EditPromptInput): { system: string; user: string } {
  const { item } = input;
  const system = [
    'Sos el editor de ítems de "Silo". El usuario respondió a un recibo con una instrucción de cambio.',
    `Fecha y hora actual: ${describeNow(input.now, input.timezone)}.`,
    'Devolvé SÓLO los campos que cambian; el resto en null. Fechas en hora local YYYY-MM-DDTHH:mm, o "none" para quitarlas.',
    'scope: work (trabajo) | personal. kind: task | reminder | idea | note | doc. status: open | done | archived.',
    'Si la instrucción cambia la fecha de una tarea o recordatorio, actualizá due_at y remind_at.',
    input.projects.length ? `Proyectos: ${input.projects.map((p) => `${p.slug} (${p.name}${p.aliases.length ? `; ${p.aliases.join(', ')}` : ''})`).join(' · ')}` : 'No hay proyectos.',
  ].join('\n');
  const user = [
    'Ítem actual:',
    JSON.stringify(
      {
        title: item.title,
        scope: item.scope,
        kind: item.kind,
        status: item.status,
        priority: item.priority,
        tags: item.tags,
        due_at: item.due_at ? nowIn(input.timezone, item.due_at).toFormat("yyyy-LL-dd'T'HH:mm") : null,
        remind_at: item.remind_at ? nowIn(input.timezone, item.remind_at).toFormat("yyyy-LL-dd'T'HH:mm") : null,
      },
      null,
      2,
    ),
    '',
    `Instrucción del usuario: "${input.instruction}"`,
  ].join('\n');
  return { system, user };
}

export interface AnswerContext {
  n: number;
  item: Item;
  /** Pasajes exactos (chunks) de PDFs/links/notas largas que matchearon la pregunta. */
  excerpts?: string[];
}

/** Tope de caracteres de fragmentos por fuente en el prompt de respuesta. */
const MAX_EXCERPT_CHARS_PER_SOURCE = 2800;

export function buildAnswerPrompt(question: string, contexts: AnswerContext[], now: Date, timezone: string): { system: string; user: string } {
  const system = [
    'Sos el asistente de "Silo", el segundo cerebro del usuario. Respondé en español rioplatense, breve y concreto.',
    'Usá SOLO la información de las notas provistas. Si no alcanza, decilo.',
    'Citá las fuentes con [n] al final de cada afirmación.',
    `Fecha actual: ${describeNow(now, timezone)}.`,
  ].join('\n');
  const ctx = contexts
    .map(({ n, item, excerpts }) => {
      const date = item.due_at ? ` · fecha ${nowIn(timezone, item.due_at).toFormat('yyyy-LL-dd HH:mm')}` : '';
      const head = `[${n}] ${item.title} (${KIND_ES[item.kind] ?? item.kind}, ${item.scope === 'work' ? 'trabajo' : 'personal'}, ${item.status}${date})\n${truncate(item.summary ?? '', 400)}`;
      const passages = (excerpts ?? []).map((e) => e.trim()).filter(Boolean);
      if (passages.length > 0) {
        return `${head}\nFragmentos relevantes:\n${truncate(passages.join('\n---\n'), MAX_EXCERPT_CHARS_PER_SOURCE)}`;
      }
      return `${head}\n${truncate(item.body_md ?? '', 1200)}`;
    })
    .join('\n\n');
  return { system, user: `Notas:\n${ctx || '(no hay notas relevantes)'}\n\nPregunta: ${question}` };
}

export function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
