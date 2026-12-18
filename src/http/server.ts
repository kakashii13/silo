import { mountPublicPages } from './public-pages.js';
import { serve } from '@hono/node-server';
import { webhookCallback, type Bot } from 'grammy';
import { Hono } from 'hono';
import type { Logger } from 'pino';
import { createApiApp, type WebServices } from './api.js';
import { securityHeaders } from './auth.js';
import { mountWebRoutes } from './web.js';

export interface HealthChecks {
  db: () => Promise<boolean>;
  queue: () => Promise<boolean>;
}

export interface BuildAppOptions {
  startedAt: Date;
  version: string;
  webhook?: { bot: Bot; path: string; secret?: string };
  /** Web App (PWA). Si falta o el modo es 'off', no se monta nada (fail-closed). */
  web?: WebServices;
}

export function buildApp(checks: HealthChecks, opts: BuildAppOptions): Hono {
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

  // El webhook de Telegram queda siempre fuera de la auth web (lo protege secretToken).
  if (opts.webhook) {
    const handler = webhookCallback(opts.webhook.bot, 'hono', { ...(opts.webhook.secret ? { secretToken: opts.webhook.secret } : {}) });
    app.post(opts.webhook.path, (c) => handler(c));
  }

  if (opts.web && opts.web.auth.mode !== 'off') {
    app.use('*', securityHeaders);
    mountPublicPages(app);
    app.route('/api', createApiApp(opts.web));
    mountWebRoutes(app, opts.web);
  } else {
    app.get('/', (c) => c.text('Silo está vivo. Ver /health'));
  }
  return app;
}

export function startHttpServer(app: Hono, port: number, logger: Logger): { close: () => Promise<void> } {
  const server = serve({ fetch: app.fetch, port }, (info) => logger.info({ port: info.port }, 'HTTP escuchando'));
  return {
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
