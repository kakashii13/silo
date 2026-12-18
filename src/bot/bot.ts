import { telegramSummary } from '../summary.js';
import {askGoogle,intent,questionArea} from '../http/workspace.js';
import { Bot, type Context } from 'grammy';
import type { Logger } from 'pino';
import type { AiService } from '../ai/service.js';
import { buildAnswerPrompt } from '../ai/prompts.js';
import type { Config } from '../config.js';
import type { Item, Store } from '../domain.js';
import { isDirectQuestion, stripQuestionMark } from '../ingest/shortcuts.js';
import type { Messenger } from '../messenger.js';
import { applyReplyEdit, handleCallbackAction, type CorrectionDeps } from '../pipeline/corrections.js';
import { MUTED_UNTIL_KEY } from '../reminders/dispatcher.js';
import { buildAgendaText } from '../reminders/rituals.js';
import { buildWeeklyReview, formatWeeklyReviewTelegram } from '../reminders/weekly.js';
import { hybridSearch } from '../search/hybrid.js';
import { endOfDay, formatShort } from '../time.js';
import { BOT_COMMANDS, HELP_TEXT, parseProjectCommand, parseScopeArg, parseSilenceArg } from './commands.js';
import {
  escapeHtml,
  itemLine,
  KIND_LABELS,
  parseCallback,
  receiptKeyboard,
  receiptText,
  SCOPE_LABELS,
  toReplyMarkup,
  type Keyboard,
} from './format.js';
import type { Ingestor } from './ingest.js';

export interface BotServices {
  config: Config;
  store: Store;
  ai: AiService;
  messenger: Messenger;
  logger: Logger;
  ingestor: () => Ingestor;
  now: () => Date;
}

const HTML = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };

export function createBot(config: Config): Bot {
  return new Bot(config.TELEGRAM_BOT_TOKEN);
}

