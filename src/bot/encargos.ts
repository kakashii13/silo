// Encargos en Telegram: consulta de estado y creación de la comparación demo.
// Ante la duda no se crea nada: el mensaje sigue el camino habitual de captura.
import { createHash } from 'node:crypto';
import type { Context } from 'grammy';
import type { Message } from 'grammy/types';
import type { Config } from '../config.js';
import { normalizeText } from '../encargos/compare-parser.js';
import { OriginConflictError, type EncargoEngine } from '../encargos/engine.js';
import type {
  CompareConstraints,
  DiscardDraftResult,
  DraftResult,
  EncargoArea,
  EncargoOrigin,
  EncargoStatus,
  EncargoSummary,
  ResolveDraftResult,
} from '../encargos/types.js';
import { questionArea } from '../http/workspace.js';
import { parseShortcuts } from '../ingest/shortcuts.js';
import type { Logger } from '../logger.js';
import { parseScopeArg } from './commands.js';
import { draftKeyboard, escapeHtml, SCOPE_LABELS, toReplyMarkup, type DraftCallbackAction } from './format.js';

const HTML = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };
const LIST_LIMIT = 5;
const GOAL_LIMIT = 2_000;
const DEMO_NOTE = '<i>Demostración: las ofertas y los precios son ficticios.</i>';
const UNAVAILABLE = 'Encargos no está disponible para este perfil.';
const EXPIRED = '⌛ <b>El pedido venció</b>\nNo se creó ningún encargo. Si todavía te sirve, mandalo de nuevo.';
const DISCARDED = '✖️ <b>Pedido cancelado</b>\nNo se creó ningún encargo.';
const NOT_FOUND = '🤷 <b>Este pedido ya no está disponible</b>\nSi todavía te sirve, mandalo de nuevo.';

const STATUS_LABELS: Record<EncargoStatus, string> = {
  pending: '⏳ En cola',
  running: '⚙️ En curso',
  waiting: '❓ Necesita tu respuesta',
  verifying: '🔎 Verificando',
  done: '✅ Completado',
  blocked: '⛔ Bloqueado',
  failed: '❌ Falló',
  cancelled: '🚫 Cancelado',
};

// ---------------------------------------------------------------------------
// Identidad
// ---------------------------------------------------------------------------

const profile = (identity: string) => 'google:v1:' + createHash('sha256').update(identity).digest('hex');

/**
 * Perfil web vinculado al único usuario de Telegram, o null si no corresponde a uno que hoy pueda entrar a la web.
 * Calcula la misma clave que googleOwner. Un vínculo viejo o mal copiado no expone ni crea nada.
 */
export function telegramOwner(
  config: Pick<Config, 'WEB_AUTH_MODE' | 'CF_ACCESS_ALLOWED_EMAILS'>,
  linked: string | undefined = process.env.GOOGLE_TELEGRAM_OWNER,
): string | null {
  if (!linked) return null;
  const valid =
    config.WEB_AUTH_MODE === 'token' ? ['token'] : config.WEB_AUTH_MODE === 'cloudflare' ? config.CF_ACCESS_ALLOWED_EMAILS : [];
  return valid.some((identity) => profile(identity) === linked) ? linked : null;
}

// ---------------------------------------------------------------------------
// Interpretación
// ---------------------------------------------------------------------------

export type CompareRequest = { goal: string; constraints: CompareConstraints; area: EncargoArea | null };

