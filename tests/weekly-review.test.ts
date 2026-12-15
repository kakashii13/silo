import { Bot, type Context } from 'grammy';
import type { BotConfig } from 'grammy';
import { describe, expect, it } from 'vitest';
import { setupBot } from '../src/bot/bot.js';
import { BOT_COMMANDS, HELP_TEXT } from '../src/bot/commands.js';
import { loadConfig, type ScheduleConfig } from '../src/config.js';
import type { Item } from '../src/domain.js';
import { silentLogger } from '../src/logger.js';
import { MUTED_UNTIL_KEY } from '../src/reminders/dispatcher.js';
import { weeklyReview as weeklyReviewFromRituals } from '../src/reminders/rituals.js';
import {
  buildWeeklyReview,
  DEFAULT_WEEKLY_REVIEW_CRON,
  formatWeeklyReviewTelegram,
  WEEKLY_REVIEW_LAST_AT_KEY,
  weeklyCronOrNull,
  weeklyReview,
} from '../src/reminders/weekly.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';

const TZ = 'America/Argentina/Buenos_Aires';
const NOW = new Date('2026-12-20T21:00:00Z'); // domingo 18:00 local
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const schedule: ScheduleConfig = {
  timezone: TZ,
  workHoursStart: '08:30',
  workHoursEnd: '19:30',
  workDays: [1, 2, 3, 4, 5],
  quietHoursStart: '23:00',
  quietHoursEnd: '07:30',
};

/** Fuerza fechas en el FakeStore (que estampa updated_at con su propio reloj). */
function age(store: FakeStore, item: Item, dates: { updated?: Date; created?: Date }) {
  const i = store.items.get(item.id)!;
  if (dates.updated) i.updated_at = dates.updated;
  if (dates.created) i.created_at = dates.created;
}

async function seed() {
  const store = new FakeStore();
  const alpha = await store.createProject({ scope: 'work', name: 'Proyecto Alfa', slug: 'proyecto-alfa', aliases: [] });
  const beta = await store.createProject({ scope: 'personal', name: 'Huerta', slug: 'huerta', aliases: [] });
  const quiet = await store.createProject({ scope: 'work', name: 'Proyecto Quieto', slug: 'proyecto-quieto', aliases: [] });
  const empty = await store.createProject({ scope: 'personal', name: 'Vacío', slug: 'vacio', aliases: [] });

  const done1 = await store.insertItem({ scope: 'work', kind: 'task', status: 'done', title: 'Cerrar informe <Q4>', project_id: alpha.id });
  age(store, done1, { updated: daysAgo(1), created: daysAgo(20) });
  const done2 = await store.insertItem({ scope: 'personal', kind: 'task', status: 'done', title: 'Podar el limonero', project_id: beta.id });
  age(store, done2, { updated: daysAgo(3), created: daysAgo(30) });
  const doneOld = await store.insertItem({ scope: 'work', kind: 'task', status: 'done', title: 'Viejo cerrado', project_id: quiet.id });
  age(store, doneOld, { updated: daysAgo(40), created: daysAgo(60) });

  const overdue = await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Mandar presupuesto', project_id: alpha.id, due_at: daysAgo(2) });
  age(store, overdue, { updated: daysAgo(20), created: daysAgo(25) });
  const staleTag = await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Migración trabada', project_id: alpha.id, tags: ['Estancado'] });
  age(store, staleTag, { updated: daysAgo(2), created: daysAgo(10) });
  const staleAge = await store.insertItem({ scope: 'personal', kind: 'reminder', status: 'open', title: 'Renovar seguro', project_id: beta.id });
  age(store, staleAge, { updated: daysAgo(21), created: daysAgo(21) });
  const fresh = await store.insertItem({ scope: 'personal', kind: 'task', status: 'open', title: 'Comprar semillas', project_id: beta.id });
  age(store, fresh, { updated: daysAgo(1), created: daysAgo(1) });
  const review = await store.insertItem({ scope: 'personal', kind: 'idea', status: 'needs_review', title: 'Idea dudosa' });
  age(store, review, { updated: daysAgo(2), created: daysAgo(2) });
  const loose = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'Nota suelta' });
  age(store, loose, { updated: daysAgo(4), created: daysAgo(4) });
  const quietNote = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'Apunte viejo', project_id: quiet.id });
  age(store, quietNote, { updated: daysAgo(30), created: daysAgo(30) });
  const archived = await store.insertItem({ scope: 'work', kind: 'task', status: 'archived', title: 'Archivado', project_id: quiet.id });
  age(store, archived, { updated: daysAgo(1), created: daysAgo(1) });

  return { store, alpha, beta, quiet, empty, done1, done2, overdue, staleTag, staleAge, fresh, review, loose };
}

