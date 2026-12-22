import { readdir, statfs, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from '../db/pool.js';
import { MAX_REMINDER_ATTEMPTS, REMINDER_DISPATCH_STATE_KEY, type Store } from '../domain.js';
import { budgetReport } from '../ai/budget.js';
import { taskReport } from '../ai/report.js';
import { usageReport } from '../ai/usage.js';
import { googleOwner, linkedAccounts } from './google.js';
import type { AuthIdentity } from './auth.js';

async function optional<T>(run: () => Promise<T>) {
  try { return await run(); } catch { return null; }
}

async function cpu() {
  const start = performance.now();
  const before = process.cpuUsage();
  await delay(250);
  const {user, system} = process.cpuUsage(before);
  return Math.round((user + system) / (performance.now() - start)) / 10;
}

async function backups(root: string, retentionDays: number) {
  const dir = join(root,'backups');
  const files = (await readdir(dir)).filter(f => /^silo-\d{4}-\d{2}-\d{2}\.json$/.test(f));
  const stats = (await Promise.all(files.map(f => lstat(join(dir,f))))).filter(s=>s.isFile());
  return {count:stats.length, latest:stats.length ? new Date(Math.max(...stats.map(s=>s.mtimeMs))).toISOString() : null,
    bytes:stats.reduce((n,s)=>n+s.size,0), retentionDays};
}

type Brief = {kind: string; due: string; attempts: number; failed?:boolean; cancelled?:boolean; done?:boolean};
export async function systemReport(pool: Pool, store: Store, identity: AuthIdentity, config: {
  root: string; retentionDays: number; healthy: () => Promise<boolean>; telegram: boolean; budgetUsd?: number | undefined;
}) {
  const owner = googleOwner(identity);
  const [cpuPercent,disk,dbBytes,queue,google,backupStats,ai,aiTasks,aiBudget,jobs,briefs,reminders] = await Promise.all([
    optional(cpu),
    optional(async () => {
      const fs = await statfs(config.root);
      return {total:fs.blocks*fs.bsize,free:fs.bavail*fs.bsize};
    }),
    optional(async () => Number((await pool.query('SELECT pg_database_size(current_database()) AS size')).rows[0].size)),
    optional(config.healthy),
    optional(async () => (await linkedAccounts(store,owner)).map(({scope,services,calendarWrite,gmailWrite}) =>
      ({scope,services,calendarWrite:!!calendarWrite,gmailWrite:!!gmailWrite}))),
    optional(()=>backups(config.root,config.retentionDays)),
    optional(()=>usageReport(pool)),
    optional(()=>taskReport(pool)),
    optional(()=>budgetReport(pool,config.budgetUsd)),
    optional(async () => (await pool.query(`WITH recent AS (
      SELECT DISTINCT ON (name) name, state, created_on FROM pgboss.job ORDER BY name,created_on DESC
    ), failures AS (
      SELECT name,state,created_on FROM pgboss.job WHERE state='failed' ORDER BY created_on DESC LIMIT 8
    ) SELECT name,state,created_on AS "at" FROM recent UNION SELECT * FROM failures ORDER BY "at" DESC LIMIT 16`)).rows),
    optional(async () => {
      if (owner !== process.env.GOOGLE_TELEGRAM_OWNER) return [];
      const state = await store.getSetting<{items?:Record<string,Brief>}>('brief-delivery:'+owner);
      return Object.values(state?.items ?? {}).sort((a,b)=>Date.parse(b.due)-Date.parse(a.due)).slice(0,12)
        .map(r=>({kind:r.kind, at:r.due, attempts:r.attempts,
          state:r.cancelled?'cancelled':r.failed?'failed':r.done?'sent':'pending'}));
    }),
    optional(async () => (await pool.query(`WITH summary AS (
      SELECT status, attempts >= $1 OR COALESCE((s.value->'reminders'->(r.id::text)->>'permanentFailure')::boolean,false) AS failed
      FROM reminders r LEFT JOIN settings s ON s.key=$2 WHERE status IN ('scheduled','snoozed','sent')
    ) SELECT count(*) FILTER (WHERE status!='sent' AND NOT failed)::float8 AS pending,
      count(*) FILTER (WHERE status='sent')::float8 AS sent,
      count(*) FILTER (WHERE status!='sent' AND failed)::float8 AS failed FROM summary`,
      [MAX_REMINDER_ATTEMPTS,REMINDER_DISPATCH_STATE_KEY])).rows[0]),
  ]);
  return {at:new Date().toISOString(), uptimeSec:Math.floor(process.uptime()),cpuPercent,rssBytes:process.memoryUsage().rss,
    disk,dbBytes,queue:queue ?? false,telegram:config.telegram,google,backups:backupStats,ai,aiTasks,aiBudget,jobs,briefs,reminders};
}
