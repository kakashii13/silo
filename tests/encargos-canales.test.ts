import { readdir, readFile } from 'node:fs/promises';
import { Bot, type BotConfig, type Context } from 'grammy';
import { Hono } from 'hono';
import pg from 'pg';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupBot } from '../src/bot/bot.js';
import type { Keyboard } from '../src/bot/format.js';
import { Ingestor } from '../src/bot/ingest.js';
import { loadConfig } from '../src/config.js';
import { compareExecutor } from '../src/encargos/compare.js';
import { createEncargoEngine, type EncargoEngine, type EngineOptions } from '../src/encargos/engine.js';
import type { Encargo, EncargoSummary } from '../src/encargos/types.js';
import { createApiApp } from '../src/http/api.js';
import { createWebAuthenticator } from '../src/http/auth.js';
import { googleOwner } from '../src/http/google.js';
import type { Logger } from '../src/logger.js';
import { parseHash } from '../web/src/lib/parseHash.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';
import { makeKeyPair, signJwt } from './helpers/jwt.js';

const EMAIL = 'ana@example.com';
const OTHER_EMAIL = 'otra@example.com';
const TEAM_DOMAIN = 'silo-team.cloudflareaccess.com';
const AUD = 'aud-silo-aceptacion';
const OWNER = googleOwner({ method: 'cloudflare', email: EMAIL });
const OTHER_OWNER = googleOwner({ method: 'cloudflare', email: OTHER_EMAIL });
const ORDER = 'Compará una MacBook Air hasta 2.000 dólares';
const ORDER_PERSONAL = `${ORDER}, personal`;
const REDIRECT_URI = 'https://silo.example/api/google/callback';
const keyA = makeKeyPair('key-a');

const BASE_ENV = {
  TELEGRAM_BOT_TOKEN: '123456:prueba-canales',
  ALLOWED_TELEGRAM_USER_ID: '42',
  DATABASE_URL: 'postgres://unused',
  LLM_PROVIDER: 'ollama',
  WEB_AUTH_MODE: 'cloudflare',
  CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
  CF_ACCESS_AUD: AUD,
  CF_ACCESS_ALLOWED_EMAILS: EMAIL,
};

type BotCall = {
  method: string;
  text: string;
  keyboard: Keyboard | undefined;
  alert: boolean;
  messageId: number;
};

function jwtFor(email: string): string {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(keyA.privateKey, 'key-a', {
    iss: `https://${TEAM_DOMAIN}`,
    aud: [AUD],
    exp: now + 600,
    iat: now - 10,
    email,
    sub: `sub-${email}`,
  });
}

function captureLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = pino({ level: 'trace' }, { write: (line: string) => void lines.push(line) });
  return { logger, lines };
}

function extractHref(html: string): string {
  const match = /href="([^"]+)"/.exec(html);
  if (!match?.[1]) throw new Error(`No se encontró enlace en: ${html}`);
  return match[1];
}

function buttonData(keyboard: Keyboard | undefined, labelPart: string): string {
  const btn = keyboard?.flat().find((b) => b.text.includes(labelPart) && 'callback_data' in b);
  if (!btn || !('callback_data' in btn)) throw new Error(`No se encontró botón «${labelPart}»`);
  return btn.callback_data;
}