describe('revisión semanal · buildWeeklyReview', () => {
  it('arma resumen, listas y salud de proyectos sobre la ventana de 7 días', async () => {
    const { store, alpha, beta, quiet, empty, done1, done2, overdue, staleTag, staleAge, review, loose } = await seed();
    await store.setSetting(WEEKLY_REVIEW_LAST_AT_KEY, daysAgo(7).toISOString());
    const data = await buildWeeklyReview(store, { now: NOW, timezone: TZ });

    expect(data.period).toEqual({ since: daysAgo(7).toISOString(), until: NOW.toISOString(), days: 7 });
    expect(data.lastReviewedAt).toBe(daysAgo(7).toISOString());
    expect(data.summary).toEqual({
      doneThisWeek: 2,
      createdThisWeek: 3, // fresh, review y loose (el archivado se excluye)
      overdue: 1,
      stalled: 2,
      needsReview: 1,
      unassigned: 2,
      totalOpenTasks: 4,
    });
    expect(data.doneItems.map((i) => i.id)).toEqual([done1.id, done2.id]);
    expect(data.overdueItems.map((i) => i.id)).toEqual([overdue.id]);
    // El vencido (también viejo) no se repite en estancadas; orden: más viejo primero.
    expect(data.stalledItems.map((i) => i.id)).toEqual([staleAge.id, staleTag.id]);
    expect(data.needsReviewItems.map((i) => i.id)).toEqual([review.id]);
    expect(data.unassignedItems.map((i) => i.id).sort()).toEqual([review.id, loose.id].sort());

    const health = Object.fromEntries(data.projectHealth.map((p) => [p.slug, p]));
    expect(health['proyecto-alfa']).toMatchObject({ id: alpha.id, openTasks: 2, knowledge: 0, doneThisWeek: 1, inactiveDays: 1 });
    expect(health.huerta).toMatchObject({ id: beta.id, openTasks: 2, doneThisWeek: 1, inactiveDays: 1 });
    // El archivado no cuenta como actividad: la última edición viva es el apunte de hace 30 días.
    expect(health['proyecto-quieto']).toMatchObject({ id: quiet.id, openTasks: 0, knowledge: 1, doneThisWeek: 0, inactiveDays: 30 });
    expect(health.vacio).toMatchObject({ id: empty.id, openTasks: 0, lastActivityAt: null, inactiveDays: null });
    // Primero los que tienen tareas abiertas; después los inactivos.
    expect(data.projectHealth.slice(0, 2).map((p) => p.slug).sort()).toEqual(['huerta', 'proyecto-alfa']);
  });

  it('filtra por ámbito (ítems y proyectos) y tolera setting inválido', async () => {
    const { store } = await seed();
    await store.setSetting(WEEKLY_REVIEW_LAST_AT_KEY, 'no-es-fecha');
    const data = await buildWeeklyReview(store, { now: NOW, timezone: TZ, scope: 'personal' });
    expect(data.lastReviewedAt).toBeNull();
    expect(data.summary.doneThisWeek).toBe(1);
    expect(data.summary.overdue).toBe(0);
    expect(data.stalledItems.map((i) => i.title)).toEqual(['Renovar seguro']);
    expect(data.projectHealth.every((p) => p.scope === 'personal')).toBe(true);
    expect([...data.doneItems, ...data.stalledItems, ...data.unassignedItems].every((i) => i.scope === 'personal')).toBe(true);
  });
});

describe('revisión semanal · Telegram', () => {
  it('formatea un resumen HTML escapado y escaneable', async () => {
    const { store } = await seed();
    const data = await buildWeeklyReview(store, { now: NOW, timezone: TZ });
    const text = formatWeeklyReviewTelegram(data, TZ, NOW);
    expect(text).toContain('🗓 <b>Revisión semanal</b> — 13/12 → 20/12');
    expect(text).toContain('Cerraste <b>2</b>');
    expect(text).toContain('Cerrar informe &lt;Q4&gt;');
    expect(text).not.toContain('<Q4>');
    expect(text).toContain('⚠️ <b>Vencidas</b> (<b>1</b>)');
    expect(text).toContain('🧊 <b>Estancadas</b> (<b>2</b>)');
    expect(text).toContain('/revisar');
    expect(text).toContain('<b>2</b> sin proyecto');
    expect(text).toMatch(/Proyecto Quieto <i>\(30 días\)<\/i>/);
    expect(text).toMatch(/Vacío <i>\(sin actividad\)<\/i>/);
    expect(text).toContain('<b>Semanal</b>');
  });

  it('semana vacía: mensaje breve y positivo', async () => {
    const data = await buildWeeklyReview(new FakeStore(), { now: NOW, timezone: TZ });
    const text = formatWeeklyReviewTelegram(data, TZ, NOW);
    expect(text).toContain('Todo en orden');
    expect(text).not.toContain('Vencidas');
  });

  it('weeklyReview envía por Telegram y respeta /silencio', async () => {
    const { store } = await seed();
    const messenger = new FakeMessenger();
    const deps = { store, messenger, logger: silentLogger, schedule, chatId: 42, now: () => NOW };
    await store.setSetting(MUTED_UNTIL_KEY, new Date(NOW.getTime() + 3_600_000).toISOString());
    expect(await weeklyReview(deps)).toBe(false);
    expect(messenger.messages).toHaveLength(0);
    await store.setSetting(MUTED_UNTIL_KEY, null);
    expect(await weeklyReviewFromRituals(deps)).toBe(true);
    expect(messenger.messages).toHaveLength(1);
    expect(messenger.messages[0]).toMatchObject({ chatId: 42, edited: false });
    expect(messenger.messages[0]!.text).toContain('Revisión semanal');
  });
});