const PRICES = '(?:los |sus )?(?:precios|ofertas)';
/** Solo órdenes. El infinitivo («comparar precios…») suele ser una tarea propia, no un pedido a Silo. */
const COMMANDS = [
  new RegExp(`^compara(?:me)? ${PRICES}(?: (?:de|para|entre))?(?: (?:una|un|las|la))? (?=macbooks?\\b)`),
  /^(?:busca|buscame|encontrame) (?:una |un |la )?(?=macbooks?\b)/,
  // Sin «precios» tampoco hay duda si nombra una MacBook a comprar. «La MacBook» puede ser una que ya tiene.
  /^compara(?:me)? (?:una |un )?(?=macbooks?\b)/,
];
const CURRENCY = '(?:usd|dolares|ars|pesos)';
const CAP = new RegExp(
  `(?<!\\S)(?:hasta|por menos de|menos de|(?:con (?:un )?)?(?:tope|maximo) de) (?:(${CURRENCY}) |\\$ ?)?(\\d[\\d.,]*)( mil| millon(?:es)?)?(?:(?: de)? (${CURRENCY}))?(?!\\S)`,
);
/** Lo que el comparador entiende. Cada patrón se consume una vez: si sobra algo, el pedido no es inequívoco. */
const KNOWN = [
  /(?<!\S)m[234](?: (?:pro|max))?(?!\S)/,
  /(?<!\S)(?:8|16|24|32|36|48|64) ?gb(?: de (?:ram|memoria)| ram)?(?!\S)/,
  /(?<!\S)(?:[12] ?tb|(?:256|512) ?gb)(?: de (?:disco|ssd|almacenamiento)| ssd)?(?!\S)/,
  /(?<!\S)(?:de )?1[3-6] pulgadas(?!\S)/,
];
const AREAS: [RegExp, EncargoArea][] = [
  [/(?<!\S)(?:(?:para )?uso personal|(?:para |en |de )?(?:lo |el ambito )?personal)(?!\S)/, 'personal'],
  [/(?<!\S)(?:(?:para |en |de |del )?(?:el |mi |lo del |el ambito )?trabajo|(?:para )?uso laboral|laboral)(?!\S)/, 'work'],
];

const toCurrency = (word: string | undefined) => (!word ? undefined : /^(?:usd|dolares)$/.test(word) ? ('USD' as const) : ('ARS' as const));

/** "1.500.000", "1500", "2,5" (con mil o millones). null si el formato es dudoso. */
function toAmount(digits: string, unit: string | undefined): number | null {
  let plain: string;
  if (/^\d{1,3}(?:\.\d{3})+$/.test(digits)) plain = digits.replace(/\./g, '');
  else if (/^\d+$/.test(digits)) plain = digits;
  else if (unit && /^\d+[.,]\d{1,2}$/.test(digits)) plain = digits.replace(',', '.');
  else return null;
  const n = Math.round(Number(plain) * (!unit ? 1 : unit.trim() === 'mil' ? 1_000 : 1_000_000));
  return n > 0 && n <= 1_000_000_000_000 ? n : null;
}

/**
 * Reconoce un pedido inequívoco de comparar precios de MacBook, o devuelve null para que siga como captura.
 * Exige una orden al comienzo y que no sobre ninguna palabra: «mañana», «recordame» u otra marca lo descartan.
 */
