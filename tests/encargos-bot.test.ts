import { createHash } from 'node:crypto';
import { Bot, type BotConfig, type Context } from 'grammy';
import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupBot } from '../src/bot/bot.js';
import { BOT_COMMANDS, HELP_TEXT } from '../src/bot/commands.js';
import { encargoUrl, parseCompareMessage, parseStatusQuestion, telegramOwner } from '../src/bot/encargos.js';
import type { Ingestor } from '../src/bot/ingest.js';
import { loadConfig } from '../src/config.js';
import { compareExecutor } from '../src/encargos/compare.js';
import { parseCompareRequest } from '../src/encargos/compare-parser.js';
import { createEncargoEngine, type EncargoEngine } from '../src/encargos/engine.js';
import type { Encargo, EncargoSummary } from '../src/encargos/types.js';
import { googleOwner } from '../src/http/google.js';
import { silentLogger } from '../src/logger.js';
import { parseHash } from '../web/src/lib/parseHash.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';

const OWNER = googleOwner({ method: 'token' });
const ENV = {
  TELEGRAM_BOT_TOKEN: '123456:prueba',
  ALLOWED_TELEGRAM_USER_ID: '42',
  DATABASE_URL: 'postgres://x',
  LLM_PROVIDER: 'ollama',
  WEB_AUTH_MODE: 'token',
  WEB_TOKEN: 'token-de-prueba-super-largo-123',
};
const ID = '11111111-1111-4111-8111-111111111111';
const summary = (over: Partial<EncargoSummary> = {}): EncargoSummary => ({
  id: ID, area: 'personal', kind: 'compare_prices', title: 'Comparar <MacBook>', status: 'running', note: 'Reunir ofertas',
  stepsDone: 1, stepsTotal: 4, createdAt: '2026-12-21T10:00:00.000Z', updatedAt: '2026-12-21T10:00:00.000Z', ...over,
});

function fakeEngine(items: EncargoSummary[] = [summary()]) {
  return {
    list: vi.fn<EncargoEngine['list']>(async (access) => items.filter((i) => i.area === access.area)),
    create: vi.fn<EncargoEngine['create']>(async (access, input) => summary({ area: access.area, title: input.goal, status: 'pending', note: 'En cola' }) as Encargo),
  };
}

function harness(engine: Partial<EncargoEngine> | undefined, env: Record<string, string> = {}) {
  const config = loadConfig({ ...ENV, ...env });
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN, {
    botInfo: { id: 1, is_bot: true, first_name: 'Silo', username: 'silo_test_bot' } as NonNullable<BotConfig<Context>['botInfo']>,
  });
  const sent: string[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === 'sendMessage') sent.push((payload as { text: string }).text);
    return { ok: true, result: { message_id: 1, date: 0, chat: { id: 42, type: 'private' } } } as never;
  });
  const accept = vi.fn();
  setupBot(bot, {
    config,
    store: new FakeStore(),
    ai: new FakeAi(),
    ...(engine ? { encargos: engine as EncargoEngine } : {}),
    messenger: new FakeMessenger(),
    logger: silentLogger,
    ingestor: () => ({ accept }) as unknown as Ingestor,
    now: () => new Date('2026-12-21T12:00:00Z'),
  });
  let id = 0;
  const say = (text: string, extra: Record<string, unknown> = {}, from = 42, chatType = 'private') => {
    const command = /^\/\S+/.exec(text)?.[0];
    return bot.handleUpdate({
      update_id: ++id,
      message: {
        message_id: id, date: 0, text,
        chat: { id: from, type: chatType, first_name: 'X' },
        from: { id: from, is_bot: false, first_name: 'X' },
        ...(command ? { entities: [{ type: 'bot_command', offset: 0, length: command.length }] } : {}),
        ...extra,
      },
    } as never);
  };
  return { say, sent, accept };
}

beforeEach(() => {
  vi.stubEnv('GOOGLE_TELEGRAM_OWNER', OWNER);
  vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://silo.example/api/google/callback');
});
afterEach(() => vi.unstubAllEnvs());