describe('revisión semanal · config y bot', () => {
  const baseEnv = { TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJ', ALLOWED_TELEGRAM_USER_ID: '42', DATABASE_URL: 'postgres://x', GEMINI_API_KEY: 'k' };

  it('WEEKLY_REVIEW_CRON: default domingos 18:00; off / vacío lo desactivan', () => {
    expect(loadConfig(baseEnv).WEEKLY_REVIEW_CRON).toBe(DEFAULT_WEEKLY_REVIEW_CRON);
    expect(DEFAULT_WEEKLY_REVIEW_CRON).toBe('0 18 * * 0');
    expect(weeklyCronOrNull(loadConfig(baseEnv).WEEKLY_REVIEW_CRON)).toBe('0 18 * * 0');
    expect(weeklyCronOrNull(loadConfig({ ...baseEnv, WEEKLY_REVIEW_CRON: 'off' }).WEEKLY_REVIEW_CRON)).toBeNull();
    expect(weeklyCronOrNull(loadConfig({ ...baseEnv, WEEKLY_REVIEW_CRON: ' OFF ' }).WEEKLY_REVIEW_CRON)).toBeNull();
    expect(weeklyCronOrNull(loadConfig({ ...baseEnv, WEEKLY_REVIEW_CRON: '' }).WEEKLY_REVIEW_CRON)).toBeNull();
    expect(weeklyCronOrNull('30 9 * * 1')).toBe('30 9 * * 1');
  });

  it('/semanal está registrado y responde con el resumen (opcionalmente por ámbito)', async () => {
    expect(BOT_COMMANDS.some((c) => c.command === 'semanal')).toBe(true);
    expect(HELP_TEXT).toContain('/semanal');

    const { store } = await seed();
    const config = loadConfig(baseEnv);
    const bot = new Bot(config.TELEGRAM_BOT_TOKEN, {
      botInfo: {
        id: 1,
        is_bot: true,
        first_name: 'Silo',
        username: 'silo_test_bot',
        can_join_groups: false,
        can_read_all_group_messages: false,
        supports_inline_queries: false,
        can_connect_to_business: false,
        has_main_web_app: false,
      } as NonNullable<BotConfig<Context>['botInfo']>,
    });
    const sent: Array<{ method: string; payload: Record<string, unknown> }> = [];
    bot.api.config.use(async (_prev, method, payload) => {
      sent.push({ method, payload: payload as Record<string, unknown> });
      return { ok: true, result: { message_id: 1, date: 0, chat: { id: 42, type: 'private' } } } as never;
    });
    setupBot(bot, {
      config,
      store,
      ai: new FakeAi(),
      messenger: new FakeMessenger(),
      logger: silentLogger,
      ingestor: () => {
        throw new Error('no se usa');
      },
      now: () => NOW,
    });
    const update = (text: string, id: number) => ({
      update_id: id,
      message: {
        message_id: id,
        date: Math.floor(NOW.getTime() / 1000),
        chat: { id: 42, type: 'private' as const, first_name: 'Dueño' },
        from: { id: 42, is_bot: false, first_name: 'Dueño' },
        text,
        entities: [{ type: 'bot_command' as const, offset: 0, length: 8 }],
      },
    });
    await bot.handleUpdate(update('/semanal', 1));
    await bot.handleUpdate(update('/semanal personal', 2));
    const replies = sent.filter((c) => c.method === 'sendMessage');
    expect(replies).toHaveLength(2);
    expect(replies[0]!.payload.parse_mode).toBe('HTML');
    expect(String(replies[0]!.payload.text)).toContain('Cerraste <b>2</b>');
    expect(String(replies[1]!.payload.text)).toContain('Cerraste <b>1</b>');
    expect(String(replies[1]!.payload.text)).not.toContain('Mandar presupuesto');
  });
});
