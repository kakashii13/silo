import { z } from 'zod';
import { COMPRAS_OWNER_KEY_RE, comprasOwnerKey } from './compras/auth.js';

const timeOfDay = z
  .string()
  .regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Formato esperado HH:mm');

const boolish = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'si', 'sí'].includes(v.toLowerCase())));

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

export const configSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    // Telegram
    TELEGRAM_BOT_TOKEN: z.string().min(10, 'TELEGRAM_BOT_TOKEN es obligatorio'),
    ALLOWED_TELEGRAM_USER_ID: z.coerce.number().int().positive(),
    TELEGRAM_MODE: z.enum(['polling', 'webhook']).default('polling'),
    TELEGRAM_WEBHOOK_URL: z.preprocess(emptyToUndefined, z.url().optional()),
    TELEGRAM_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().min(8).optional()),

    // HTTP
    PORT: z.coerce.number().int().positive().default(3100),

    // Base de datos y archivos
    DATABASE_URL: z.string().min(1, 'DATABASE_URL es obligatorio'),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(5),
    DATA_DIR: z.string().default('./data'),
    MAX_FILE_MB: z.coerce.number().positive().default(20),

    // IA
    LLM_PROVIDER: z.enum(['gemini', 'ollama', 'openai-compatible']).default('gemini'),
    GEMINI_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
    GEMINI_MODEL: z.string().default('gemini-3.5-flash'),
    GEMINI_EMBEDDING_MODEL: z.string().default('gemini-embedding-001'),
    GEMINI_FALLBACK_MODELS: z
      .string()
      .default('gemini-3.5-flash-lite,gemini-3.1-flash-lite')
      .transform((s) =>
        s
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean),
      ),
    /** Límite mensual de gasto estimado en IA (mes UTC). Vacío = sin límite. */
    AI_MONTHLY_BUDGET_USD: z.preprocess(emptyToUndefined, z.coerce.number().positive().max(10_000).optional()),
    LLM_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
    OLLAMA_BASE_URL: z.string().default('http://ollama:11434/v1'),
    OLLAMA_MODEL: z.string().default('qwen2.5:3b'),
    OLLAMA_EMBEDDING_MODEL: z.string().default('nomic-embed-text'),
    OPENAI_COMPATIBLE_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
    CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.75),

    // Tiempo
    TIMEZONE: z.string().default('America/Argentina/Buenos_Aires'),
    WORK_HOURS_START: timeOfDay.default('08:30'),
    WORK_HOURS_END: timeOfDay.default('19:30'),
    WORK_DAYS: z
      .string()
      .default('1,2,3,4,5')
      .transform((s) =>
        s
          .split(',')
          .map((d) => Number(d.trim()))
          .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7),
      ),
    QUIET_HOURS_START: timeOfDay.default('23:00'),
    QUIET_HOURS_END: timeOfDay.default('07:30'),

    // Ingesta
    BURST_WINDOW_MS: z.coerce.number().int().min(0).default(8000),

    // Rituales (cron en TIMEZONE)
    MORNING_BRIEFING_CRON: z.string().default('30 8 * * *'),
    EVENING_REVIEW_CRON: z.string().default('0 19 * * *'),
    BACKUP_CRON: z.string().default('0 3 * * *'),
    /** Resumen semanal por Telegram (domingos 18:00 por defecto). 'off' o vacío lo desactiva. */
    WEEKLY_REVIEW_CRON: z.string().default('0 18 * * 0'),
    BACKUP_RETENTION_DAYS: z.coerce.number().int().positive().default(14),
    LINK_FETCH_ENABLED: boolish.default(true),

    // Web App (PWA)
    WEB_AUTH_MODE: z.enum(['off', 'token', 'cloudflare', 'none']).default('off'),
    WEB_TOKEN: z.preprocess(emptyToUndefined, z.string().min(16, 'WEB_TOKEN debe tener al menos 16 caracteres').optional()),
    CF_ACCESS_TEAM_DOMAIN: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .min(3)
        .transform((s) => s.replace(/^https?:\/\//i, '').replace(/\/+$/, '').trim())
        .optional(),
    ),
    CF_ACCESS_AUD: z.preprocess(emptyToUndefined, z.string().min(10).optional()),
    CF_ACCESS_ALLOWED_EMAILS: z
      .string()
      .default('')
      .transform((s) =>
        s
          .split(',')
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean),
      ),

    // Módulo personal Compras (apagado por defecto; exige propietario explícito)
    COMPRAS_ENABLED: boolish.default(false),
    COMPRAS_OWNER_EMAIL: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .email('COMPRAS_OWNER_EMAIL debe ser un email válido')
        .transform((s) => s.trim().toLowerCase())
        .optional(),
    ),
    COMPRAS_OWNER_KEY: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .trim()
        .regex(COMPRAS_OWNER_KEY_RE, 'COMPRAS_OWNER_KEY debe tener formato compras:v1:<64 hex minúsculas>')
        .optional(),
    ),
    COMPRAS_OWNER_ID: z.preprocess(emptyToUndefined, z.string().trim().min(3).max(120).optional()),
    COMPRAS_ALLOW_TOKEN_OWNER: boolish.default(false),

    // Módulo personal Finanzas (si se omite FINANZAS_*, hereda la configuración de COMPRAS_*)
    FINANZAS_ENABLED: z.preprocess(emptyToUndefined, boolish.optional()),
    FINANZAS_OWNER_EMAIL: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .email('FINANZAS_OWNER_EMAIL debe ser un email válido')
        .transform((s) => s.trim().toLowerCase())
        .optional(),
    ),
    FINANZAS_OWNER_KEY: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .trim()
        .regex(COMPRAS_OWNER_KEY_RE, 'FINANZAS_OWNER_KEY debe tener formato compras:v1:<64 hex minúsculas>')
        .optional(),
    ),
    FINANZAS_OWNER_ID: z.preprocess(emptyToUndefined, z.string().trim().min(3).max(120).optional()),
    FINANZAS_ALLOW_TOKEN_OWNER: z.preprocess(emptyToUndefined, boolish.optional()),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.LLM_PROVIDER === 'gemini' && !cfg.GEMINI_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['GEMINI_API_KEY'], message: 'GEMINI_API_KEY es obligatorio con LLM_PROVIDER=gemini' });
    }
    if (cfg.TELEGRAM_MODE === 'webhook' && !cfg.TELEGRAM_WEBHOOK_URL) {
      ctx.addIssue({ code: 'custom', path: ['TELEGRAM_WEBHOOK_URL'], message: 'TELEGRAM_WEBHOOK_URL es obligatorio con TELEGRAM_MODE=webhook' });
    }
    if (cfg.WORK_DAYS.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['WORK_DAYS'], message: 'WORK_DAYS debe tener al menos un día (1=lunes … 7=domingo)' });
    }
    if (cfg.WEB_AUTH_MODE === 'token' && !cfg.WEB_TOKEN) {
      ctx.addIssue({ code: 'custom', path: ['WEB_TOKEN'], message: 'WEB_TOKEN es obligatorio con WEB_AUTH_MODE=token' });
    }
    if (cfg.WEB_AUTH_MODE === 'cloudflare' && !cfg.CF_ACCESS_TEAM_DOMAIN) {
      ctx.addIssue({ code: 'custom', path: ['CF_ACCESS_TEAM_DOMAIN'], message: 'CF_ACCESS_TEAM_DOMAIN es obligatorio con WEB_AUTH_MODE=cloudflare' });
    }
    if (cfg.WEB_AUTH_MODE === 'cloudflare' && !cfg.CF_ACCESS_AUD) {
      ctx.addIssue({ code: 'custom', path: ['CF_ACCESS_AUD'], message: 'CF_ACCESS_AUD es obligatorio con WEB_AUTH_MODE=cloudflare' });
    }
    if (cfg.COMPRAS_OWNER_KEY && cfg.COMPRAS_OWNER_EMAIL && comprasOwnerKey(cfg.COMPRAS_OWNER_EMAIL) !== cfg.COMPRAS_OWNER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['COMPRAS_OWNER_KEY'],
        message: 'COMPRAS_OWNER_KEY no coincide con COMPRAS_OWNER_EMAIL',
      });
    }
    if (cfg.COMPRAS_OWNER_KEY && cfg.COMPRAS_OWNER_ID && cfg.COMPRAS_OWNER_ID !== cfg.COMPRAS_OWNER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['COMPRAS_OWNER_ID'],
        message: 'COMPRAS_OWNER_ID no puede diferir de COMPRAS_OWNER_KEY',
      });
    }
    if (cfg.COMPRAS_OWNER_KEY && cfg.COMPRAS_ALLOW_TOKEN_OWNER) {
      ctx.addIssue({
        code: 'custom',
        path: ['COMPRAS_ALLOW_TOKEN_OWNER'],
        message: 'COMPRAS_ALLOW_TOKEN_OWNER no puede habilitarse junto con COMPRAS_OWNER_KEY',
      });
    }
  });

export type Config = z.infer<typeof configSchema>;

/** Dimensión fija del vector (columna vector(768) en Postgres). */
export const EMBEDDING_DIMENSIONS = 768;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuración inválida:\n${details}`);
  }
  return parsed.data;
}

/** Subconjunto de configuración de horarios, usado por la lógica pura de agenda. */
export interface ScheduleConfig {
  timezone: string;
  workHoursStart: string;
  workHoursEnd: string;
  workDays: number[];
  quietHoursStart: string;
  quietHoursEnd: string;
}

export function scheduleConfigFrom(cfg: Config): ScheduleConfig {
  return {
    timezone: cfg.TIMEZONE,
    workHoursStart: cfg.WORK_HOURS_START,
    workHoursEnd: cfg.WORK_HOURS_END,
    workDays: cfg.WORK_DAYS,
    quietHoursStart: cfg.QUIET_HOURS_START,
    quietHoursEnd: cfg.QUIET_HOURS_END,
  };
}