describe('pedido natural de comparación', () => {
  it.each([
    ['Compará precios de MacBook, personal', 'personal', {}],
    ['Buscame una MacBook y compará precios para el trabajo.', 'work', {}],
    ['Silo, por favor comparame los precios de MacBook Air M4 con 16 GB de RAM y 512 GB para uso personal', 'personal', {}],
    ['w: compará ofertas de MacBook Pro', 'work', {}],
    ['Compará precios de MacBook hasta 2.000 dólares, personal', 'personal', { maxPrice: 2000, currency: 'USD' }],
    ['Compará precios de MacBook hasta USD 1500 personal', 'personal', { maxPrice: 1500, currency: 'USD' }],
    ['Compará precios de MacBook hasta 2,5 millones de pesos, personal', 'personal', { maxPrice: 2_500_000, currency: 'ARS' }],
    ['Compará precios de MacBook hasta $ 1500, personal', 'personal', { maxPrice: 1500 }],
    ['Compará precios de MacBook en dólares, personal', 'personal', { currency: 'USD' }],
    ['Buscame una MacBook y compará precios', null, {}],
    ['Compará una MacBook Air hasta 2.000 dólares', null, { maxPrice: 2000, currency: 'USD' }],
    ['compará MacBook Air M4 con 16 GB, personal', 'personal', {}],
    ['comparame una MacBook Pro para el trabajo', 'work', {}],
    ['Compárame una MacBook hasta USD 1.500, por favor', null, { maxPrice: 1500, currency: 'USD' }],
    ['p: compará una MacBook', 'personal', {}],
    ['w: compará precios de MacBook para uso personal', null, {}],
  ])('reconoce «%s»', (text, area, constraints) => {
    expect(parseCompareMessage(text)).toMatchObject({ area, constraints });
    expect(parseCompareMessage(text)!.constraints).toEqual(constraints);
  });

  it.each([
    'Comparar precios de MacBook, personal',
    'Recordame comparar precios de MacBook personal',
    'Mañana compará precios de MacBook personal',
    'Compará precios de MacBook mañana, personal',
    'No compará precios de MacBook personal',
    'Buscame una MacBook personal',
    'Compará precios de notebooks, personal',
    'Compará precios de MacBook y Dell, personal',
    'Compará precios de MacBook M1, personal',
    'Compará precios de MacBook M3 o M4, personal',
    'Compará precios de MacBook Air o Pro, personal',
    'Compará precios de MacBook usada, personal',
    'Compará precios de MacBook hasta 1.50, personal',
    'Compará precios de MacBook hasta 2000 dólares en pesos, personal',
    'Compará precios de MacBook personal para el trabajo',
    'Compará precios de MacBook personal https://tienda.example/x',
    'Compará precios de MacBook, personal\ny comprar pan',
    't: compará precios de MacBook, personal',
    'Compará precios de MacBook, personal #privado',
    'Comparar una MacBook Air hasta 2.000 dólares',
    'Hay que comparar una MacBook Air',
    'Compará una MacBook Air mañana',
    'Compará una MacBook Air el lunes a las 10',
    'Compará una Dell hasta 2.000 dólares',
    'Compará una notebook hasta 2.000 dólares',
    'Compará una MacBook Air con una Dell XPS',
    'Compará una MacBook Air con una MacBook Pro',
    'Compará MacBook Air y Pro',
    'Compará MacBook Air M3 y M4',
    'Compará mi MacBook Air',
    'Compará la MacBook del trabajo',
    'Compará una MacBook Air hasta 2.000 dólares y avisame',
    'Compará una MacBook Air https://tienda.example/x',
    't: compará una MacBook Air',
    'Compará una MacBook Air #privado',
    'Juan dijo: compará precios de MacBook, personal',
    '',
  ])('deja como captura «%s»', (text) => expect(parseCompareMessage(text)).toBeNull());

  it('lo que acepta lo entiende completo el comparador', () => {
    const r = parseCompareMessage('Compará precios de MacBook Pro M4 Pro 24 GB 1 TB de 14 pulgadas hasta 3 mil dólares, personal')!;
    expect(parseCompareRequest({ ...r, answers: [] })).toEqual({
      status: 'ready', currency: 'USD', maxPrice: 3000,
      required: { modelo: 'MacBook Pro', chip: 'M4 Pro', ram: '24 GB', disco: '1 TB', pantalla: '14"' },
    });
  });

  it('reconoce consultas de estado sin tapar preguntas sobre notas', () => {
    expect(parseStatusQuestion('¿Cómo van mis encargos personales?')).toEqual({ area: 'personal' });
    expect(parseStatusQuestion('¿Qué encargos de trabajo tengo?')).toEqual({ area: 'work' });
    expect(parseStatusQuestion('¿En qué estado están mis encargos?')).toEqual({ area: null });
    for (const t of ['¿Qué encargos me hizo Juan?', '¿Cómo va el proyecto Atlas?', 'encargos de Navidad']) expect(parseStatusQuestion(t)).toBeNull();
  });
});

