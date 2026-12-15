import { z } from 'zod';
import { KINDS, PRIORITIES, SCOPES } from '../domain.js';

export const classifiedItemSchema = z.object({
  scope: z.enum(SCOPES).describe('work = trabajo, personal = vida personal'),
  kind: z.enum(KINDS).describe('task, reminder, idea, note o doc'),
  title: z.string().describe('Título corto y accionable (máx. ~80 caracteres), en español'),
  summary: z.string().describe('Resumen de 1-2 oraciones'),
  body_md: z.string().describe('Contenido completo relevante en Markdown (puede repetir el texto original)'),
  project_slug: z.string().nullable().describe('slug de un proyecto existente o null'),
  tags: z.array(z.string()).describe('0-5 etiquetas en minúscula sin #'),
  people: z.array(z.string()).describe('Personas mencionadas'),
  priority: z.enum(PRIORITIES),
  due_at: z.string().nullable().describe('Vencimiento en hora local, formato YYYY-MM-DDTHH:mm, o null'),
  remind_at: z.string().nullable().describe('Cuándo avisar, hora local YYYY-MM-DDTHH:mm, o null'),
  missing_date_hint: z
    .boolean()
    .describe('true si parece necesitar fecha/hora pero es ambigua o falta (ej. "llamar a Juan la semana que viene")'),
  confidence: z.number().describe('Confianza 0..1 en scope + kind'),
});

export const attachmentExtractionSchema = z.object({
  attachment_index: z.number().int().describe('Índice del adjunto (según la lista del prompt)'),
  text: z.string().describe('Transcripción literal (audio) o descripción + texto visible (imagen/PDF)'),
});

export const classificationSchema = z.object({
  items: z.array(classifiedItemSchema).min(1).describe('1..N ítems atómicos independientes'),
  attachment_extractions: z.array(attachmentExtractionSchema).describe('Una entrada por adjunto multimodal recibido'),
});

export type ClassifiedItem = z.infer<typeof classifiedItemSchema>;
export type Classification = z.infer<typeof classificationSchema>;

export const editPatchSchema = z.object({
  scope: z.enum(SCOPES).nullable(),
  kind: z.enum(KINDS).nullable(),
  title: z.string().nullable(),
  priority: z.enum(PRIORITIES).nullable(),
  project_slug: z.string().nullable(),
  tags: z.array(z.string()).nullable(),
  due_at: z.string().nullable().describe('YYYY-MM-DDTHH:mm local, "none" para quitar la fecha, o null si no cambia'),
  remind_at: z.string().nullable().describe('YYYY-MM-DDTHH:mm local, "none" para quitar, o null si no cambia'),
  status: z.enum(['open', 'done', 'archived']).nullable(),
  note: z.string().nullable().describe('Texto a agregar al cuerpo, o null'),
});

export type EditPatch = z.infer<typeof editPatchSchema>;
