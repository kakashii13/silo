// CLI del importador selectivo Notion → Silo (solo lectura sobre Notion, idempotente).
//
// Uso:
//   pnpm import:notion --token-stdin --tasks-db <id> --resources-db <id> --notes-db <id> \
//     [--projects-db <id>] [--areas-db <id>] [--topics-db <id>] \
//     [--default-scope work|personal] [--dry-run] [--no-embed] [--limit <n>] < token.txt
//
// El token se lee (en orden) de: --token-stdin, NOTION_TOKEN_FILE o NOTION_TOKEN. Nunca se loguea.
// Las bases también pueden venir de NOTION_TASKS_DB, NOTION_RESOURCES_DB, NOTION_NOTES_DB,
// NOTION_PROJECTS_DB, NOTION_AREAS_DB y NOTION_TOPICS_DB.
import { readFile } from 'node:fs/promises';
import { createPacedEmbedder } from '../ai/embed-paced.js';
import { createBudget } from '../ai/budget.js';
import { createAiService } from '../ai/service.js';
import { createRecorder } from '../ai/usage.js';
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { PgStore } from '../db/store.js';
import { SCOPES, type Scope } from '../domain.js';
import { createLogger } from '../logger.js';
import { createNotionClient, formatReport, importNotion, redactSecrets, type ImportDatabases } from './notion.js';

type Args = {
  tokenStdin: boolean;
  dbs: ImportDatabases;
  defaultScope: Scope;
  dryRun: boolean;
  embed: boolean;
  limit?: number;
};

const DB_FLAGS: Record<string, keyof ImportDatabases> = {
  '--tasks-db': 'tasks',
  '--resources-db': 'resources',
  '--notes-db': 'notes',
  '--projects-db': 'projects',
  '--areas-db': 'areas',
  '--topics-db': 'topics',
};

function usage(msg: string): never {
  process.stderr.write(`${msg}\n\nUso: notion-cli --token-stdin --tasks-db <id> --resources-db <id> --notes-db <id> [--projects-db <id>] [--areas-db <id>] [--topics-db <id>] [--default-scope work|personal] [--dry-run] [--no-embed] [--limit <n>]\n`);
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const env = process.env;
  const args: Args = {
    tokenStdin: false,
    dbs: {
      ...(env.NOTION_TASKS_DB ? { tasks: env.NOTION_TASKS_DB } : {}),
      ...(env.NOTION_RESOURCES_DB ? { resources: env.NOTION_RESOURCES_DB } : {}),
      ...(env.NOTION_NOTES_DB ? { notes: env.NOTION_NOTES_DB } : {}),
      ...(env.NOTION_PROJECTS_DB ? { projects: env.NOTION_PROJECTS_DB } : {}),
      ...(env.NOTION_AREAS_DB ? { areas: env.NOTION_AREAS_DB } : {}),
      ...(env.NOTION_TOPICS_DB ? { topics: env.NOTION_TOPICS_DB } : {}),
    },
    defaultScope: 'personal',
    dryRun: false,
    embed: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) usage(`Falta el valor de ${a}`);
      return v;
    };
    if (a === '--token-stdin') args.tokenStdin = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--no-embed') args.embed = false;
    else if (a === '--default-scope') {
      const v = value();
      if (!(SCOPES as readonly string[]).includes(v)) usage(`--default-scope inválido: ${v}`);
      args.defaultScope = v as Scope;
    } else if (a === '--limit') {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 0) usage('--limit debe ser un entero >= 0');
      args.limit = n;
    } else if (a in DB_FLAGS) args.dbs[DB_FLAGS[a]!] = value();
    else usage(`Argumento desconocido: ${a}`);
  }
  if (!args.dbs.tasks && !args.dbs.resources && !args.dbs.notes) usage('Indicá al menos una base: --tasks-db, --resources-db o --notes-db');
  return args;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

async function readToken(args: Args): Promise<string> {
  let token = '';
  if (args.tokenStdin) token = await readStdin();
  else if (process.env.NOTION_TOKEN_FILE) token = await readFile(process.env.NOTION_TOKEN_FILE, 'utf8');
  else token = process.env.NOTION_TOKEN ?? '';
  token = token.trim();
  if (!token) usage('No se recibió el token de Notion (--token-stdin, NOTION_TOKEN_FILE o NOTION_TOKEN)');
  return token;
}

const args = parseArgs(process.argv.slice(2));
const token = await readToken(args);
const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL, false);
const pool = createPool(config.DATABASE_URL, 2);
const store = new PgStore(pool);
const recorder = args.embed && !args.dryRun ? createRecorder(pool, () => logger.warn('No se pudo registrar el consumo de IA')) : undefined;
const budget = config.AI_MONTHLY_BUDGET_USD ? createBudget(pool, { limitUsd: config.AI_MONTHLY_BUDGET_USD }) : undefined;
const ai = recorder ? createAiService(config, logger, recorder, budget) : undefined;
const embedder = ai ? createPacedEmbedder(ai, { logger }) : undefined;
const notion = createNotionClient({ token, logger });

const started = Date.now();
try {
  logger.info(
    { dryRun: args.dryRun, embed: args.embed, limit: args.limit ?? null, databases: Object.keys(args.dbs) },
    'Iniciando importación de Notion',
  );
  const report = await importNotion(
    { store, notion, logger, ...(ai ? { ai } : {}), ...(embedder ? { embedder } : {}) },
    {
      databases: args.dbs,
      defaultScope: args.defaultScope,
      dryRun: args.dryRun,
      embed: args.embed,
      ...(args.limit !== undefined ? { limit: args.limit } : {}),
    },
  );
  process.stdout.write(`\n${formatReport(report)}\n`);
  if (embedder) process.stdout.write(`Llamadas de embeddings: ${embedder.stats.calls} · reintentos ${embedder.stats.retries} · tokens estimados ${embedder.stats.estimatedTokens}\n`);
  process.stdout.write(`Duración: ${Math.round((Date.now() - started) / 1000)} s\n`);
  if (report.errors.length > 0) process.exitCode = 1;
} catch (err) {
  process.stderr.write(`Error en la importación: ${redactSecrets(err instanceof Error ? err.message : String(err), token)}\n`);
  process.exitCode = 1;
} finally {
  await recorder?.flush();
  await budget?.flush();
  await pool.end();
}
