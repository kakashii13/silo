// Pedidos de comparación sin ámbito, botones y reentregas de Telegram, con un motor en memoria que cumple el contrato.
import { randomUUID } from 'node:crypto';
import { Bot, GrammyError, type BotConfig, type Context } from 'grammy';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupBot } from '../src/bot/bot.js';
import { cb, draftKeyboard, parseCallback, parseDraftCallback, parseFeedbackCallback, type Keyboard } from '../src/bot/format.js';
import type { Ingestor } from '../src/bot/ingest.js';
import { loadConfig } from '../src/config.js';
import { OriginConflictError, type EncargoEngine } from '../src/encargos/engine.js';
import { DRAFT_TTL_MS, type CompareConstraints, type Encargo, type EncargoArea } from '../src/encargos/types.js';
import { googleOwner } from '../src/http/google.js';
import { silentLogger, type Logger } from '../src/logger.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';

const OWNER = googleOwner({ method: 'token' });
const ORDER = 'Compará una MacBook Air hasta 2.000 dólares';
const BUTTONS_MESSAGE = 900;
const ENV = {
  TELEGRAM_BOT_TOKEN: '123456:prueba',
  ALLOWED_TELEGRAM_USER_ID: '42',
  DATABASE_URL: 'postgres://x',
  LLM_PROVIDER: 'ollama',
  WEB_AUTH_MODE: 'token',
  WEB_TOKEN: 'token-de-prueba-super-largo-123',
};

type Draft = { id: string; owner: string; goal: string; constraints: CompareConstraints; key: string; expiresAt: number; discarded: boolean };

function memoryEngine() {
  const items: (Encargo & { owner: string; key: string })[] = [];
  const drafts: Draft[] = [];
  let clock = Date.parse('2026-12-21T12:00:00Z');
  const byKey = (owner: string, key: string) => items.find((i) => i.owner === owner && i.key === key);
  const add = (owner: string, area: EncargoArea, goal: string, constraints: CompareConstraints, key: string) => {
    const at = new Date(clock).toISOString();
    const item = {
      id: randomUUID(), owner, key, area, kind: 'compare_prices' as const, title: goal, goal, constraints, status: 'pending' as const, note: 'En cola',
      stepsDone: 0, stepsTotal: 4, createdAt: at, updatedAt: at, question: null, steps: [], events: [], result: null, revision: 1,
    };
    items.push(item);
    return item;
  };
  const engine = {
    list: vi.fn<EncargoEngine['list']>(async (a) => items.filter((i) => i.owner === a.owner && i.area === a.area)),
    create: vi.fn<EncargoEngine['create']>(async (a, { goal, constraints, origin }) => {
      const found = byKey(a.owner, origin!.key);
      if (found && found.area !== a.area) throw new OriginConflictError();
      return found ?? add(a.owner, a.area, goal, constraints, origin!.key);
    }),
    draft: vi.fn<EncargoEngine['draft']>(async (owner, { goal, constraints, origin }) => {
      const item = byKey(owner, origin.key);
      if (item) return { type: 'encargo', item };
      let d = drafts.find((x) => x.owner === owner && x.key === origin.key);
      if (d?.discarded) return { type: 'closed', reason: 'discarded' };
      if (d && d.expiresAt <= clock) return { type: 'closed', reason: 'expired' };
      if (!d) drafts.push((d = { id: randomUUID(), owner, goal, constraints, key: origin.key, expiresAt: clock + DRAFT_TTL_MS, discarded: false }));
      return { type: 'draft', draft: { id: d.id, goal: d.goal, expiresAt: new Date(d.expiresAt).toISOString() } };
    }),
    resolveDraft: vi.fn<EncargoEngine['resolveDraft']>(async (owner, id, area) => {
      const d = drafts.find((x) => x.owner === owner && x.id === id);
      if (!d) return { ok: false, error: 'not_found' };
      const item = byKey(owner, d.key);
      if (item) return { ok: true, item, created: false };
      if (d.discarded) return { ok: false, error: 'discarded' };
      if (d.expiresAt <= clock) return { ok: false, error: 'expired' };
      return { ok: true, item: add(owner, area, d.goal, d.constraints, d.key), created: true };
    }),
    discardDraft: vi.fn<EncargoEngine['discardDraft']>(async (owner, id) => {
      const d = drafts.find((x) => x.owner === owner && x.id === id);
      if (!d) return { ok: false, error: 'not_found' };
      const item = byKey(owner, d.key);
      if (item) return { ok: false, error: 'resolved', item };
      if (!d.discarded && d.expiresAt <= clock) return { ok: false, error: 'expired' };
      d.discarded = true;
      return { ok: true };
    }),
  };
  return { engine, items, drafts, advance: (ms: number) => void (clock += ms) };
}