describe.skipIf(!process.env.SILO_TEST_DATABASE_URL)('prueba de aceptación entre Telegram y web', () => {
  let schemaSeq = 0;
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
  const cleanups: Array<() => Promise<void>> = [];

  beforeEach(() => {
    vi.stubEnv('GOOGLE_TELEGRAM_OWNER', OWNER);
    vi.stubEnv('GOOGLE_REDIRECT_URI', REDIRECT_URI);
    fetchSpy = vi.fn<typeof fetch>(async () => {
      throw new Error('Red deshabilitada en pruebas de aceptación');
    });
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function createHarness() {
    const schema = `encargos_canales_${process.pid}_${Date.now()}_${++schemaSeq}`;
    const pools: pg.Pool[] = [];
    const engines: EncargoEngine[] = [];
    const makePool = () => {
      const p = new pg.Pool({
        connectionString: process.env.SILO_TEST_DATABASE_URL,
        options: `-c search_path=${schema}`,
        max: 4,
      });
      pools.push(p);
      return p;
    };

    const pool = makePool();
    await pool.query(`CREATE SCHEMA ${schema}`);
    const dir = 'src/db/migrations/';
    const files = (await readdir(dir)).filter((f) => f.includes('encargo')).sort();
    for (const file of files) {
      await pool.query(await readFile(dir + file, 'utf8'));
    }

    const { logger, lines: logLines } = captureLogger();

    cleanups.push(async () => {
      await Promise.all(engines.splice(0).map((e) => e.stop()));
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
      await Promise.all(pools.splice(0).map((p) => p.end()));
    });

    const makeEngine = (targetPool = pool, over: Partial<EngineOptions> = {}) => {
      const eng = createEncargoEngine({
        pool: targetPool,
        executors: [compareExecutor],
        logger,
        now: () => new Date('2026-12-21T12:00:00Z'),
        ...over,
      });
      engines.push(eng);
      return eng;
    };

    const makeBot = (
      engine: EncargoEngine,
      opts: { env?: Record<string, string>; store?: FakeStore; acceptSpy?: boolean } = {},
    ) => {
      const config = loadConfig({ ...BASE_ENV, ...opts.env });
      const bot = new Bot(config.TELEGRAM_BOT_TOKEN, {
        botInfo: {
          id: 1,
          is_bot: true,
          first_name: 'Silo',
          username: 'silo_test_bot',
        } as NonNullable<BotConfig<Context>['botInfo']>,
      });
      const calls: BotCall[] = [];
      let sentSeq = 500;
      bot.api.config.use(async (_prev, method, payload) => {
        const p = payload as { text?: string; reply_markup?: { inline_keyboard: Keyboard }; show_alert?: boolean; message_id?: number };
        const messageId = p.message_id ?? ++sentSeq;
        calls.push({
          method,
          text: p.text ?? '',
          keyboard: p.reply_markup?.inline_keyboard,
          alert: p.show_alert ?? false,
          messageId,
        });
        return { ok: true, result: { message_id: messageId, date: 0, chat: { id: 42, type: 'private' } } } as never;
      });

      const store = opts.store ?? new FakeStore();
      const ingestor = new Ingestor({
        api: bot.api,
        botToken: config.TELEGRAM_BOT_TOKEN,
        store,
        messenger: new FakeMessenger(),
        logger,
        dataDir: '.',
        maxFileBytes: 1_000_000,
        burstWindowMs: 0,
        enqueue: async () => undefined,
      });
      const acceptSpy = vi.spyOn(ingestor, 'accept');

      setupBot(bot, {
        config,
        store,
        ai: new FakeAi(),
        encargos: engine,
        messenger: new FakeMessenger(),
        logger,
        ingestor: () => ingestor,
        now: () => new Date('2026-12-21T12:00:00Z'),
      });

      let updSeq = 1;
      const say = (text: string, messageId = updSeq++) =>
        bot.handleUpdate({
          update_id: messageId,
          message: {
            message_id: messageId,
            date: 0,
            text,
            chat: { id: 42, type: 'private', first_name: 'Ana' },
            from: { id: 42, is_bot: false, first_name: 'Ana' },
            ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }] } : {}),
          },
        } as never);

      const tap = (data: string, messageId = 501, updateId = 9000 + updSeq++) =>
        bot.handleUpdate({
          update_id: updateId,
          callback_query: {
            id: `cb-${updateId}`,
            chat_instance: 'ci',
            data,
            from: { id: 42, is_bot: false, first_name: 'Ana' },
            message: { message_id: messageId, date: 1, chat: { id: 42, type: 'private' }, text: 'pregunta' },
          },
        } as never);

      const of = (method: string) => calls.filter((c) => c.method === method);
      return {
        bot,
        say,
        tap,
        calls,
        sent: () => of('sendMessage'),
        edits: () => of('editMessageText'),
        answers: () => of('answerCallbackQuery'),
        ingestor,
        acceptSpy,
        store,
      };
    };

    const makeApi = (engine: EncargoEngine, allowedEmails = [EMAIL, OTHER_EMAIL]) => {
      const auth = createWebAuthenticator({
        mode: 'cloudflare',
        cloudflare: {
          teamDomain: TEAM_DOMAIN,
          aud: AUD,
          allowedEmails,
          getKeys: async () => [keyA.jwk],
        },
      });
      const app = new Hono();
      app.route(
        '/api',
        createApiApp({
          auth,
          store: new FakeStore(),
          pool,
          encargos: engine,
          ai: new FakeAi(),
          messenger: new FakeMessenger(),
          logger,
          config: { timezone: 'America/Argentina/Buenos_Aires', confidenceThreshold: 0.7, dataDir: '.' },
          enqueueCapture: async () => undefined,
          now: () => new Date('2026-12-21T12:00:00Z'),
        }),
      );

      const req = (method: string, path: string, opts: { email?: string; body?: unknown } = {}) => {
        const email = opts.email ?? EMAIL;
        const headers: Record<string, string> = {
          'Cf-Access-Jwt-Assertion': jwtFor(email),
        };
        if (method !== 'GET') headers['X-Requested-With'] = 'fetch';
        if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
        return app.request(path, {
          method,
          headers,
          ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        });
      };

      return { app, req };
    };

    return { pool, makePool, makeEngine, makeBot, makeApi, logLines };
  }

  it('1. pedido sin ámbito pregunta con botones, crea al tocar Personal y completa demo respetando tope y moneda', async () => {
    const { pool, makeEngine, makeBot, makeApi } = await createHarness();
    const engine = makeEngine();
    const bot = makeBot(engine);
    const api = makeApi(engine);

    await bot.say(ORDER, 10);

    const [question] = bot.sent();
    expect(question).toBeDefined();
    expect(question!.text).toContain('Todavía no se creó nada');
    expect(question!.keyboard).toBeDefined();

    const dbBefore = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos');
    expect(dbBefore.rows[0]!.n).toBe(0);
    const listPersonalBefore = await (await api.req('GET', '/api/encargos?scope=personal')).json() as { items: EncargoSummary[] };
    const listWorkBefore = await (await api.req('GET', '/api/encargos?scope=work')).json() as { items: EncargoSummary[] };
    expect(listPersonalBefore.items).toEqual([]);
    expect(listWorkBefore.items).toEqual([]);

    const personalCb = buttonData(question!.keyboard, 'Personal');
    await bot.tap(personalCb, question!.messageId);

    const listAfterTap = await (await api.req('GET', '/api/encargos?scope=personal')).json() as { items: EncargoSummary[] };
    expect(listAfterTap.items).toHaveLength(1);
    const createdId = listAfterTap.items[0]!.id;

    const detailAfterTap = await (await api.req('GET', `/api/encargos/${createdId}?scope=personal`)).json() as { item: Encargo };
    expect(detailAfterTap.item.constraints).toEqual({ maxPrice: 2000, currency: 'USD' });

    while (await engine.runOnce());

    const detailDone = await (await api.req('GET', `/api/encargos/${createdId}?scope=personal`)).json() as { item: Encargo };
    expect(detailDone.item.status).toBe('done');
    expect(detailDone.item.result).not.toBeNull();
    expect(detailDone.item.result!.demo).toBe(true);
    expect(detailDone.item.result!.groups.length).toBeGreaterThan(0);

    for (const group of detailDone.item.result!.groups) {
      expect(group.currency).toBe('USD');
      for (const offer of group.offers) {
        expect(offer.currency).toBe('USD');
        expect(offer.price).toBeLessThanOrEqual(2000);
        if (offer.total !== null) expect(offer.total).toBeLessThanOrEqual(2000);
      }
    }
  });

  it('2. el enlace del bot con parseHash coincide con GET /api/encargos/:id?scope=… y /encargos personal', async () => {
    const { makeEngine, makeBot, makeApi } = await createHarness();
    const engine = makeEngine();
    const bot = makeBot(engine);
    const api = makeApi(engine);

    await bot.say(ORDER, 20);
    const question = bot.sent()[0]!;
    await bot.tap(buttonData(question.keyboard, 'Personal'), question.messageId);

    while (await engine.runOnce());

    const editText = bot.edits()[0]!.text;
    const href = extractHref(editText);
    const route = parseHash(new URL(href).hash);
    expect(route.name).toBe('encargos');
    if (route.name !== 'encargos' || !route.open) throw new Error('Se esperaba ruta con detalle de encargo');
    expect(route.open.area).toBe('personal');

    const res = await api.req('GET', `/api/encargos/${route.open.id}?scope=${route.open.area}`);
    expect(res.status).toBe(200);
    const { item } = (await res.json()) as { item: Encargo };
    expect(item.id).toBe(route.open.id);
    expect(item.area).toBe('personal');
    expect(item.status).toBe('done');

    await bot.say('/encargos personal', 21);
    const listMsg = bot.sent().at(-1)!.text;
    expect(listMsg).toContain('Completado');
    expect(listMsg).toContain(href);
  });

  it('3. update paralelo en dos bots/motores, reentrega tras reinicio, toque repetido y nuevo message_id', async () => {
    const { pool, makePool, makeEngine, makeBot } = await createHarness();
    const poolB = makePool();
    const engineA = makeEngine(pool);
    const engineB = makeEngine(poolB);
    const botA = makeBot(engineA);
    const botB = makeBot(engineB);

    const sameMsgUpdate = {
      update_id: 3001,
      message: {
        message_id: 101,
        date: 0,
        text: ORDER_PERSONAL,
        chat: { id: 42, type: 'private', first_name: 'Ana' },
        from: { id: 42, is_bot: false, first_name: 'Ana' },
      },
    } as never;

    await Promise.all([botA.bot.handleUpdate(sameMsgUpdate), botB.bot.handleUpdate(sameMsgUpdate)]);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(1);

    while (await engineA.runOnce());
    const [firstItem] = await engineA.list({ owner: OWNER, area: 'personal' });
    expect(firstItem).toBeDefined();

    // Simula reinicio: detiene motores anteriores y levanta motor + bot nuevos.
    await Promise.all([engineA.stop(), engineB.stop()]);
    const engineC = makeEngine(makePool());
    const botC = makeBot(engineC);
    await botC.bot.handleUpdate(sameMsgUpdate);

    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(1);
    const afterRestart = await engineC.get(firstItem!.id, { owner: OWNER, area: 'personal' });
    expect(afterRestart!.id).toBe(firstItem!.id);
    expect(afterRestart!.events.filter((e) => e.type === 'created')).toHaveLength(1);
    expect(afterRestart!.events.filter((e) => e.type === 'done')).toHaveLength(1);

    // Mismo flujo con borrador sin ámbito y toque repetido en paralelo + tras reinicio.
    const engineD = makeEngine(makePool());
    const botD1 = makeBot(engineC);
    const botD2 = makeBot(engineD);
    const draftUpdate = {
      update_id: 3002,
      message: {
        message_id: 102,
        date: 0,
        text: ORDER,
        chat: { id: 42, type: 'private', first_name: 'Ana' },
        from: { id: 42, is_bot: false, first_name: 'Ana' },
      },
    } as never;
    await Promise.all([botD1.bot.handleUpdate(draftUpdate), botD2.bot.handleUpdate(draftUpdate)]);

    const cbPersonal = buttonData(botD1.sent()[0]!.keyboard, 'Personal');
    const tapUpdate = {
      update_id: 3003,
      callback_query: {
        id: 'cb-rep',
        chat_instance: 'ci',
        data: cbPersonal,
        from: { id: 42, is_bot: false, first_name: 'Ana' },
        message: { message_id: botD1.sent()[0]!.messageId, date: 1, chat: { id: 42, type: 'private' }, text: 'pregunta' },
      },
    } as never;
    await Promise.all([botD1.bot.handleUpdate(tapUpdate), botD2.bot.handleUpdate(tapUpdate)]);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(2);

    while (await engineC.runOnce());
    await Promise.all([engineC.stop(), engineD.stop()]);

    const engineE = makeEngine(makePool());
    const botE = makeBot(engineE);
    await botE.bot.handleUpdate(tapUpdate);
    await botE.bot.handleUpdate(draftUpdate);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(2);

    const itemsAfter = await engineE.list({ owner: OWNER, area: 'personal' });
    const secondItem = itemsAfter.find((i) => i.id !== firstItem!.id)!;
    const secondDetail = await engineE.get(secondItem.id, { owner: OWNER, area: 'personal' });
    expect(secondDetail!.events.filter((e) => e.type === 'created')).toHaveLength(1);
    expect(secondDetail!.events.filter((e) => e.type === 'done')).toHaveLength(1);

    // Un mensaje posterior con otro message_id crea otro encargo.
    await botE.say(ORDER_PERSONAL, 103);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(3);
  });

  it('4. aislamiento de ámbito, perfil web, revisión vieja (409) e identidad Telegram inválida', async () => {
    const { pool, makeEngine, makeBot, makeApi } = await createHarness();
    const engine = makeEngine();
    const bot = makeBot(engine);
    const api = makeApi(engine);

    await bot.say(ORDER_PERSONAL, 40);
    const [created] = await engine.list({ owner: OWNER, area: 'personal' });
    expect(created).toBeDefined();
    const id = created!.id;

    // Ámbito trabajo recibe 404 al leer y no puede cancelar.
    expect((await api.req('GET', `/api/encargos/${id}?scope=work`)).status).toBe(404);
    expect((await api.req('POST', `/api/encargos/${id}/cancel?scope=work`, { body: { revision: 1 } })).status).toBe(404);

    // Otro perfil web recibe 404 al leer y no puede cancelar.
    expect((await api.req('GET', `/api/encargos/${id}?scope=personal`, { email: OTHER_EMAIL })).status).toBe(404);
    expect((await api.req('POST', `/api/encargos/${id}/cancel?scope=personal`, { email: OTHER_EMAIL, body: { revision: 1 } })).status).toBe(404);

    // Una revisión vieja devuelve 409.
    const editRes = await api.req('POST', `/api/encargos/${id}/edit?scope=personal`, {
      body: { revision: 1, goal: 'Compará una MacBook Air hasta 1.900 dólares' },
    });
    expect(editRes.status).toBe(200);
    const staleRes = await api.req('POST', `/api/encargos/${id}/cancel?scope=personal`, {
      body: { revision: 1 },
    });
    expect(staleRes.status).toBe(409);

    // Crea un borrador legítimo para obtener un botón viejo antes de invalidar la identidad.
    await bot.say(ORDER, 41);
    const draftMsg = bot.sent().at(-1)!;
    const oldButton = buttonData(draftMsg.keyboard, 'Personal');

    // (a) Lista de correos permitidos vacía.
    const botEmptyEmails = makeBot(engine, { env: { CF_ACCESS_ALLOWED_EMAILS: '' } });
    await botEmptyEmails.say('/encargos personal', 42);
    await botEmptyEmails.say(ORDER, 43);
    await botEmptyEmails.say(ORDER_PERSONAL, 44);
    await botEmptyEmails.tap(oldButton, draftMsg.messageId, 9401);

    expect(botEmptyEmails.sent().every((m) => m.text.includes('no está disponible') || !m.text.includes('MacBook'))).toBe(true);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(1);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargo_drafts')).rows[0]!.n).toBe(1);

    // (b) GOOGLE_TELEGRAM_OWNER de otro perfil.
    vi.stubEnv('GOOGLE_TELEGRAM_OWNER', OTHER_OWNER);
    const botOtherOwner = makeBot(engine);
    await botOtherOwner.say('/encargos personal', 45);
    await botOtherOwner.say(ORDER, 46);
    await botOtherOwner.say(ORDER_PERSONAL, 47);
    await botOtherOwner.tap(oldButton, draftMsg.messageId, 9402);

    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(1);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargo_drafts WHERE status = $1', ['open'])).rows[0]!.n).toBe(1);
  });

  it('5. cancelar desde web se refleja en /encargos personal; cancelar o vencer borrador no deja encargo ni texto', async () => {
    const { pool, makeEngine, makeBot, makeApi } = await createHarness();
    const engine = makeEngine();
    const bot = makeBot(engine);
    const api = makeApi(engine);

    // Cancelación desde la web reflejada en /encargos personal.
    await bot.say(ORDER_PERSONAL, 50);
    const [item] = await engine.list({ owner: OWNER, area: 'personal' });
    const cancelRes = await api.req('POST', `/api/encargos/${item!.id}/cancel?scope=personal`, { body: { revision: 1 } });
    expect(cancelRes.status).toBe(200);
    await bot.say('/encargos personal', 51);
    expect(bot.sent().at(-1)!.text).toContain('🚫 Cancelado');

    // Cancelar borrador desde Telegram no deja encargo ni texto del pedido en la base.
    await bot.say(ORDER, 52);
    const q1 = bot.sent().at(-1)!;
    await bot.tap(buttonData(q1.keyboard, 'Cancelar'), q1.messageId, 9501);
    expect(bot.edits().at(-1)!.text).toContain('Pedido cancelado');
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(1);
    const discardedRows = await pool.query<{ status: string; goal: string | null; constraints: unknown; encargo_id: string | null }>(
      'SELECT status, goal, constraints, encargo_id FROM encargo_drafts',
    );
    expect(discardedRows.rows).toEqual([{ status: 'discarded', goal: null, constraints: null, encargo_id: null }]);

    // Borrador vencido (adelantando expires_at) no crea nada.
    await bot.say(ORDER, 53);
    const q2 = bot.sent().at(-1)!;
    await pool.query(`UPDATE encargo_drafts SET expires_at = now() - interval '1 minute' WHERE status = 'open'`);
    await bot.tap(buttonData(q2.keyboard, 'Personal'), q2.messageId, 9502);
    expect(bot.edits().at(-1)!.text).toContain('El pedido venció');
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(1);
    const expiredRows = await pool.query<{ status: string; goal: string | null }>(
      `SELECT status, goal FROM encargo_drafts WHERE status = 'expired'`,
    );
    expect(expiredRows.rows).toEqual([{ status: 'expired', goal: null }]);
  });

  it('6. #privado y pedido no compatible van a captura; si falla la base al tocar el botón se conserva y reintentar funciona', async () => {
    const { pool, makeEngine, makeBot } = await createHarness();
    const engine = makeEngine();
    const bot = makeBot(engine);

    await bot.say(`${ORDER} #privado`, 60);
    await bot.say('Compará una Dell XPS hasta 2.000 dólares', 61);
    await bot.ingestor.drain();

    expect(bot.acceptSpy).toHaveBeenCalledTimes(2);
    expect(bot.store.captures.size).toBe(2);
    const captures = [...bot.store.captures.values()];
    expect(captures.some((c) => (c.forwarded_meta as { overrides?: { isPrivate?: boolean } }).overrides?.isPrivate === true)).toBe(true);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(0);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargo_drafts')).rows[0]!.n).toBe(0);

    // Falla transitoria de base al tocar el botón: el borrador sobrevive y repetir el toque funciona.
    await bot.say(ORDER, 62);
    const q = bot.sent().at(-1)!;
    const personalCb = buttonData(q.keyboard, 'Personal');

    vi.spyOn(pool, 'connect').mockRejectedValueOnce(new Error('falla transitoria de conexión'));
    await bot.tap(personalCb, q.messageId, 9601);

    expect(bot.edits()).toHaveLength(0);
    expect(bot.answers().at(-1)).toMatchObject({ alert: true, text: expect.stringContaining('Volvé a tocar') });
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(0);
    expect((await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM encargo_drafts WHERE status = 'open'`)).rows[0]!.n).toBe(1);

    await bot.tap(personalCb, q.messageId, 9602);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n).toBe(1);
    expect(bot.edits()).toHaveLength(1);
  });

  it('7. ningún caso sale a la red y el texto del pedido no aparece en los logs capturados', async () => {
    const { pool, makeEngine, makeBot, makeApi, logLines } = await createHarness();
    const engine = makeEngine();
    const bot = makeBot(engine);
    const api = makeApi(engine);

    await bot.say(ORDER, 70);
    const q = bot.sent()[0]!;
    const personalCb = buttonData(q.keyboard, 'Personal');

    vi.spyOn(pool, 'connect').mockRejectedValueOnce(new Error('falla simulada'));
    await bot.tap(personalCb, q.messageId, 9701);
    await bot.tap(personalCb, q.messageId, 9702);

    while (await engine.runOnce());
    await bot.say('/encargos personal', 71);

    const [item] = await engine.list({ owner: OWNER, area: 'personal' });
    expect((await api.req('GET', `/api/encargos/${item!.id}?scope=personal`)).status).toBe(200);
    expect((await api.req('POST', `/api/encargos/${item!.id}/cancel?scope=personal`, { body: { revision: 1 } })).status).toBe(409);

    expect(fetchSpy).not.toHaveBeenCalled();
    const logs = logLines.join('\n');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toMatch(/macbook|2\.000|compar[aá]/i);
  });
});
