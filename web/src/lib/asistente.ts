// Lógica pura de Asistente: clasificación de entrada única, ambigüedad, privacidad, ámbito y armado de tablero.
import { areasFor, byUpdated, encargoHref, encargosPath, refreshDelay, STATUS_META, type EncargoArea, type EncargoSummary } from './encargos';
import type { AskReference, AskResult, AskSource, Item, Overview, Scope, ScopeFilter } from './types';

export type AsistenteActionKind = 'ask' | 'save_note' | 'save_task' | 'open_encargo';

export type InputIntent =
  | {
      kind: AsistenteActionKind;
      text: string;
      explicit: boolean;
      privateFlag: boolean;
      scopeHint?: Scope;
    }
  | {
      kind: 'ambiguous';
      text: string;
      reason: 'unclear_intent' | 'unsupported_action';
      suggested: AsistenteActionKind[];
      privateFlag: boolean;
      scopeHint?: Scope;
      capabilityNote?: string;
    };

export type ConversationTurn = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  scope: ScopeFilter;
  sources?: AskSource[];
  references?: AskReference[];
  warnings?: string[];
  insights?: AskResult['insights'];
  feedbackId?: string;
  privateMode?: boolean;
};

export type DecisionItem =
  | {
      kind: 'encargo';
      id: string;
      area: EncargoArea;
      title: string;
      subtitle: string;
      statusLabel: string;
      tone: 'warn' | 'danger';
      href: string;
      updatedAt: string;
    }
  | {
      kind: 'review';
      id: string;
      area: Scope;
      title: string;
      subtitle: string;
      statusLabel: string;
      tone: 'warn';
      href: string;
      updatedAt: string;
    };

export type AsistenteData = {
  overview: Overview;
  reviewItems: Item[];
  encargos: EncargoSummary[];
  encargosUnavailable: boolean;
};

export const INPUT_MAX = 1000;
export const PREVIOUS_MAX = 1000;

const PRIVATE_RE = /(?:^|\s)#privado(?=\s|$)/i;
const WORK_PREFIX_RE = /^(?:w|trabajo)\s*:\s*/i;
const PERSONAL_PREFIX_RE = /^(?:p|personal)\s*:\s*/i;

const NOTE_PREFIX_RE = /^(?:nota|anotar|anot[aá]|guardar\s+nota|n)\s*:\s*/i;
const TASK_PREFIX_RE = /^(?:tarea|recordar|recordatorio|t|r)\s*:\s*/i;
const ENCARGO_PREFIX_RE = /^(?:encargo|comparar(?:\s+precios)?|compar[aá](?:\s+precios)?)\s*:\s*/i;
const ASK_PREFIX_RE = /^(?:preguntar|pregunta)\s*:\s*/i;

const UNSUPPORTED_ACTION_RE =
  /^(?:compr(?:a|á|ame)|reserv(?:a|á|ame)|pag(?:a|á|ame)|transfer(?:i|í)|contrat(?:a|á|ame)|mand(?:a|á|ame)\s+(?:un\s+)?(?:mail|correo|whatsapp|mensaje)|envi(?:a|á|ame)\s+(?:un\s+)?(?:mail|correo|whatsapp|mensaje))\b/i;

const QUESTION_START_RE =
  /^(?:qu[eé]|cu[aá]l(?:es)?|cu[aá]ndo|d[oó]nde|c[oó]mo|qui[eé]n(?:es)?|por\s+qu[eé]|cu[aá]nt[oa]s?|hay|tengo|resum[ií]|resumen|busc[aá]\s+en|decime|contame|explicame|mostrame|qu[eé]\s+pas[oó])\b/i;

const COMPARE_INTENT_RE = /\b(?:comparar\s+precios|compar[aá]\s+precios|buscar\s+precios|busc[aá]\s+precios|mejor\s+precio|cotizar|cotiz[aá])\b/i;

export function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Buenos días';
  if (hour >= 12 && hour < 20) return 'Buenas tardes';
  return 'Buenas noches';
}