type Call = { method: string; text: string; keyboard: Keyboard | undefined; alert: boolean };

function harness(engine: Partial<EncargoEngine>, opts: { logger?: Logger; fail?: Record<string, string> } = {}) {
  const config = loadConfig(ENV);
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN, {
    botInfo: { id: 1, is_bot: true, first_name: 'Silo', username: 'silo_test_bot' } as NonNullable<BotConfig<Context>['botInfo']>,
  });
  const calls: Call[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    const p = payload as { text?: string; reply_markup?: { inline_keyboard: Keyboard }; show_alert?: boolean };
    calls.push({ method, text: p.text ?? '', keyboard: p.reply_markup?.inline_keyboard, alert: p.show_alert ?? false });
    const description = opts.fail?.[method];
    if (description) throw new GrammyError('Falló', { ok: false, error_code: 400, description }, method, payload as Record<string, unknown>);
    return { ok: true, result: { message_id: BUTTONS_MESSAGE, date: 0, chat: { id: 42, type: 'private' } } } as never;
  });
  const accept = vi.fn();
  setupBot(bot, {
    config, store: new FakeStore(), ai: new FakeAi(), encargos: engine as EncargoEngine, messenger: new FakeMessenger(),
    logger: opts.logger ?? silentLogger,
    ingestor: () => ({ accept }) as unknown as Ingestor,
    now: () => new Date('2026-12-21T12:00:00Z'),
  });
  const say = (text: string, messageId = 10, extra: Record<string, unknown> = {}) =>
    bot.handleUpdate({
      update_id: messageId,
      message: { message_id: messageId, date: 0, text, chat: { id: 42, type: 'private', first_name: 'X' }, from: { id: 42, is_bot: false, first_name: 'X' }, ...extra },
    } as never);
  const tap = (data: string, { from = 42, chat = { id: 42, type: 'private' } as { id: number; type: string } | null } = {}) =>
    bot.handleUpdate({
      update_id: 5_000,
      callback_query: {
        id: 'cb', chat_instance: 'x', data, from: { id: from, is_bot: false, first_name: 'X' },
        ...(chat ? { message: { message_id: BUTTONS_MESSAGE, date: 1, chat, text: 'x' } } : { inline_message_id: 'i' }),
      },
    } as never);
  const of = (method: string) => calls.filter((c) => c.method === method);
  return { say, tap, calls, accept, sent: () => of('sendMessage'), edits: () => of('editMessageText'), answers: () => of('answerCallbackQuery') };
}

beforeEach(() => {
  vi.stubEnv('GOOGLE_TELEGRAM_OWNER', OWNER);
  vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://silo.example/api/google/callback');
});
afterEach(() => vi.unstubAllEnvs());

/** Pide sin ámbito y devuelve el bot con el borrador ya guardado. */
async function asked(opts?: Parameters<typeof harness>[1]) {
  const mem = memoryEngine();
  const h = harness(mem.engine, opts);
  await h.say(ORDER);
  return { ...mem, ...h, id: mem.drafts[0]!.id };
}

describe('datos de los botones', () => {
  it('entran en 64 bytes y no chocan con los demás', () => {
    const id = randomUUID();
    const data = draftKeyboard(id).flat().map((b) => ('callback_data' in b ? b.callback_data : ''));
    expect(data).toEqual([`e:p:${id}`, `e:w:${id}`, `e:x:${id}`]);
    for (const d of data) {
      expect(Buffer.byteLength(d)).toBeLessThanOrEqual(64);
      expect(parseCallback(d)).toBeNull();
      expect(parseFeedbackCallback(d)).toBeNull();
    }
    expect(data.map(parseDraftCallback)).toEqual([
      { action: 'resolve', area: 'personal', draftId: id },
      { action: 'resolve', area: 'work', draftId: id },
      { action: 'discard', draftId: id },
    ]);
    for (const bad of [cb.delete(id), cb.feedbackUp(id), `e:z:${id}`, `e:p:x:${id}`, `e:p:${id}:x`, 'e:p:1', 'e:p', '', null]) expect(parseDraftCallback(bad)).toBeNull();
  });
});

