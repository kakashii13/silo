import type { CaptureOverrides, Kind, Scope } from '../domain.js';

const SCOPE_PREFIXES: Record<string, Scope> = { w: 'work', p: 'personal' };
const KIND_PREFIXES: Record<string, Kind> = { t: 'task', r: 'reminder', i: 'idea', n: 'note', d: 'doc' };

const PREFIX_RE = /^\s*([wptrind])\s*:\s*/i;
const PRIVATE_RE = /(^|\s)#privad[oa](?=\s|$|[.,;:!?])/giu;

export interface ParsedShortcuts {
  overrides: CaptureOverrides;
  /** Texto sin los prefijos ni el hashtag #privado. */
  text: string;
}

/**
 * Interpreta atajos opcionales al comienzo del texto:
 *   w: / p:           → ámbito (trabajo / personal)
 *   t: r: i: n: d:    → tipo (tarea, recordatorio, idea, nota, doc)
 *   #privado          → en cualquier parte: no se envía a LLM externo
 * Se pueden combinar ("w: t: llamar a Juan"). Nunca son obligatorios.
 */
export function parseShortcuts(input: string | null | undefined): ParsedShortcuts {
  let text = input ?? '';
  const overrides: CaptureOverrides = {};

  if (PRIVATE_RE.test(text)) {
    overrides.isPrivate = true;
    text = text.replace(PRIVATE_RE, ' ');
  }
  PRIVATE_RE.lastIndex = 0;

  // Hasta 3 prefijos encadenados (ámbito + tipo, en cualquier orden)
  for (let i = 0; i < 3; i++) {
    const m = PREFIX_RE.exec(text);
    if (!m) break;
    const key = m[1]!.toLowerCase();
    const scope = SCOPE_PREFIXES[key];
    const kind = KIND_PREFIXES[key];
    if (scope && !overrides.scope) overrides.scope = scope;
    else if (kind && !overrides.kind) overrides.kind = kind;
    else break; // prefijo repetido: lo tratamos como texto normal
    text = text.slice(m[0].length);
  }

  return { overrides, text: text.replace(/[ \t]{2,}/g, ' ').trim() };
}

/** Combina overrides de varios mensajes de una ráfaga: gana el primero definido. */
export function mergeOverrides(list: CaptureOverrides[]): CaptureOverrides {
  const out: CaptureOverrides = {};
  for (const o of list) {
    if (o.scope && !out.scope) out.scope = o.scope;
    if (o.kind && !out.kind) out.kind = o.kind;
    if (o.isPrivate) out.isPrivate = true;
  }
  return out;
}

/** ¿El texto es una pregunta directa al segundo cerebro? (empieza con ¿ o ?) */
export function isDirectQuestion(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = text.trimStart();
  return t.startsWith('¿') || t.startsWith('?');
}

export function stripQuestionMark(text: string): string {
  return text.trim().replace(/^\?+\s*/, '').trim();
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;

export function extractUrls(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = text.match(URL_RE) ?? [];
  const cleaned = found.map((u) => u.replace(/[).,;:!?\]]+$/, ''));
  return [...new Set(cleaned)];
}
