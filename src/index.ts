import { createBudget } from './ai/budget.js';
import { createRecorder } from './ai/usage.js';
import { systemReport } from './http/system.js';
import { runBriefs, runReminderTick } from './reminders/briefs.js';
import { readFile } from 'node:fs/promises';
import { createAiService } from './ai/service.js';
import { BOT_COMMANDS, createBot, setupBot } from './bot/bot.js';
import { Ingestor } from './bot/ingest.js';
import { Api } from 'grammy';
import { TelegramMessenger } from './bot/telegram-messenger.js';
import { loadConfig, scheduleConfigFrom } from './config.js';
import { runMigrations } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { pgBriefLease } from './db/brief-lease.js';
import { PgStore } from './db/store.js';
import { PgComprasStore } from './compras/store.js';
import { PgFinanzasStore } from './finanzas/store.js';
import { compareExecutor } from './encargos/compare.js';
import { createEncargoEngine } from './encargos/engine.js';
import { fetchLinkSnapshot } from './extract/links.js';
import { extractPdfText } from './extract/pdf.js';
import { createWebAuthenticator } from './http/auth.js';
import { buildApp, startHttpServer } from './http/server.js';
import { createLogger } from './logger.js';
import { createFallbackItem, notifyCaptureRetry, processCapture, type PipelineDeps } from './pipeline/process-capture.js';
import { CAPTURE_RETRY_LIMIT, startQueue } from './queue/boss.js';
import { dispatchReminders } from './reminders/dispatcher.js';
import { eveningReview, morningBriefing, runBackup, weeklyReview } from './reminders/rituals.js';