describe('pedido sin ámbito', () => {
  it('guarda un borrador y pregunta con botones, sin crear ni capturar', async () => {
    const { engine, items, sent, accept, id } = await asked();
    expect(engine.draft.mock.calls).toEqual([
      [OWNER, { goal: ORDER, constraints: { maxPrice: 2000, currency: 'USD' }, origin: { channel: 'telegram', key: '42:10' } }],
    ]);
    const [m] = sent();
    expect(m!.text).toContain('Todavía no se creó nada');
    expect(m!.text).toContain('vence en una hora');
    expect(m!.text.indexOf('ficticios')).toBeLessThan(m!.text.indexOf('2.000'));
    expect(m!.keyboard).toEqual(draftKeyboard(id));
    expect(items).toHaveLength(0);
    expect(accept).not.toHaveBeenCalled();
  });

  it.each([['p', 'personal', '🏠 Personal'], ['w', 'work', '💼 Trabajo']] as const)('al tocar %s crea y edita el mismo mensaje', async (code, area, label) => {
    const { items, tap, edits, answers, sent, id } = await asked();
    await tap(`e:${code}:${id}`);
    expect(items).toMatchObject([{ area, goal: ORDER, constraints: { maxPrice: 2000, currency: 'USD' } }]);
    expect(edits()).toHaveLength(1);
    expect(edits()[0]!.text).toContain(`Encargo creado</b> · ${label}`);
    expect(edits()[0]!.text).toContain(`#encargos/${area}/${items[0]!.id}`);
    expect(edits()[0]!.text.indexOf('ficticios')).toBeLessThan(edits()[0]!.text.indexOf('2.000'));
    expect(edits()[0]!.keyboard).toEqual([]);
    expect(answers().map((a) => a.text)).toEqual([`Encargo creado en ${label}`]);
    expect(sent()).toHaveLength(1);
  });

  it('otro toque, también simultáneo o en otro ámbito, muestra el encargo existente', async () => {
    const { items, tap, edits, answers, id } = await asked();
    await Promise.all([tap(`e:p:${id}`), tap(`e:w:${id}`), tap(`e:p:${id}`)]);
    await tap(`e:w:${id}`);
    expect(items).toHaveLength(1);
    expect(new Set(edits().map((e) => e.text)).size).toBe(1);
    expect(edits()[0]!.text).toContain('Personal');
    expect(answers()).toHaveLength(4);
    expect(answers()[3]!.text).toBe('El encargo ya estaba creado en 🏠 Personal');
  });

  it('cancela, y después no se puede elegir', async () => {
    const { items, tap, edits, answers, id } = await asked();
    await tap(`e:x:${id}`);
    await tap(`e:x:${id}`);
    await tap(`e:p:${id}`);
    expect(items).toHaveLength(0);
    expect(answers().map((a) => a.text)).toEqual(['Pedido cancelado', 'Pedido cancelado', 'Este pedido ya se había cancelado']);
    for (const e of edits()) expect(e).toMatchObject({ text: expect.stringContaining('Pedido cancelado'), keyboard: [] });
  });

  it('si ya hay encargo, Cancelar explica que se hace desde el detalle', async () => {
    const { items, tap, edits, answers, id } = await asked();
    await tap(`e:w:${id}`);
    await tap(`e:x:${id}`);
    expect(items).toHaveLength(1);
    expect(answers()[1]).toMatchObject({ alert: true, text: expect.stringContaining('Se cancela desde su detalle') });
    expect(edits()[1]!.text).toContain('Para cancelarlo, abrí su detalle');
    expect(edits()[1]!.text).toContain(`#encargos/work/${items[0]!.id}`);
  });

  it.each(['p', 'x'])('vencido o inexistente (%s): lo dice y quita los botones', async (code) => {
    const { items, tap, edits, answers, advance, id } = await asked();
    advance(DRAFT_TTL_MS);
    await tap(`e:${code}:${id}`);
    await tap(`e:${code}:${randomUUID()}`);
    expect(items).toHaveLength(0);
    expect(edits()[0]).toMatchObject({ text: expect.stringContaining('El pedido venció'), keyboard: [] });
    expect(edits()[1]).toMatchObject({ text: expect.stringContaining('ya no está disponible'), keyboard: [] });
    expect(answers()).toHaveLength(2);
  });

  it('si falla la base conserva los botones y permite reintentar', async () => {
    const { engine, items, tap, edits, answers, id } = await asked();
    engine.resolveDraft.mockRejectedValueOnce(new Error('clave interna'));
    engine.discardDraft.mockRejectedValueOnce(new Error('clave interna'));
    await tap(`e:p:${id}`);
    await tap(`e:x:${id}`);
    expect(edits()).toHaveLength(0);
    for (const a of answers()) expect(a).toMatchObject({ alert: true, text: expect.stringContaining('Volvé a tocar') });
    expect(JSON.stringify(answers())).not.toContain('clave');
    await tap(`e:p:${id}`);
    expect(items).toHaveLength(1);
    expect(edits()).toHaveLength(1);
  });

  it('si no puede guardar el borrador avisa y no captura', async () => {
    const { engine, sent, accept, say } = { ...(await asked()) };
    engine.draft.mockRejectedValueOnce(new Error('clave interna'));
    await say(ORDER, 11);
    expect(sent()[1]!.text).toContain('no se creó ningún encargo');
    expect(sent()[1]!.keyboard).toBeUndefined();
    expect(accept).not.toHaveBeenCalled();
  });

  it('escapa el texto de la persona', async () => {
    const { engine, sent, edits, tap, say } = await asked();
    engine.draft.mockResolvedValueOnce({ type: 'draft', draft: { id: randomUUID(), goal: '<b>A & B</b>', expiresAt: '' } });
    await say(ORDER, 11);
    expect(sent()[1]!.text).toContain('«&lt;b&gt;A &amp; B&lt;/b&gt;»');
    engine.resolveDraft.mockResolvedValueOnce({ ok: true, created: true, item: { id: 'i', area: 'work', title: '<i>x</i>', status: 'pending' } as Encargo });
    await tap(`e:w:${randomUUID()}`);
    expect(edits()[0]!.text).toContain('&lt;i&gt;x&lt;/i&gt;');
  });
});

