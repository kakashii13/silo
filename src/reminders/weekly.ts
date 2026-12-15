// Revisión semanal: qué se cerró, qué venció, qué quedó estancado, qué falta clasificar y la salud
// de cada proyecto. La usan el cron de pg-boss (resumen por Telegram), /semanal y la vista web #semanal.
import { escapeHtml, itemLine } from '../bot/format.js';
import type { Item, ItemListFilter, Kind, Scope, Store } from '../domain.js';
import { isMuted, nowIn } from '../time.js';
import { getMutedUntil } from './dispatcher.js';
import type { RitualDeps } from './rituals.js';

export const WEEKLY_REVIEW_LAST_AT_KEY = 'weekly_review_last_at';
export const DEFAULT_WEEKLY_REVIEW_CRON = '0 18 * * 0';

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 7;
const STALE_DAYS = 14;
const STALE_TAG = 'estancado';
const TASK_KINDS: Kind[] = ['task', 'reminder'];

export type ProjectHealth = {
  id: string;
  slug: string;
  name: string;
  scope: Scope;
  openTasks: number;
  knowledge: number;
  doneThisWeek: number;
  lastActivityAt: Date | null;
  /** Días completos desde la última edición de un ítem no archivado (null = sin ítems). */
  inactiveDays: number | null;
};

export type WeeklyReviewData = {
  period: { since: string; until: string; days: typeof WINDOW_DAYS };
  lastReviewedAt: string | null;
  summary: {
    doneThisWeek: number;
    createdThisWeek: number;
    overdue: number;
    stalled: number;
    needsReview: number;
    unassigned: number;
    totalOpenTasks: number;
  };
  doneItems: Item[];
  overdueItems: Item[];
  stalledItems: Item[];
  needsReviewItems: Item[];
  unassignedItems: Item[];
  projectHealth: ProjectHealth[];
};

/** "off", "" o espacios desactivan el cron; cualquier otro valor se usa tal cual. */
export function weeklyCronOrNull(value: string | null | undefined): string | null {
  const v = (value ?? '').trim();
  return !v || v.toLowerCase() === 'off' ? null : v;
}

export async function buildWeeklyReview(store: Store, opts: { now: Date; timezone: string; scope?: Scope }): Promise<WeeklyReviewData> {
  const { now, scope } = opts;
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);
  const staleBefore = new Date(now.getTime() - STALE_DAYS * DAY_MS);
  const base: ItemListFilter = scope ? { scope } : {};
  const openTasks: ItemListFilter = { ...base, kinds: TASK_KINDS, status: 'open' };

  const [
    lastReviewedRaw,
    doneThisWeek,
    createdThisWeek,
    doneItems,
    due,
    staleByTag,
    staleByAge,
    needsReview,
    needsReviewItems,
    unassigned,
    unassignedItems,
    totalOpenTasks,
    projects,
    counts,
    activity,
  ] = await Promise.all([
    store.getSetting<string>(WEEKLY_REVIEW_LAST_AT_KEY),
    store.countItems({ ...base, status: 'done', updatedSince: since }),
    store.countItems({ ...base, createdSince: since }),
    store.listItems({ ...base, status: 'done', updatedSince: since, sort: 'updated', limit: 30 }),
    store.listDueItems(now),
    store.listItems({ ...openTasks, tag: STALE_TAG, limit: 100 }),
    store.listItems({ ...openTasks, updatedBefore: staleBefore, limit: 100 }),
    store.countItems({ ...base, status: 'needs_review' }),
    store.listItems({ ...base, status: 'needs_review', sort: 'recent', limit: 25 }),
    store.countItems({ ...base, status: 'active', projectId: 'none' }),
    store.listItems({ ...base, status: 'active', projectId: 'none', sort: 'recent', limit: 25 }),
    store.countItems(openTasks),
    store.listProjects(true),
    store.projectItemCounts(),
    store.projectActivity(since),
  ]);

  const overdueAll = due.filter((i) => (!scope || i.scope === scope) && (i.due_at ?? i.remind_at)!.getTime() < now.getTime());
  const overdueIds = new Set(overdueAll.map((i) => i.id));
  const stalledAll: Item[] = [];
  const seen = new Set<string>();
  for (const i of [...staleByTag, ...staleByAge]) {
    if (seen.has(i.id) || overdueIds.has(i.id)) continue;
    seen.add(i.id);
    stalledAll.push(i);
  }
  stalledAll.sort((a, b) => a.updated_at.getTime() - b.updated_at.getTime());

  const activityById = new Map(activity.map((a) => [a.project_id, a]));
  const projectHealth: ProjectHealth[] = projects
    .filter((p) => !scope || p.scope === scope)
    .map((p) => {
      const c = counts[p.id];
      const a = activityById.get(p.id);
      const last = a?.last_activity_at ?? null;
      return {
        id: p.id,
        slug: p.slug,
        name: p.name,
        scope: p.scope,
        openTasks: c?.openTasks ?? 0,
        knowledge: c?.knowledge ?? 0,
        doneThisWeek: a?.done_since ?? 0,
        lastActivityAt: last,
        inactiveDays: last ? Math.max(0, Math.floor((now.getTime() - last.getTime()) / DAY_MS)) : null,
      };
    })
    .sort((a, b) => {
      const attention = (h: ProjectHealth) => (h.openTasks > 0 ? 2 : 0) + ((h.inactiveDays ?? Number.POSITIVE_INFINITY) >= STALE_DAYS ? 1 : 0);
      return (
        attention(b) - attention(a) ||
        b.openTasks - a.openTasks ||
        (b.inactiveDays ?? Number.MAX_SAFE_INTEGER) - (a.inactiveDays ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name, 'es')
      );
    });

  const lastReviewedAt = typeof lastReviewedRaw === 'string' && !Number.isNaN(Date.parse(lastReviewedRaw)) ? lastReviewedRaw : null;

  return {
    period: { since: since.toISOString(), until: now.toISOString(), days: WINDOW_DAYS },
    lastReviewedAt,
    summary: {
      doneThisWeek,
      createdThisWeek,
      overdue: overdueAll.length,
      stalled: stalledAll.length,
      needsReview,
      unassigned,
      totalOpenTasks,
    },
    doneItems,
    overdueItems: overdueAll.slice(0, 30),
    stalledItems: stalledAll.slice(0, 25),
    needsReviewItems,
    unassignedItems,
    projectHealth,
  };
}