export function stripPrivateTag(text: string): string {
  return text.replace(PRIVATE_RE, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Clasifica la entrada única según capacidades reales de Silo:
 * preguntar (RAG), guardar nota/tarea, abrir encargo (solo comparación de precios)
 * o pedir desambiguación explícita cuando no es unívoco o pide acciones no soportadas.
 */
export function classifyInput(raw: string, hasThread = false): InputIntent | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const privateFlag = PRIVATE_RE.test(trimmed);
  let rest = trimmed;
  let scopeHint: Scope | undefined;

  if (WORK_PREFIX_RE.test(rest)) {
    scopeHint = 'work';
    rest = rest.replace(WORK_PREFIX_RE, '').trim();
  } else if (PERSONAL_PREFIX_RE.test(rest)) {
    scopeHint = 'personal';
    rest = rest.replace(PERSONAL_PREFIX_RE, '').trim();
  }

  const scopeExtra = scopeHint ? { scopeHint } : {};

  if (NOTE_PREFIX_RE.test(rest)) {
    const text = rest.replace(NOTE_PREFIX_RE, '').trim();
    if (!text) return null;
    return { kind: 'save_note', text, explicit: true, privateFlag, ...scopeExtra };
  }

  if (TASK_PREFIX_RE.test(rest)) {
    const text = rest.replace(TASK_PREFIX_RE, '').trim();
    if (!text) return null;
    return { kind: 'save_task', text, explicit: true, privateFlag, ...scopeExtra };
  }

  if (ENCARGO_PREFIX_RE.test(rest)) {
    const text = rest.replace(ENCARGO_PREFIX_RE, '').trim();
    if (!text) return null;
    return { kind: 'open_encargo', text, explicit: true, privateFlag, ...scopeExtra };
  }

  if (ASK_PREFIX_RE.test(rest)) {
    const text = stripPrivateTag(rest.replace(ASK_PREFIX_RE, '').trim());
    if (!text) return null;
    return { kind: 'ask', text, explicit: true, privateFlag, ...scopeExtra };
  }

  if (UNSUPPORTED_ACTION_RE.test(rest)) {
    return {
      kind: 'ambiguous',
      text: rest,
      reason: 'unsupported_action',
      suggested: privateFlag ? ['save_task', 'save_note'] : ['save_task', 'open_encargo', 'ask'],
      privateFlag,
      capabilityNote: 'Silo no compra, reserva ni envía mensajes por su cuenta. Podés guardarlo como tarea o abrir un encargo para comparar precios.',
      ...scopeExtra,
    };
  }

  // Con #privado sin prefijo explícito, priorizamos guardar antes que enviar a IA.
  if (privateFlag) {
    return {
      kind: 'ambiguous',
      text: rest,
      reason: 'unclear_intent',
      suggested: ['save_note', 'save_task', 'ask'],
      privateFlag: true,
      capabilityNote: 'Marcado como #privado: no se enviará a IA externa al guardar.',
      ...scopeExtra,
    };
  }

  if (COMPARE_INTENT_RE.test(rest)) {
    return { kind: 'open_encargo', text: rest, explicit: false, privateFlag: false, ...scopeExtra };
  }

  if (rest.startsWith('¿') || rest.endsWith('?') || QUESTION_START_RE.test(rest)) {
    return { kind: 'ask', text: rest, explicit: false, privateFlag: false, ...scopeExtra };
  }

  if (hasThread) {
    return { kind: 'ask', text: rest, explicit: false, privateFlag: false, ...scopeExtra };
  }

  return {
    kind: 'ambiguous',
    text: rest,
    reason: 'unclear_intent',
    suggested: ['ask', 'save_note', 'save_task', 'open_encargo'],
    privateFlag: false,
    ...scopeExtra,
  };
}

/** Resuelve el ámbito concreto para escrituras (ítems o encargos); devuelve null si es ambiguo ('all' sin hint). */
export function resolveWriteScope(globalScope: ScopeFilter, scopeHint?: Scope): Scope | null {
  if (scopeHint) return scopeHint;
  return globalScope === 'all' ? null : globalScope;
}

/** Arma el contexto `previous` (<= 1000 chars) para repreguntas en POST /api/ask. */
export function buildPreviousContext(turns: ConversationTurn[]): string {
  if (!turns.length) return '';
  const recent = turns.slice(-4);
  const lines = recent.map((t) => `${t.role === 'user' ? 'Usuario' : 'Silo'}: ${t.text.trim()}`);
  const joined = lines.join('\n');
  return joined.length <= PREVIOUS_MAX ? joined : joined.slice(joined.length - PREVIOUS_MAX);
}

/** Construye la lista unificada de decisiones pendientes (encargos en espera/fallidos + ítems para revisar). */
export function buildPendingDecisions(reviewItems: Item[], encargos: EncargoSummary[]): DecisionItem[] {
  const out: DecisionItem[] = [];

  for (const e of encargos) {
    if (e.status === 'waiting' || e.status === 'blocked' || e.status === 'failed') {
      const meta = STATUS_META[e.status];
      out.push({
        kind: 'encargo',
        id: e.id,
        area: e.area,
        title: e.title,
        subtitle: e.note ? `${meta.label} · ${e.note}` : meta.label,
        statusLabel: meta.label,
        tone: e.status === 'failed' ? 'danger' : 'warn',
        href: encargoHref(e),
        updatedAt: e.updatedAt,
      });
    }
  }

  for (const item of reviewItems) {
    out.push({
      kind: 'review',
      id: item.id,
      area: item.scope,
      title: item.title,
      subtitle: item.summary && item.summary.trim() !== item.title.trim() ? item.summary : 'Captura pendiente de confirmar',
      statusLabel: 'Para revisar',
      tone: 'warn',
      href: `#item/${encodeURIComponent(item.id)}`,
      updatedAt: item.updated_at,
    });
  }

  return out.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

/** Filtra los encargos que están actualmente en manos de Silo. */
export function buildOngoingEncargos(encargos: EncargoSummary[]): EncargoSummary[] {
  return byUpdated(encargos.filter((e) => STATUS_META[e.status].active));
}

/** Intervalo de refresco según el estado real de los encargos cargados. */
export function asistenteRefreshDelay(data: AsistenteData): number | null {
  return refreshDelay(data.encargos.map((e) => e.status));
}

/** Reexporta áreas y rutas para mantener un único origen de verdad. */
export { areasFor, encargoHref, encargosPath };