describe('identidad y enlace', () => {
  const cfg = (env: Record<string, string>) => loadConfig({ ...ENV, ...env });
  const cf = { WEB_AUTH_MODE: 'cloudflare', CF_ACCESS_TEAM_DOMAIN: 'x.example', CF_ACCESS_AUD: 'audiencia-123' };
  it('solo acepta el perfil que la web calcularía para alguien autorizado', () => {
    const mine = googleOwner({ method: 'cloudflare', email: 'yo@x.example' });
    expect(telegramOwner(cfg({}), OWNER)).toBe(OWNER);
    expect(telegramOwner(cfg({ ...cf, CF_ACCESS_ALLOWED_EMAILS: 'otro@x.example, Yo@x.example' }), mine)).toBe(mine);
    expect(telegramOwner(cfg({ ...cf, CF_ACCESS_ALLOWED_EMAILS: 'otro@x.example' }), mine)).toBeNull();
    expect(telegramOwner(cfg(cf), mine)).toBeNull();
    expect(telegramOwner(cfg({}), mine)).toBeNull();
    expect(telegramOwner(cfg({ WEB_AUTH_MODE: 'none' }), googleOwner({ method: 'none' }))).toBeNull();
    expect(telegramOwner(cfg({ WEB_AUTH_MODE: 'off' }), OWNER)).toBeNull();
    for (const bad of ['', 'yo', 'google:v1:' + createHash('sha256').update('x').digest('hex')]) expect(telegramOwner(cfg({}), bad)).toBeNull();
  });
  it('el enlace abre el detalle en la web', () => {
    const url = encargoUrl({ area: 'work', id: ID }, 'https://silo.example/api/google/callback')!;
    expect(url).toBe(`https://silo.example/#encargos/work/${ID}`);
    expect(parseHash(new URL(url).hash)).toEqual({ name: 'encargos', open: { area: 'work', id: ID } });
    for (const base of ['http://silo.example', 'https://', '']) expect(encargoUrl({ area: 'work', id: ID }, base)).toBeNull();
  });
});