const MAX_LINES = 5;

function section(title: string, total: number, items: Item[], timezone: string, now: Date): string[] {
  if (total === 0) return [];
  const lines = ['', `${title} (<b>${total}</b>)`, ...items.slice(0, MAX_LINES).map((i) => itemLine(i, timezone, now))];
  if (total > Math.min(items.length, MAX_LINES)) lines.push(`<i>…y ${total - Math.min(items.length, MAX_LINES)} más</i>`);
  return lines;
}

/** Resumen HTML breve y escaneable para Telegram. */
export function formatWeeklyReviewTelegram(data: WeeklyReviewData, timezone: string, now: Date): string {
  const s = data.summary;
  const from = nowIn(timezone, new Date(data.period.since)).toFormat('dd/LL');
  const to = nowIn(timezone, new Date(data.period.until)).toFormat('dd/LL');
  const lines = [
    `🗓 <b>Revisión semanal</b> — ${from} → ${to}`,
    `✅ Cerraste <b>${s.doneThisWeek}</b> · ➕ Capturaste <b>${s.createdThisWeek}</b> · 📋 Abiertas <b>${s.totalOpenTasks}</b>`,
  ];
  if (s.doneThisWeek > 0) {
    const top = data.doneItems.slice(0, 3).map((i) => escapeHtml(i.title));
    lines.push('', `🏆 <b>Logros</b>: ${top.join(' · ')}${s.doneThisWeek > top.length ? ` <i>(+${s.doneThisWeek - top.length})</i>` : ''}`);
  }
  lines.push(...section('⚠️ <b>Vencidas</b>', s.overdue, data.overdueItems, timezone, now));
  lines.push(...section('🧊 <b>Estancadas</b>', s.stalled, data.stalledItems, timezone, now));
  if (s.needsReview > 0) lines.push('', `🟡 <b>${s.needsReview}</b> para revisar → /revisar`);
  if (s.unassigned > 0) lines.push(`📥 <b>${s.unassigned}</b> sin proyecto para clasificar`);
  const quiet = data.projectHealth.filter((p) => p.inactiveDays === null || p.inactiveDays >= 14).slice(0, MAX_LINES);
  if (quiet.length) {
    lines.push('', '💤 <b>Proyectos sin movimiento</b>');
    for (const p of quiet) lines.push(`• ${escapeHtml(p.name)} <i>(${p.inactiveDays === null ? 'sin actividad' : `${p.inactiveDays} días`})</i>`);
  }
  if (s.overdue + s.stalled + s.needsReview + s.unassigned === 0) lines.push('', '✨ Todo en orden. ¡Buena semana!');
  lines.push('', 'Abrí la Web App → <b>Semanal</b> para ordenar todo en un par de minutos.');
  return lines.join('\n');
}

export async function weeklyReview(deps: RitualDeps): Promise<boolean> {
  const now = deps.now();
  if (isMuted(await getMutedUntil(deps.store), now)) return false;
  const tz = deps.schedule.timezone;
  const data = await buildWeeklyReview(deps.store, { now, timezone: tz });
  await deps.messenger.send(deps.chatId, formatWeeklyReviewTelegram(data, tz, now));
  deps.logger.info({ ...data.summary, projects: data.projectHealth.length }, 'Revisión semanal enviada');
  return true;
}