describe('identidad en los botones', () => {
  it('ignora a otra persona o un grupo, y rechaza un botón sin chat', async () => {
    const { engine, tap, answers, edits, id } = await asked();
    await tap(`e:p:${id}`, { from: 7 });
    await tap(`e:p:${id}`, { chat: { id: -5, type: 'group' } });
    expect(answers()).toHaveLength(0);
    await tap(`e:p:${id}`, { chat: null });
    expect(answers()[0]!.text).toContain('no está disponible');
    expect(edits()).toHaveLength(0);
    expect(engine.resolveDraft).not.toHaveBeenCalled();
  });

  it('sin perfil verificable no toca el motor', async () => {
    const { engine, say, tap, accept, answers, id } = await asked();
    engine.draft.mockClear();
    vi.stubEnv('GOOGLE_TELEGRAM_OWNER', googleOwner({ method: 'cloudflare', email: 'otra@x.example' }));
    for (const code of ['p', 'w', 'x']) await tap(`e:${code}:${id}`);
    await say(ORDER, 11);
    expect(answers()).toHaveLength(3);
    for (const a of answers()) expect(a.text).toContain('no está disponible');
    expect(accept).toHaveBeenCalledOnce();
    for (const fn of Object.values(engine)) expect(fn).not.toHaveBeenCalled();
  });
});