/** Registra middlewares, comandos y handlers. */
export function setupBot(bot: Bot, s: BotServices): void {
  const { config, store, logger } = s;
  const correctionDeps: CorrectionDeps = {
    store,
    messenger: s.messenger,
    logger,
    config: { timezone: config.TIMEZONE, confidenceThreshold: config.CONFIDENCE_THRESHOLD },
    now: s.now,
  };
  const receiptOpts = () => ({ timezone: config.TIMEZONE, confidenceThreshold: config.CONFIDENCE_THRESHOLD, now: s.now() });

  // --- Whitelist estricta: sólo el dueño, sólo en chat privado. Todo lo demás se ignora en silencio.
  bot.use(async (ctx, next) => {
    if (ctx.from?.id !== config.ALLOWED_TELEGRAM_USER_ID || (ctx.chat && ctx.chat.type !== 'private')) {
      logger.warn({ fromId: ctx.from?.id, chatType: ctx.chat?.type }, 'Update de usuario no autorizado ignorado');
      return;
    }
    await next();
  });

  bot.command(['start', 'ayuda', 'help'], (ctx) => ctx.reply(HELP_TEXT, HTML));

  bot.command('hoy', async (ctx) => {
    const now = s.now();
    const items = await store.listDueItems(endOfDay(now, config.TIMEZONE));
    const reviewCount = await store.countNeedsReview();
    await ctx.reply(
      buildAgendaText({ title: '📅 <b>Hoy</b> (vencidos + hoy)', items, includeWork: true, reviewCount, timezone: config.TIMEZONE, now }),
      HTML,
    );
  });

  bot.command('pendientes', async (ctx) => {
    const scope = parseScopeArg(ctx.match) ?? undefined;
    const items = await store.listPending(scope, 30);
    const header = `📋 <b>Pendientes</b>${scope ? ` · ${SCOPE_LABELS[scope]}` : ''}`;
    if (!items.length) return void (await ctx.reply(`${header}\n<i>Nada pendiente 🎉</i>`, HTML));
    const now = s.now();
    const lines = scope
      ? items.map((i) => itemLine(i, config.TIMEZONE, now))
      : (['work', 'personal'] as const).flatMap((sc) => {
          const list = items.filter((i) => i.scope === sc);
          return list.length ? ['', `<b>${SCOPE_LABELS[sc]}</b>`, ...list.map((i) => itemLine(i, config.TIMEZONE, now))] : [];
        });
    await ctx.reply([header, ...lines].join('\n'), HTML);
  });

  bot.command('revisar', async (ctx) => {
    const items = await store.listNeedsReview(10);
    if (!items.length) return void (await ctx.reply('👌 No hay nada para revisar.'));
    const total = await store.countNeedsReview();
    await ctx.reply(`🟡 <b>${total} para revisar</b>${total > items.length ? ` (muestro ${items.length})` : ''}`, HTML);
    for (const item of items) {
      const opts = receiptOpts();
      await s.messenger.send(ctx.chat.id, receiptText(item, opts), receiptKeyboard(item, opts));
    }
  });

  bot.command('semanal', async (ctx) => {
    const scope = parseScopeArg(ctx.match) ?? undefined;
    const now = s.now();
    const data = await buildWeeklyReview(store, { now, timezone: config.TIMEZONE, ...(scope ? { scope } : {}) });
    await ctx.reply(formatWeeklyReviewTelegram(data, config.TIMEZONE, now), HTML);
  });

  function noteScope(text: string) {
    const area = questionArea(text);
    return area === 'all' ? undefined : area;
  }
  bot.command('buscar', async (ctx) => {
    const q = ctx.match.trim();
    if (!q) return void (await ctx.reply('Uso: /buscar <texto>'));
    const res = await hybridSearch({ store, embedder: s.ai, logger }, q, 10, noteScope(q));
    if (!res.items.length) return void (await ctx.reply(`🔎 Nada para “${escapeHtml(q)}”.`, HTML));
    const now = s.now();
    const lines = res.items.map((i, idx) => itemLine(i, config.TIMEZONE, now, idx + 1));
    const mode = res.mode === 'hybrid' ? '' : ' <i>(sólo texto)</i>';
    await ctx.reply([`🔎 <b>${escapeHtml(q)}</b>${mode}`, ...lines].join('\n'), HTML);
  });

  let lastQuestion='', lastTime=0;
  const ask = async (ctx: Context, question: string) => {
    if (!question) return void (await ctx.reply('Uso: /preguntar <pregunta> — o empezá el mensaje con ¿'));
    const owner=process.env.GOOGLE_TELEGRAM_OWNER;
    if (Date.now() - lastTime >= 600000) lastQuestion = '';
    if(owner && ctx.chat?.type==='private' && (intent(question)||/^con ia[: ]/i.test(question)||lastQuestion)){
      try{
        const useAI=/^con ia[: ]/i.test(question);
        const result=await askGoogle(store,owner,'all',question.replace(/^con ia[: ]+/i,''),s.now(),config.TIMEZONE,useAI?s.ai:undefined,lastQuestion);
        if(result){
          if (intent(question) || questionArea(question)) {
            const service = intent(lastQuestion)?.service;
            lastQuestion = (intent(question) || !service ? '' : service + ' ') + question.replace(/^con ia[: ]+/i,'');
          }
          lastTime=Date.now();
          for (const part of telegramSummary(result.answer)) {
            await ctx.reply(part, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, protect_content: true });
          }
          return;
        }
      }catch{await ctx.reply('No pude consultar Google. Revisá las conexiones en Silo.');return}
    }
    lastQuestion = '';
    const status = await ctx.reply('🤔 Buscando en tus notas...');
    try {
      const res = await hybridSearch({ store, embedder: s.ai, logger }, question, 8, noteScope(question));
      let items = res.items;
      if (!s.ai.isLocal) {
        const privateIds = await store.privateItemIds(items.map((i) => i.id));
        items = items.filter((i) => !privateIds.has(i.id));
      }
      const contexts = items.slice(0, 6).map((item, idx) => ({
      n: idx + 1,
      item,
      ...(res.excerpts?.[item.id]?.length ? { excerpts: res.excerpts[item.id] } : {}),
    }));
      if (!contexts.length) {
        await s.messenger.edit(status.chat.id, status.message_id, '🤷 No encontré notas relacionadas.');
        return;
      }
      const { system, user } = buildAnswerPrompt(question, contexts, s.now(), config.TIMEZONE);
      const answer = await s.ai.answer({ system, user });
      const sources = contexts.map(({ n, item }) => `[${n}] ${escapeHtml(item.title)}${item.due_at ? ` · ${formatShort(item.due_at, config.TIMEZONE, s.now())}` : ''}`);
      await s.messenger.edit(status.chat.id, status.message_id, `${escapeHtml(answer)}\n\n<b>Fuentes</b>\n${sources.join('\n')}`);
    } catch (err) {
      logger.error({ err }, 'Falló /preguntar');
      await s.messenger.edit(status.chat.id, status.message_id, '⚠️ No pude responder ahora. Probá /buscar.').catch(() => undefined);
    }
  };

  bot.command('preguntar', (ctx) => ask(ctx, ctx.match.trim()));

  bot.command('proyectos', async (ctx) => {
    const projects = await store.listProjects(true);
    if (!projects.length) return void (await ctx.reply('No hay proyectos. Creá uno con /proyecto nuevo trabajo Nombre [alias]'));
    const lines = projects.map(
      (p) => `${p.scope === 'work' ? '💼' : '🏠'} <b>${escapeHtml(p.name)}</b> <code>${p.slug}</code>${p.aliases.length ? ` · ${escapeHtml(p.aliases.join(', '))}` : ''}`,
    );
    await ctx.reply(['🗂 <b>Proyectos</b>', ...lines].join('\n'), HTML);
  });

  bot.command('proyecto', async (ctx) => {
    const parsed = parseProjectCommand(ctx.match);
    if ('error' in parsed) return void (await ctx.reply(parsed.error));
    const p = await store.createProject(parsed);
    await ctx.reply(
      `🗂 Proyecto <b>${escapeHtml(p.name)}</b> (${SCOPE_LABELS[p.scope]}) listo.${p.aliases.length ? `\nAlias: ${escapeHtml(p.aliases.join(', '))}` : ''}`,
      HTML,
    );
  });

  bot.command('silencio', async (ctx) => {
    const parsed = parseSilenceArg(ctx.match);
    if ('error' in parsed) return void (await ctx.reply(parsed.error));
    if (parsed.hours === 0) {
      await store.setSetting(MUTED_UNTIL_KEY, null);
      return void (await ctx.reply('🔔 Avisos reactivados.'));
    }
    const until = new Date(s.now().getTime() + parsed.hours * 3_600_000);
    await store.setSetting(MUTED_UNTIL_KEY, until.toISOString());
    await ctx.reply(`🔕 Silencio hasta ${formatShort(until, config.TIMEZONE, s.now())}. Los recordatorios quedan en cola.`);
  });

  // --- Botones inline
  bot.on('callback_query:data', async (ctx) => {
    const action = parseCallback(ctx.callbackQuery.data);
    if (!action) return void (await ctx.answerCallbackQuery({ text: 'Acción desconocida' }));
    const message = ctx.callbackQuery.message;
    try {
      const outcome = await handleCallbackAction(correctionDeps, action, { messageId: message?.message_id });
      await ctx.answerCallbackQuery({ text: outcome.toast });
      if (!message || !outcome.render) return;
      const chatId = message.chat.id;
      if (outcome.render.type === 'keyboard') {
        await ctx.api.editMessageReplyMarkup(chatId, message.message_id, { reply_markup: { inline_keyboard: outcome.render.keyboard } });
      } else if (outcome.render.type === 'receipt') {
        await rerenderReceipt(s, chatId, message.message_id, outcome.render.item);
      } else {
        // Mensaje de recordatorio (posiblemente agrupado): sacamos la fila de ese ítem y anotamos el resultado.
        const itemId = outcome.render.item.id;
        const current = (message.reply_markup?.inline_keyboard ?? []) as Keyboard;
        const remaining = current.filter((row) => !row.some((b) => 'callback_data' in b && b.callback_data.endsWith(itemId)));
        const text = `${'text' in message && message.text ? escapeHtml(message.text) : ''}\n— ${escapeHtml(outcome.render.item.title)}: ${outcome.render.label}`;
        await ctx.api.editMessageText(chatId, message.message_id, text.slice(0, 4000), {
          ...HTML,
          reply_markup: toReplyMarkup(remaining) ?? { inline_keyboard: [] },
        });
      }
    } catch (err) {
      logger.error({ err, data: ctx.callbackQuery.data }, 'Error resolviendo callback');
      await ctx.answerCallbackQuery({ text: '⚠️ Error, probá de nuevo' }).catch(() => undefined);
    }
  });

  // --- Mensajes: replies a recibos, preguntas directas y capturas
  bot.on('message', async (ctx) => {
    const msg = ctx.message;
    const text = msg.text ?? msg.caption ?? '';

    if (msg.text?.startsWith('/')) {
      return void (await ctx.reply('No conozco ese comando. /ayuda'));
    }

    // Edición conversacional: respuesta a un recibo del bot (sin ventana de ráfaga)
    const replied = msg.reply_to_message;
    if (replied && replied.from?.id === ctx.me.id && msg.text) {
      const item = await store.getItemByReceipt(ctx.chat.id, replied.message_id);
      if (item) {
        await handleReplyEdit(ctx, s, correctionDeps, item, msg.text);
        return;
      }
    }

    // Pregunta directa: "¿cuándo era la reunión con X?"
    if (msg.text && (isDirectQuestion(msg.text) || (process.env.GOOGLE_TELEGRAM_OWNER && intent(msg.text) && /^(?:haceme un resumen|resum[ií]|mostrame|consult[aá])\b/i.test(msg.text)))) {
      await ask(ctx, stripQuestionMark(msg.text.trim().replace(/^¿/, '')));
      return;
    }

    if (!text && !msg.voice && !msg.audio && !msg.photo && !msg.document && !msg.video && !msg.video_note) {
      return; // stickers, ubicaciones, etc.
    }
    s.ingestor().accept(msg);
  });

  bot.catch((err) => logger.error({ err: err.error, update: err.ctx.update.update_id }, 'Error en el bot'));
}