export function parseCompareMessage(raw: string): CompareRequest | null {
  const { overrides, text: goal } = parseShortcuts(raw);
  // #privado y los prefijos de tipo (t:, i:, n:…) piden guardar.
  if (overrides.isPrivate || overrides.kind || !goal || goal.length > GOAL_LIMIT || /[\n\0]/.test(goal)) return null;

  let rest = normalizeText(goal)
    .replace(/[.!]+$/, '')
    .replace(/[,;:](?=\s|$)/g, '')
    .replace(/^(?:(?:oye |hola |che )?silo )?(?:por favor )?/, '')
    .replace(/ por favor$/, '');
  const command = COMMANDS.find((re) => re.test(rest));
  if (!command) return null;
  rest = rest.replace(command, '');
  // «Buscame una MacBook» sola no alcanza: tiene que pedir la comparación de precios.
  if (command === COMMANDS[1]) {
    const compare = new RegExp(`(?<!\\S)y compara(?:me)? ${PRICES}(?!\\S)`);
    if (!compare.test(rest)) return null;
    rest = rest.replace(compare, ' ');
  }
  rest = rest.replace(/^macbook (?:air|pro)(?!\S)|^macbooks?(?!\S)/, ' ');

  const constraints: CompareConstraints = {};
  const cap = CAP.exec(rest);
  if (cap) {
    if (cap[1] && cap[4]) return null;
    const amount = toAmount(cap[2]!, cap[3]);
    if (amount === null) return null;
    constraints.maxPrice = amount;
    const currency = toCurrency(cap[1] ?? cap[4]);
    if (currency) constraints.currency = currency;
    rest = rest.replace(CAP, ' ');
  }
  if (!constraints.currency) {
    const priced = /(?<!\S)en (dolares|pesos|usd|ars)(?!\S)/.exec(rest);
    const currency = toCurrency(priced?.[1]);
    if (priced && currency) {
      constraints.currency = currency;
      rest = rest.replace(priced[0], ' ');
    }
  }
  for (const pattern of KNOWN) rest = rest.replace(pattern, ' ');
  let area: EncargoArea | null = null;
  for (const [pattern, value] of AREAS) {
    if (!pattern.test(rest)) continue;
    if (area) return null;
    area = value;
    rest = rest.replace(pattern, ' ');
  }
  if (rest.split(/\s+/).some((word) => word && word !== 'con' && word !== 'y')) return null;
  // Prefijo y texto se contradicen: preguntar, no elegir.
  if (overrides.scope) area = area && area !== overrides.scope ? null : overrides.scope;
  return { goal, constraints, area };
}

/** «¿Cómo van mis encargos personales?». Compara la frase entera para no tapar preguntas sobre notas. */
export function parseStatusQuestion(text: string): { area: EncargoArea | null } | null {
  const t = normalizeText(text).replace(/[¿?!.]/g, '').trim();
  const m =
    /^(?:como (?:va|van|viene|vienen|esta|estan)|en que (?:estado )?(?:esta|estan|anda|andan)|cual es el estado de|estado de|mostrame|que) (?:mis? |los |el |del )?encargos?( personal(?:es)?| laboral(?:es)?| (?:de |del )(?:mi )?trabajo)?(?: tengo)?$/.exec(t);
  return m ? { area: areaFrom(m[1] ?? '') } : null;
}

function areaFrom(text: string): EncargoArea | null {
  const area = parseScopeArg(text) ?? questionArea(text);
  return area === 'personal' || area === 'work' ? area : null;
}

// ---------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------

/** Enlace al detalle en la web, con el mismo origen público que usan las demás respuestas del bot. */
export function encargoUrl(e: { area: EncargoArea; id: string }, base: string | undefined = process.env.GOOGLE_REDIRECT_URI): string | null {
  if (!base?.startsWith('https://') || !URL.canParse(base)) return null;
  return `${new URL(base).origin}/#encargos/${e.area}/${encodeURIComponent(e.id)}`;
}

function detailLink(e: { area: EncargoArea; id: string }): string {
  const url = encargoUrl(e);
  return url ? `<a href="${escapeHtml(url)}">Ver detalle</a>` : 'El detalle está en Encargos, en la web.';
}

/** Mismo texto en la creación y en los toques repetidos. El aviso de demostración va antes de cualquier precio. */
const createdText = (e: EncargoSummary, title = 'Encargo creado') =>
  [`🧭 <b>${title}</b> · ${SCOPE_LABELS[e.area]}`, DEMO_NOTE, summaryLines(e)].join('\n\n');

function summaryLines(e: EncargoSummary): string {
  const progress = e.status === 'running' || e.status === 'verifying' ? ` · ${e.stepsDone}/${e.stepsTotal}` : '';
  // En los demás estados la nota repite la etiqueta.
  const note = e.note && ['running', 'done', 'blocked', 'failed'].includes(e.status) ? `\n${escapeHtml(e.note)}` : '';
  return `<b>${escapeHtml(e.title)}</b>\n${STATUS_LABELS[e.status]}${progress}${note}\n${detailLink(e)}`;
}

export interface EncargosBotDeps {
  config: Config;
  engine: EncargoEngine | undefined;
  logger: Logger;
}