describe('encargos en el bot', () => {
  it('está en la ayuda y el menú de comandos', () => {
    expect(BOT_COMMANDS.some((c) => c.command === 'encargos')).toBe(true);
    expect(HELP_TEXT).toContain('/encargos');
  });

  it('consulta solo el ámbito pedido, con estado, enlace y aviso de demo', async () => {
    const engine = fakeEngine([summary(), summary({ area: 'work', title: 'Secreto laboral' })]);
    const { say, sent, accept } = harness(engine);
    await say('/encargos personal');
    await say('¿Cómo van mis encargos personales?');
    expect(engine.list.mock.calls).toEqual([[{ owner: OWNER, area: 'personal' }], [{ owner: OWNER, area: 'personal' }]]);
    for (const text of sent) {
      expect(text).toContain('Comparar &lt;MacBook&gt;');
      expect(text).toContain('En curso · 1/4');
      expect(text).toContain(`href="https://silo.example/#encargos/personal/${ID}"`);
      expect(text.indexOf('ficticios')).toBeGreaterThan(0);
      expect(text.indexOf('ficticios')).toBeLessThan(text.indexOf('Comparar'));
      expect(text).not.toContain('Secreto');
    }
    expect(accept).not.toHaveBeenCalled();
  });

  it('muestra los cinco con cambios más recientes', async () => {
    const { say, sent } = harness(fakeEngine(Array.from({ length: 7 }, (_, i) => summary({ title: `n${i}`, updatedAt: `2026-12-2${i}T00:00:00.000Z` }))));
    await say('/encargos personal');
    expect(sent[0]!.match(/n\d/g)).toEqual(['n6', 'n5', 'n4', 'n3', 'n2']);
  });

  it('sin ámbito la consulta lo pide y no lee nada', async () => {
    const engine = fakeEngine();
    const { say, sent, accept } = harness(engine);
    await say('/encargos');
    await say('/encargos todo');
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain('Indicá el ámbito');
    expect(engine.list).not.toHaveBeenCalled();
    expect(engine.create).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it('crea una vez en el ámbito indicado y no captura el pedido', async () => {
    const engine = fakeEngine();
    const { say, sent, accept } = harness(engine);
    await say('Compará precios de MacBook hasta 2000 dólares para el trabajo');
    expect(engine.create.mock.calls).toEqual([
      [{ owner: OWNER, area: 'work' }, { goal: 'Compará precios de MacBook hasta 2000 dólares para el trabajo', constraints: { maxPrice: 2000, currency: 'USD' }, origin: { channel: 'telegram', key: '42:1' } }],
    ]);
    expect(sent[0]).toContain(`#encargos/work/${ID}`);
    expect(sent[0]).toContain('ficticios');
    expect(accept).not.toHaveBeenCalled();
  });

  it('mantiene la captura de reenvíos, respuestas y mensajes comunes', async () => {
    const engine = fakeEngine();
    const { say, accept } = harness(engine);
    const order = 'Compará precios de MacBook, personal';
    await say(order, { forward_origin: { type: 'hidden_user', sender_user_name: 'J', date: 0 } });
    await say(order, { reply_to_message: { message_id: 9, date: 0, chat: { id: 42, type: 'private' }, from: { id: 42 } } });
    await say(order, { text: undefined, caption: order, photo: [{ file_id: 'x' }] });
    await say('Comparar precios de MacBook el lunes');
    expect(accept).toHaveBeenCalledTimes(4);
    expect(engine.create).not.toHaveBeenCalled();
  });

  it('sin perfil verificado no lee ni crea, y el pedido se captura', async () => {
    vi.stubEnv('GOOGLE_TELEGRAM_OWNER', googleOwner({ method: 'cloudflare', email: 'otra@x.example' }));
    const engine = fakeEngine();
    const { say, sent, accept } = harness(engine);
    await say('/encargos personal');
    await say('Compará precios de MacBook, personal');
    expect(sent).toEqual(['Encargos no está disponible para este perfil.']);
    expect(accept).toHaveBeenCalledOnce();
    expect(engine.list).not.toHaveBeenCalled();
    expect(engine.create).not.toHaveBeenCalled();
  });

  it('ignora a otras personas y a los grupos; sin motor, avisa', async () => {
    const engine = fakeEngine();
    const { say, sent } = harness(engine);
    await say('/encargos personal', {}, 7);
    await say('Compará precios de MacBook, personal', {}, 42, 'group');
    expect(sent).toEqual([]);
    expect(engine.list).not.toHaveBeenCalled();
    expect(engine.create).not.toHaveBeenCalled();
    const off = harness(undefined);
    await off.say('/encargos personal');
    expect(off.sent[0]).toContain('no está disponible');
  });

  it('si falla el motor avisa sin mostrar el error', async () => {
    const boom = async () => { throw new Error('clave interna'); };
    const { say, sent, accept } = harness({ list: boom, create: boom });
    await say('/encargos trabajo');
    await say('Compará precios de MacBook, personal');
    expect(sent[0]).toContain('No pude consultar');
    expect(sent[1]).toContain('/encargos personal');
    expect(sent.join()).not.toContain('clave');
    expect(accept).not.toHaveBeenCalled();
  });
});

describe.skipIf(!process.env.SILO_TEST_DATABASE_URL)('encargos del bot sobre Postgres real', () => {
  const schema = `encargos_bot_${process.pid}_${Date.now()}`;
  const pool = new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${schema}`, max: 3 });
  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA ${schema}`);
    const dir = 'src/db/migrations/';
    for (const file of (await readdir(dir)).filter((f) => f.includes('encargos')).sort()) await pool.query(await readFile(dir + file, 'utf8'));
  });
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });

  it('crea, completa y consulta sin cruzar ámbitos ni perfiles', async () => {
    const engine = createEncargoEngine({ pool, executors: [compareExecutor], logger: silentLogger });
    await engine.create({ owner: 'otro', area: 'personal' }, { goal: 'Pedido ajeno', constraints: {} });
    const { say, sent } = harness(engine);
    await say('Compará precios de MacBook Air, personal');
    while (await engine.runOnce());
    await say('/encargos personal');
    await say('/encargos trabajo');
    const [item] = await engine.list({ owner: OWNER, area: 'personal' });
    expect(item).toMatchObject({ status: 'done', title: 'Compará precios de MacBook Air, personal' });
    expect(sent[1]).toContain('Completado');
    expect(sent[1]).toContain(`#encargos/personal/${item!.id}`);
    expect(sent[1]).not.toContain('ajeno');
    expect(sent[2]).toContain('No hay encargos');
  });
});