async function rerenderReceipt(s: BotServices, chatId: number, messageId: number, item: Item): Promise<void> {
  const projects = await s.store.listProjects(false);
  const opts = {
    timezone: s.config.TIMEZONE,
    confidenceThreshold: s.config.CONFIDENCE_THRESHOLD,
    now: s.now(),
    project: projects.find((p) => p.id === item.project_id) ?? null,
  };
  await s.messenger.edit(chatId, messageId, receiptText(item, opts), receiptKeyboard(item, opts));
}

async function handleReplyEdit(ctx: Context, s: BotServices, deps: CorrectionDeps, item: Item, instruction: string): Promise<void> {
  if (!s.ai.isLocal && item.capture_id) {
    const priv = await s.store.privateItemIds([item.id]);
    if (priv.has(item.id)) {
      await ctx.reply('🔒 Ese ítem es privado: no lo mando a la IA. Usá los botones del recibo para corregirlo.');
      return;
    }
  }
  try {
    const { item: updated, changed } = await applyReplyEdit({ ...deps, ai: s.ai }, item, instruction);
    if (!changed.length) {
      await ctx.reply('🤔 No detecté cambios. Probá algo como "pasalo al viernes 10hs" o "es personal".');
      return;
    }
    const labels: Record<string, string> = {
      scope: `ámbito → ${SCOPE_LABELS[updated.scope]}`,
      kind: `tipo → ${KIND_LABELS[updated.kind]}`,
      due_at: `fecha → ${updated.due_at ? formatShort(updated.due_at, s.config.TIMEZONE, s.now()) : 'sin fecha'}`,
      status: `estado → ${updated.status}`,
      title: 'título',
      priority: `prioridad → ${updated.priority}`,
      project_id: 'proyecto',
      tags: 'etiquetas',
      body_md: 'nota agregada',
    };
    const summary = changed
      .filter((c) => c !== 'confidence' && !(c === 'remind_at' && changed.includes('due_at')))
      .map((c) => labels[c] ?? c)
      .join(', ');
    await ctx.reply(`✏️ Listo: ${escapeHtml(summary)}`, { parse_mode: 'HTML', reply_parameters: { message_id: item.telegram_receipt_msg_id ?? 0, allow_sending_without_reply: true } });
  } catch (err) {
    s.logger.error({ err }, 'Falló la edición por reply');
    await ctx.reply('⚠️ No pude aplicar el cambio. Probá con los botones del recibo.');
  }
}

export { BOT_COMMANDS };