const VERSION = '0.1.0';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL, config.NODE_ENV === 'development');
  logger.info(
    { provider: config.LLM_PROVIDER, mode: config.TELEGRAM_MODE, tz: config.TIMEZONE, webAuth: config.WEB_AUTH_MODE },
    'Iniciando Silo',
  );
  const webAuth = createWebAuthenticator({
    mode: config.WEB_AUTH_MODE,
    ...(config.WEB_TOKEN ? { token: config.WEB_TOKEN } : {}),
    ...(config.CF_ACCESS_TEAM_DOMAIN && config.CF_ACCESS_AUD
      ? { cloudflare: { teamDomain: config.CF_ACCESS_TEAM_DOMAIN, aud: config.CF_ACCESS_AUD, allowedEmails: config.CF_ACCESS_ALLOWED_EMAILS } }
      : {}),
  });

  const pool = createPool(config.DATABASE_URL, config.DATABASE_POOL_MAX);
  pool.on('error', (err) => logger.error({ err }, 'Error en el pool de Postgres'));
  const applied = await runMigrations(pool, logger);
  if (applied.length) logger.info({ applied }, 'Migraciones aplicadas');

  const store = new PgStore(pool);
  const comprasStore = new PgComprasStore(pool);
  const finanzasStore = new PgFinanzasStore(pool);
  const encargos = createEncargoEngine({ pool, executors: [compareExecutor], logger });
  const usage = createRecorder(pool, () => logger.warn('No se pudo registrar el consumo de IA'));
  const bot = createBot(config);
  // El envío debe vencer antes de la reserva de dos minutos, sin afectar el long polling.
  const messenger = new TelegramMessenger(new Api(config.TELEGRAM_BOT_TOKEN, { timeoutSeconds: 45 }), logger);
  const now = () => new Date();
  const schedule = scheduleConfigFrom(config);
  const chatId = config.ALLOWED_TELEGRAM_USER_ID; // en chats privados, chat_id == user_id
  const budget = config.AI_MONTHLY_BUDGET_USD
    ? createBudget(pool, {
        limitUsd: config.AI_MONTHLY_BUDGET_USD,
        onError: () => logger.warn('No se pudo conciliar el gasto de IA'),
        onAlert: ({ kind, usedUsd, limitUsd }) => {
          const amount = `USD ${usedUsd.toFixed(2)} de USD ${limitUsd.toFixed(2)}`;
          const text = kind === 'threshold'
            ? `⚠️ La IA ya usó ${amount} este mes (estimado).`
            : `⏸️ Empecé a pausar llamadas a la IA para no pasar el límite del mes (${amount}, estimado). Lo que mandes queda guardado para revisar y los recordatorios siguen.`;
          messenger.send(chatId, text).catch(() => logger.warn('No se pudo avisar el límite de IA'));
        },
      })
    : undefined;
  const ai = createAiService(config, logger, usage, budget);

  const pipelineDeps: PipelineDeps = {
    store,
    ai,
    messenger,
    logger,
    config: {
      timezone: config.TIMEZONE,
      confidenceThreshold: config.CONFIDENCE_THRESHOLD,
      dataDir: config.DATA_DIR,
      linkFetchEnabled: config.LINK_FETCH_ENABLED,
    },
    readFile: async (p) => new Uint8Array(await readFile(p)),
    fetchLink: (url) => fetchLinkSnapshot(url),
    extractPdf: extractPdfText,
    now,
  };
  const ritualDeps = { store, messenger, logger, schedule, chatId, now };
  // Reserva atómica en Postgres (reloj de la base) para que una sola instancia entregue resúmenes.
  const briefLease = pgBriefLease(pool);

  const queue = await startQueue(
    {
      connectionString: config.DATABASE_URL,
      timezone: config.TIMEZONE,
      morningCron: config.MORNING_BRIEFING_CRON,
      eveningCron: config.EVENING_REVIEW_CRON,
      backupCron: config.BACKUP_CRON,
      weeklyCron: config.WEEKLY_REVIEW_CRON,
    },
    {
      processCapture: async ({ captureId }, meta) => {
        try {
          await processCapture(pipelineDeps, captureId);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await store.incrementCaptureRetry(captureId).catch(() => undefined);
          if (meta.isLastAttempt) {
            logger.error({ err, captureId }, 'Captura falló definitivamente: creando ítem de rescate');
            await createFallbackItem(pipelineDeps, captureId, message);
            return; // no relanzamos: el dato quedó a salvo como needs_review
          }
          logger.warn({ err, captureId, retry: meta.retryCount }, 'Falló el procesamiento, se reintentará');
          await store.setCaptureStatus(captureId, 'pending', message).catch(() => undefined);
          await notifyCaptureRetry(pipelineDeps, captureId, meta.retryCount + 2, CAPTURE_RETRY_LIMIT + 1);
          throw err;
        }
      },
      dispatchReminders: async () => {
        await runReminderTick(
          () => dispatchReminders(ritualDeps),
          () => runBriefs(ritualDeps, undefined, briefLease),
          (err) => logger.warn({ err: err instanceof Error ? err.name : 'Error' }, 'Falló el resumen de Google'),
        );
      },
      morningBriefing: async () => {
        await morningBriefing(ritualDeps);
      },
      eveningReview: async () => {
        await eveningReview(ritualDeps);
      },
      weeklyReview: async () => {
        await weeklyReview(ritualDeps);
      },
      backup: async () => {
        await runBackup({ store, logger, dataDir: config.DATA_DIR, timezone: config.TIMEZONE, retentionDays: config.BACKUP_RETENTION_DAYS, now });
      },
    },
    logger,
  );

  const ingestor = new Ingestor({
    api: bot.api,
    botToken: config.TELEGRAM_BOT_TOKEN,
    store,
    messenger,
    logger,
    dataDir: config.DATA_DIR,
    maxFileBytes: config.MAX_FILE_MB * 1024 * 1024,
    burstWindowMs: config.BURST_WINDOW_MS,
    enqueue: (id) => queue.enqueueCapture(id),
  });

  setupBot(bot, { config, store, pool, ai, encargos, messenger, logger, ingestor: () => ingestor, now });
  await bot.init();
  await bot.api.setMyCommands(BOT_COMMANDS).catch((err) => logger.warn({ err }, 'No se pudieron registrar los comandos'));

  const webhookPath = '/telegram/webhook';
  const app = buildApp(
    { db: () => store.ping(), queue: () => queue.healthy() },
    {
      startedAt: new Date(),
      version: VERSION,
      web: {
        auth: webAuth,
        system: identity => systemReport(pool, store, identity, {
          root: config.DATA_DIR, retentionDays: config.BACKUP_RETENTION_DAYS,
          healthy: () => queue.healthy(), telegram: !!config.TELEGRAM_BOT_TOKEN, budgetUsd: config.AI_MONTHLY_BUDGET_USD,
        }),
        store,
        pool,
        encargos,
        compras: {
          access: {
            enabled: config.COMPRAS_ENABLED,
            ...(config.COMPRAS_OWNER_EMAIL ? { ownerEmail: config.COMPRAS_OWNER_EMAIL } : {}),
            ...(config.COMPRAS_OWNER_KEY ? { ownerKey: config.COMPRAS_OWNER_KEY } : {}),
            ...(config.COMPRAS_OWNER_ID ? { ownerId: config.COMPRAS_OWNER_ID } : {}),
            allowTokenOwner: config.COMPRAS_ALLOW_TOKEN_OWNER,
          },
          store: comprasStore,
        },
        finanzas: {
          access: {
            enabled: config.FINANZAS_ENABLED ?? config.COMPRAS_ENABLED,
            ...((config.FINANZAS_OWNER_EMAIL ?? config.COMPRAS_OWNER_EMAIL)
              ? { ownerEmail: config.FINANZAS_OWNER_EMAIL ?? config.COMPRAS_OWNER_EMAIL }
              : {}),
            ...((config.FINANZAS_OWNER_KEY ?? config.COMPRAS_OWNER_KEY)
              ? { ownerKey: config.FINANZAS_OWNER_KEY ?? config.COMPRAS_OWNER_KEY }
              : {}),
            ...((config.FINANZAS_OWNER_ID ?? config.COMPRAS_OWNER_ID)
              ? { ownerId: config.FINANZAS_OWNER_ID ?? config.COMPRAS_OWNER_ID }
              : {}),
            allowTokenOwner: config.FINANZAS_ALLOW_TOKEN_OWNER ?? config.COMPRAS_ALLOW_TOKEN_OWNER,
          },
          store: finanzasStore,
        },
        ai,
        messenger,
        logger,
        config: { timezone: config.TIMEZONE, confidenceThreshold: config.CONFIDENCE_THRESHOLD, dataDir: config.DATA_DIR },
        enqueueCapture: (id) => queue.enqueueCapture(id),
        now,
      },
      ...(config.TELEGRAM_MODE === 'webhook'
        ? { webhook: { bot, path: webhookPath, ...(config.TELEGRAM_WEBHOOK_SECRET ? { secret: config.TELEGRAM_WEBHOOK_SECRET } : {}) } }
        : {}),
    },
  );
  const http = startHttpServer(app, config.PORT, logger);
  encargos.start();

  if (config.TELEGRAM_MODE === 'webhook') {
    const url = new URL(webhookPath, config.TELEGRAM_WEBHOOK_URL).toString();
    await bot.api.setWebhook(url, {
      allowed_updates: ['message', 'callback_query'],
      ...(config.TELEGRAM_WEBHOOK_SECRET ? { secret_token: config.TELEGRAM_WEBHOOK_SECRET } : {}),
    });
    logger.info({ url }, 'Webhook de Telegram configurado');
  } else {
    await bot.api.deleteWebhook();
    void bot.start({
      allowed_updates: ['message', 'callback_query'],
      onStart: (me) => logger.info({ bot: me.username }, 'Bot escuchando (long polling)'),
    });
  }

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'Apagando Silo...');
    const force = setTimeout(() => process.exit(1), 25_000);
    force.unref();
    try {
      if (config.TELEGRAM_MODE === 'polling') await bot.stop();
      await ingestor.drain();
      await encargos.stop();
      await http.close();
      await queue.stop();
      await usage.flush();
      await budget?.flush();
      await pool.end();
    } catch (err) {
      logger.error({ err }, 'Error durante el apagado');
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Error fatal al iniciar Silo:', err);
  process.exit(1);
});