export function encargosBot({ config, engine, logger }: EncargosBotDeps) {
  /** Mismo criterio que la whitelist del bot, repetido acá porque de esto depende qué perfil se lee. */
  const ownerOf = (ctx: Context): string | null =>
    ctx.from?.id === config.ALLOWED_TELEGRAM_USER_ID && ctx.chat?.type === 'private' ? telegramOwner(config) : null;
  const failed = (err: unknown, text: string) => logger.error({ cause: err instanceof Error ? err.name : 'Error' }, text);

  /** El error de Telegram incluye el texto enviado: se registra solo su tipo y no llega al registro general. */
  async function quietly(call: Promise<unknown>, text: string): Promise<void> {
    try {
      await call;
    } catch (err) {
      if (!/message is not modified/i.test(String(err))) failed(err, text);
    }
  }
  const send = (ctx: Context, text: string, keyboard?: ReturnType<typeof draftKeyboard>) => {
    const markup = toReplyMarkup(keyboard);
    return quietly(ctx.reply(text, { ...HTML, ...(markup ? { reply_markup: markup } : {}) }), 'No se pudo responder sobre un encargo en Telegram');
  };

  /** Guarda el pedido sin crear el encargo y pregunta el ámbito con botones. */
  async function askArea(ctx: Context, engine: EncargoEngine, owner: string, input: Parameters<EncargoEngine['draft']>[1]): Promise<void> {
    let res: DraftResult;
    try {
      res = await engine.draft(owner, input);
    } catch (err) {
      failed(err, 'No se pudo guardar un pedido de encargo desde Telegram');
      return send(ctx, '⚠️ No pude guardar el pedido y no se creó ningún encargo. Probá de nuevo en un rato.');
    }
    if (res.type === 'encargo') return send(ctx, createdText(res.item, 'Este pedido ya tiene un encargo'));
    if (res.type === 'closed') return send(ctx, res.reason === 'expired' ? EXPIRED : DISCARDED);
    const text = [
      '🧭 <b>¿Es personal o de trabajo?</b>',
      DEMO_NOTE,
      `«${escapeHtml(res.draft.goal)}»`,
      'Todavía no se creó nada. Elegí el ámbito para crear el encargo. El pedido vence en una hora.',
    ].join('\n\n');
    await send(ctx, text, draftKeyboard(res.draft.id));
  }

  /** Botones del pedido sin ámbito. Vuelve a comprobar la identidad: el botón por sí solo no autoriza nada. */
  async function callback(ctx: Context, action: DraftCallbackAction): Promise<void> {
    const answer = (text: string, alert = false) =>
      quietly(ctx.answerCallbackQuery({ text, ...(alert ? { show_alert: true } : {}) }), 'No se pudo contestar un botón de encargos');
    const owner = ownerOf(ctx);
    if (!engine || !owner) return answer(UNAVAILABLE, true);
    let res: ResolveDraftResult | Exclude<DiscardDraftResult, { ok: true }> | { ok: false; error: 'cancelled' };
    try {
      if (action.action === 'resolve') res = await engine.resolveDraft(owner, action.draftId, action.area);
      else {
        const discarded = await engine.discardDraft(owner, action.draftId);
        res = discarded.ok ? { ok: false, error: 'cancelled' } : discarded;
      }
    } catch (err) {
      failed(err, 'No se pudo resolver un pedido de encargo desde Telegram');
      // El mensaje queda igual, con sus botones. Repetir el toque no duplica.
      return answer('⚠️ No pude confirmar el cambio. Volvé a tocar el botón en un rato.', true);
    }

    let text: string;
    if (res.ok) {
      const where = SCOPE_LABELS[res.item.area];
      text = createdText(res.item);
      await answer(res.created ? `Encargo creado en ${where}` : `El encargo ya estaba creado en ${where}`);
    } else if (res.error === 'resolved') {
      text = `${createdText(res.item)}\n\nEl encargo ya estaba creado. Para cancelarlo, abrí su detalle.`;
      await answer(`El encargo ya se creó en ${SCOPE_LABELS[res.item.area]}. Se cancela desde su detalle.`, true);
    } else if (res.error === 'cancelled' || res.error === 'discarded') {
      text = DISCARDED;
      await answer(res.error === 'cancelled' ? 'Pedido cancelado' : 'Este pedido ya se había cancelado');
    } else {
      text = res.error === 'expired' ? EXPIRED : NOT_FOUND;
      await answer(res.error === 'expired' ? 'El pedido venció' : 'Este pedido ya no está disponible');
    }
    const message = ctx.callbackQuery?.message;
    if (!message) return;
    await quietly(
      ctx.api.editMessageText(message.chat.id, message.message_id, text, { ...HTML, reply_markup: { inline_keyboard: [] } }),
      'No se pudo actualizar un mensaje de encargos',
    );
  }

  async function status(ctx: Context, area: EncargoArea | null): Promise<void> {
    const owner = ownerOf(ctx);
    if (!engine || !owner) return send(ctx, UNAVAILABLE);
    if (!area) return send(ctx, 'Indicá el ámbito: /encargos personal o /encargos trabajo');
    let items: EncargoSummary[];
    try {
      items = await engine.list({ owner, area });
    } catch (err) {
      failed(err, 'No se pudieron consultar los encargos desde Telegram');
      return send(ctx, '⚠️ No pude consultar los encargos. Probá de nuevo en un rato.');
    }
    const header = `🧭 <b>Encargos</b> · ${SCOPE_LABELS[area]}`;
    if (!items.length) return send(ctx, `${header}\n<i>No hay encargos en este ámbito.</i>`);
    const recent = [...items].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, LIST_LIMIT);
    const more = items.length > recent.length ? [`<i>Muestro los ${recent.length} con cambios más recientes.</i>`] : [];
    await send(ctx, [header, DEMO_NOTE, ...recent.map(summaryLines), ...more].join('\n\n'));
  }

  return {
    callback,
    command: (ctx: Context, arg: string) => status(ctx, areaFrom(arg)),

    /** true = el mensaje era un pedido o una consulta de encargos y ya se respondió. */
    async handle(ctx: Context, msg: Message): Promise<boolean> {
      // Un reenvío, una respuesta, un adjunto o un enlace no son una orden directa. Sin perfil verificado, todo sigue como antes.
      if (!msg.text || msg.forward_origin || msg.reply_to_message || msg.external_reply || msg.quote || !engine) return false;
      const owner = ownerOf(ctx);
      if (!owner) return false;
      const question = parseStatusQuestion(msg.text);
      if (question) {
        await status(ctx, question.area);
        return true;
      }
      // Un enlace también puede venir escondido detrás de una palabra.
      if (msg.entities?.some((e) => e.type === 'url' || e.type === 'text_link')) return false;
      const request = parseCompareMessage(msg.text);
      if (!request) return false;
      // Telegram puede entregar dos veces el mismo mensaje: la clave lo reconoce.
      const origin: EncargoOrigin = { channel: 'telegram', key: `${msg.chat.id}:${msg.message_id}` };
      const { goal, constraints, area } = request;
      if (!area) {
        await askArea(ctx, engine, owner, { goal, constraints, origin });
        return true;
      }
      let item: EncargoSummary;
      try {
        item = await engine.create({ owner, area }, { goal, constraints, origin });
      } catch (err) {
        if (err instanceof OriginConflictError) {
          await send(ctx, 'Este mensaje ya tiene un encargo en otro ámbito y no creé otro. Miralo con /encargos personal o /encargos trabajo.');
          return true;
        }
        failed(err, 'No se pudo crear un encargo desde Telegram');
        // El corte pudo ocurrir después de guardar: conviene mirar antes de repetir.
        await send(ctx, `⚠️ No pude confirmar el encargo. Antes de repetirlo, fijate en /encargos ${area === 'work' ? 'trabajo' : 'personal'}.`);
        return true;
      }
      await send(ctx, createdText(item));
      return true;
    },
  };
}
