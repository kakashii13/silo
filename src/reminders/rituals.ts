import { randomUUID } from "node:crypto";
import { chmod, mkdir, rename, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { itemLine } from '../bot/format.js';
import type { ScheduleConfig } from '../config.js';
import type { Item, Store } from '../domain.js';
import type { Messenger } from '../messenger.js';
import { endOfDay, isMuted, isWorkDay, nowIn, startOfDay, weekdayEs } from '../time.js';
import { getMutedUntil } from './dispatcher.js';

export { weeklyReview } from './weekly.js';

export interface RitualDeps {
  store: Store;
  messenger: Messenger;
  logger: Logger;
  schedule: ScheduleConfig;
  chatId: number;
  now: () => Date;
}

export function splitByScope(items: Item[]): { work: Item[]; personal: Item[] } {
  return { work: items.filter((i) => i.scope === 'work'), personal: items.filter((i) => i.scope === 'personal') };
}

/** Texto del briefing / de /hoy: vencidos + hoy, separado Trabajo / Personal. */
export function buildAgendaText(opts: {
  title: string;
  items: Item[];
  includeWork: boolean;
  reviewCount: number;
  timezone: string;
  now: Date;
}): string {
  const { work, personal } = splitByScope(opts.items);
  const lines = [opts.title];
  if (opts.includeWork) {
    lines.push('', '💼 <b>Trabajo</b>');
    lines.push(...(work.length ? work.slice(0, 15).map((i) => itemLine(i, opts.timezone, opts.now)) : ['<i>Nada agendado</i>']));
  }
  lines.push('', '🏠 <b>Personal</b>');
  lines.push(...(personal.length ? personal.slice(0, 15).map((i) => itemLine(i, opts.timezone, opts.now)) : ['<i>Nada agendado</i>']));
  if (opts.reviewCount > 0) lines.push('', `🟡 ${opts.reviewCount} para revisar → /revisar`);
  return lines.join('\n');
}

export async function morningBriefing(deps: RitualDeps): Promise<boolean> {
  const now = deps.now();
  if (isMuted(await getMutedUntil(deps.store), now)) return false;
  const tz = deps.schedule.timezone;
  const items = await deps.store.listDueItems(endOfDay(now, tz));
  const reviewCount = await deps.store.countNeedsReview();
  const dt = nowIn(tz, now);
  const text = buildAgendaText({
    title: `☀️ <b>Buen día</b> — ${weekdayEs(dt)} ${dt.toFormat('dd/LL')}`,
    items,
    includeWork: isWorkDay(now, deps.schedule),
    reviewCount,
    timezone: tz,
    now,
  });
  await deps.messenger.send(deps.chatId, text);
  deps.logger.info({ items: items.length, reviewCount }, 'Briefing matutino enviado');
  return true;
}

/** Cierre nocturno: sólo escribe si quedaron ítems para revisar capturados hoy. */
export async function eveningReview(deps: RitualDeps): Promise<boolean> {
  const now = deps.now();
  if (isMuted(await getMutedUntil(deps.store), now)) return false;
  const count = await deps.store.countNeedsReview(startOfDay(now, deps.schedule.timezone));
  if (count === 0) return false;
  await deps.messenger.send(
    deps.chatId,
    `🌙 Cierre del día: quedaron <b>${count}</b> ${count === 1 ? 'captura' : 'capturas'} de hoy para revisar. Tocá /revisar y lo resolvés en un minuto.`,
  );
  deps.logger.info({ count }, 'Cierre nocturno enviado');
  return true;
}

export function backupFilename(date: Date, tz: string): string {
  return `silo-${nowIn(tz, date).toFormat('yyyy-LL-dd')}.json`;
}

/** Devuelve los archivos de backup a borrar, conservando los `keep` más recientes. */
export function backupsToPrune(files: string[], keep: number): string[] {
  const backups = files.filter((f) => /^silo-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  return backups.slice(0, Math.max(0, backups.length - keep));
}

export async function runBackup(deps: { store: Store; logger: Logger; dataDir: string; timezone: string; retentionDays: number; now: () => Date }): Promise<string> {
  const dir = join(deps.dataDir, 'backups');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const data = await deps.store.exportAll();
  const file = join(dir, backupFilename(deps.now(), deps.timezone));
  const temp = join(dir, randomUUID() + '.tmp');
  try {
    await writeFile(temp, JSON.stringify({ exported_at: deps.now().toISOString(), version: 1, ...data }, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
  for (const old of backupsToPrune(await readdir(dir), deps.retentionDays)) {
    await unlink(join(dir, old)).catch(() => undefined);
  }
  deps.logger.info({ file }, 'Backup diario generado');
  return file;
}