describe('reentrega de Telegram', () => {
  it.each([[`${ORDER}, personal`], [ORDER]])('«%s» repetido, en paralelo y con otro bot, da un solo pedido', async (text) => {
    const mem = memoryEngine();
    const a = harness(mem.engine);
    await Promise.all([a.say(text), a.say(text)]);
    await a.say(text);
    const b = harness(mem.engine);
    await b.say(text);
    expect(mem.items.length + mem.drafts.length).toBe(1);
    await b.say(text, 11);
    expect(mem.items.length + mem.drafts.length).toBe(2);
  });

  it('de un pedido resuelto muestra su encargo; de uno cancelado o vencido no lo reabre', async () => {
    const { drafts, items, say, tap, sent, advance, id } = await asked();
    await tap(`e:w:${id}`);
    await say(ORDER);
    expect(sent()[1]!.text).toContain('Este pedido ya tiene un encargo</b> · 💼 Trabajo');
    expect(sent()[1]!.keyboard).toBeUndefined();
    await say(ORDER, 11);
    await tap(`e:x:${drafts[1]!.id}`);
    await say(ORDER, 11);
    expect(sent()[3]).toMatchObject({ text: expect.stringContaining('Pedido cancelado'), keyboard: undefined });
    await say(ORDER, 12);
    advance(DRAFT_TTL_MS);
    await say(ORDER, 12);
    expect(sent()[5]).toMatchObject({ text: expect.stringContaining('El pedido venció'), keyboard: undefined });
    expect(items).toHaveLength(1);
  });

  it('si el mensaje ya tiene encargo en otro ámbito lo dice sin crear', async () => {
    const { items, say, tap, sent, id } = await asked();
    await tap(`e:w:${id}`);
    await say(`${ORDER}, personal`);
    expect(items).toHaveLength(1);
    expect(sent()[1]!.text).toContain('no creé otro');
  });
});

describe('lo que sigue siendo captura', () => {
  it.each<[string, string, Record<string, unknown>]>([
    ['infinitivo', 'Comparar una MacBook Air hasta 2.000 dólares', {}],
    ['fecha', 'Compará una MacBook Air mañana', {}],
    ['otra marca', 'Compará una Dell hasta 2.000 dólares', {}],
    ['dos productos', 'Compará una MacBook Air con una MacBook Pro', {}],
    ['#privado', `${ORDER} #privado`, {}],
    ['prefijo de tipo', `t: ${ORDER}`, {}],
    ['reenvío', ORDER, { forward_origin: { type: 'hidden_user', sender_user_name: 'J', date: 0 } }],
    ['respuesta', ORDER, { reply_to_message: { message_id: 9, date: 0, chat: { id: 42, type: 'private' }, from: { id: 42 } } }],
    ['enlace visible', `${ORDER} https://tienda.example/x`, {}],
    ['enlace en una palabra', ORDER, { entities: [{ type: 'text_link', offset: 12, length: 7, url: 'https://tienda.example/x' }] }],
    ['adjunto', ORDER, { text: undefined, caption: ORDER, photo: [{ file_id: 'x' }] }],
  ])('%s', async (_name, text, extra) => {
    const { engine } = memoryEngine();
    const { say, accept } = harness(engine);
    await say(text, 10, extra);
    expect(accept).toHaveBeenCalledOnce();
    expect(engine.draft).not.toHaveBeenCalled();
    expect(engine.create).not.toHaveBeenCalled();
  });
});

describe('fallas de Telegram y registro', () => {
  const recorder = () => {
    const lines: string[] = [];
    return { lines, logger: pino({ level: 'trace' }, { write: (line: string) => void lines.push(line) }) };
  };

  it('ignora «message is not modified»', async () => {
    const { lines, logger } = recorder();
    const { tap, items, id } = await asked({ logger, fail: { editMessageText: 'Bad Request: message is not modified' } });
    await tap(`e:p:${id}`);
    expect(items).toHaveLength(1);
    expect(lines).toEqual([]);
  });

  it('un error al enviar, contestar o editar no registra el pedido ni repite la creación', async () => {
    const { lines, logger } = recorder();
    const fail = { sendMessage: 'Forbidden', answerCallbackQuery: 'query is too old', editMessageText: 'Bad Request' };
    const { say, tap, items, edits, id } = await asked({ logger, fail });
    await tap(`e:p:${id}`);
    await tap(`e:p:${id}`);
    await say(`${ORDER}, personal`, 11);
    expect(items).toHaveLength(2);
    expect(edits()).toHaveLength(2);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join()).toContain('GrammyError');
    expect(lines.join()).not.toMatch(/macbook/i);
  });

  it('un error del motor no registra su mensaje', async () => {
    const { lines, logger } = recorder();
    const { engine, tap, say, id } = await asked({ logger });
    engine.resolveDraft.mockRejectedValueOnce(new Error(ORDER));
    engine.draft.mockRejectedValueOnce(new Error(ORDER));
    engine.create.mockRejectedValueOnce(new Error(ORDER));
    await tap(`e:p:${id}`);
    await say(ORDER, 11);
    await say(`${ORDER}, personal`, 12);
    expect(lines).toHaveLength(3);
    expect(lines.join()).not.toMatch(/macbook/i);
  });
});
