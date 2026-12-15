import { PgBoss, type Job } from 'pg-boss';
import type { Logger } from 'pino';
import { weeklyCronOrNull } from '../reminders/weekly.js';

export const QUEUES = {
  processCapture: 'process-capture',
  dispatchReminders: 'dispatch-reminders',
  morningBriefing: 'morning-briefing',
  eveningReview: 'evening-review',
  backup: 'daily-backup',
  weeklyReview: 'weekly-review',
} as const;

/** 1 intento + 2 reintentos = 3 intentos en total. */
export const CAPTURE_RETRY_LIMIT = 2;

export interface ProcessCaptureJob {
  captureId: string;
}

export interface QueueHandlers {
  processCapture: (data: ProcessCaptureJob, meta: { retryCount: number; isLastAttempt: boolean }) => Promise<void>;
  dispatchReminders: () => Promise<void>;
  morningBriefing: () => Promise<void>;
  eveningReview: () => Promise<void>;
  backup: () => Promise<void>;
  weeklyReview: () => Promise<void>;
}

export interface QueueOptions {
  connectionString: string;
  timezone: string;
  morningCron: string;
  eveningCron: string;
  backupCron: string;
  /** Cron de la revisión semanal; null/'' u 'off' la desprograma. */
  weeklyCron?: string | null;
}

export interface Queue {
  boss: PgBoss;
  enqueueCapture(captureId: string): Promise<string | null>;
  healthy(): Promise<boolean>;
  stop(): Promise<void>;
}

export async function startQueue(opts: QueueOptions, handlers: QueueHandlers, logger: Logger): Promise<Queue> {
  const boss = new PgBoss({
    connectionString: opts.connectionString,
    schema: 'pgboss',
    max: 3, // RAM ajustada: pocas conexiones propias de pg-boss
    application_name: 'silo-queue',
  });
  boss.on('error', (err) => logger.error({ err }, 'pg-boss error'));
  await boss.start();

  // pg-boss v10+: las colas deben existir antes de send()/work()/schedule().
  const ensure = async (name: string, options: Parameters<PgBoss['createQueue']>[1] = {}) => {
    const existing = await boss.getQueue(name);
    if (!existing) await boss.createQueue(name, options);
  };
  await ensure(QUEUES.processCapture, {
    retryLimit: CAPTURE_RETRY_LIMIT,
    retryDelay: 20,
    retryBackoff: true,
    expireInSeconds: 600,
  });
  // Los cron se consideran "best effort": si fallan, el próximo tick vuelve a intentar.
  for (const name of [QUEUES.dispatchReminders, QUEUES.morningBriefing, QUEUES.eveningReview, QUEUES.backup, QUEUES.weeklyReview]) {
    await ensure(name, { retryLimit: 1, retryDelay: 30, expireInSeconds: 300, deleteAfterSeconds: 86_400 });
  }

  await boss.schedule(QUEUES.dispatchReminders, '* * * * *', null, { tz: opts.timezone });
  await boss.schedule(QUEUES.morningBriefing, opts.morningCron, null, { tz: opts.timezone });
  await boss.schedule(QUEUES.eveningReview, opts.eveningCron, null, { tz: opts.timezone });
  await boss.schedule(QUEUES.backup, opts.backupCron, null, { tz: opts.timezone });
  const weeklyCron = weeklyCronOrNull(opts.weeklyCron);
  if (weeklyCron) {
    await boss.schedule(QUEUES.weeklyReview, weeklyCron, null, { tz: opts.timezone });
  } else {
    await boss.unschedule(QUEUES.weeklyReview).catch((err: unknown) => logger.warn({ err }, 'No se pudo desprogramar la revisión semanal'));
    logger.info('Revisión semanal por cron desactivada (WEEKLY_REVIEW_CRON=off)');
  }

  await boss.work<ProcessCaptureJob>(QUEUES.processCapture, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs: Job<ProcessCaptureJob>[]) => {
    for (const job of jobs) {
      await handlers.processCapture(job.data, {
        retryCount: job.retryCount,
        isLastAttempt: job.retryCount >= CAPTURE_RETRY_LIMIT,
      });
    }
  });

  const simple = (name: string, fn: () => Promise<void>) =>
    boss.work(name, { batchSize: 1, pollingIntervalSeconds: 10 }, async () => {
      await fn();
    });
  await simple(QUEUES.dispatchReminders, handlers.dispatchReminders);
  await simple(QUEUES.morningBriefing, handlers.morningBriefing);
  await simple(QUEUES.eveningReview, handlers.eveningReview);
  await simple(QUEUES.backup, handlers.backup);
  await simple(QUEUES.weeklyReview, handlers.weeklyReview);

  logger.info('Cola pg-boss iniciada');

  return {
    boss,
    enqueueCapture: (captureId) => boss.send(QUEUES.processCapture, { captureId } satisfies ProcessCaptureJob),
    async healthy() {
      try {
        return (await boss.getQueue(QUEUES.processCapture)) !== null;
      } catch {
        return false;
      }
    },
    async stop() {
      await boss.stop({ graceful: true, timeout: 15_000 });
    },
  };
}
