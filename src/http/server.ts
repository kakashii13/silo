import { serve } from '@hono/node-server';
import { webhookCallback, type Bot } from 'grammy';
import { Hono } from 'hono';
import type { Logger } from 'pino';

export interface HealthChecks {
  db: () => Promise<boolean>;
  queue: () => Promise<boolean>;
}

export function buildApp(checks: HealthChecks, opts: { startedAt: Date; version: string; webhook?: { bot: Bot; path: string; secret?: string } }): Hono {
  const app = new Hono();

  app.get('/health', async (c) => {
    const timeout = <T,>(p: Promise<T>) => Promise.race([p, new Promise<false>((r) => setTimeout(() => r(false), 3000))]);
    const [db, queue] = await Promise.all([
      timeout(checks.db()).catch(() => false),
      timeout(checks.queue()).catch(() => false),
    ]);
    const ok = db === true && queue === true;
    return c.json(
      { status: ok ? 'ok' : 'degraded', db: db === true, queue: queue === true, uptime_s: Math.round((Date.now() - opts.startedAt.getTime()) / 1000), version: opts.version },
      ok ? 200 : 503,
    );
  });

  app.get('/', (c) => c.text('Silo está vivo. Ver /health'));

  if (opts.webhook) {
    const handler = webhookCallback(opts.webhook.bot, 'hono', { ...(opts.webhook.secret ? { secretToken: opts.webhook.secret } : {}) });
    app.post(opts.webhook.path, (c) => handler(c));
  }
  return app;
}

export function startHttpServer(app: Hono, port: number, logger: Logger): { close: () => Promise<void> } {
  const server = serve({ fetch: app.fetch, port }, (info) => logger.info({ port: info.port }, 'HTTP escuchando'));
  return {
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
