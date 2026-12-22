import { randomUUID } from 'node:crypto';
import { authorizeComprasIdentity, type ComprasAccessConfig } from '../compras/auth.js';
// Rutas Hono de Finanzas Personales para /api/finanzas (montadas tras auth + CSRF en src/http/api.ts).
// Aislamiento estricto: propietario único, Cache-Control no-store, rechazo de scope=work y validación Zod.
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AiService } from '../ai/service.js';
import type { Pool } from '../db/pool.js';
import type { ComprasStore } from '../compras/types.js';
import {
  buildAnonymizedFinancePrompt,
  buildFinanzasInsights,
  buildLocalFallbackAnswer,
  simulateInstallmentPurchase,
  type ComprasSummaryForAdvisor,
} from '../finanzas/advisor.js';
import { authorizeFinanzasIdentity, type FinanzasAccessConfig } from '../finanzas/auth.js';
import { FinanzasError } from '../finanzas/errors.js';
import {
  parseFinancialFile,
  type ImportParserOption,
} from '../finanzas/importers.js';
import { parseFinanzasCsv, parseIcbcText } from '../finanzas/logic.js';
import { refreshMarketQuotes } from '../finanzas/market.js';
import type { FinanzasStore, ParsedImportRow } from '../finanzas/types.js';
import type { AuthIdentity } from './auth.js';

export interface FinanzasRouteDeps {
  access: FinanzasAccessConfig;
  store?: FinanzasStore;
  ai?: AiService;
  pool?: Pool;
  comprasAccess?: ComprasAccessConfig;
  comprasStore?: ComprasStore;
  now?: () => Date;
  fetcher?: typeof fetch;
}

type Env = { Variables: { identity: AuthIdentity; canReadCompras: boolean; finanzasOwner: string } };

const MONTH_RE = /^\d{4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const accountKindSchema = z.enum(['bank', 'wallet', 'cash', 'broker', 'exchange']);
const txKindSchema = z.enum(['expense', 'income', 'transfer', 'card_payment', 'investment']);
const txStatusSchema = z.enum(['confirmed', 'pending', 'reconciled']);
const platformSchema = z.enum(['Balanz', 'Bull Market', 'Binance', 'Otro']);
const assetTypeSchema = z.enum(['cedear', 'bono', 'fci', 'accion', 'cripto', 'usd', 'plazo_fijo', 'otro']);

const overviewQuerySchema = z.object({
  month: z.string().regex(MONTH_RE).optional(),
  scope: z.enum(['personal', 'work', 'all']).optional(),
});

const txListQuerySchema = z.object({
  month: z.string().regex(MONTH_RE).optional(),
  from: z.string().regex(DATE_RE).optional(),
  to: z.string().regex(DATE_RE).optional(),
  kind: txKindSchema.optional(),
  status: txStatusSchema.optional(),
  category: z.string().trim().max(80).optional(),
  accountId: z.coerce.number().int().positive().optional(),
  cardId: z.coerce.number().int().positive().optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
  scope: z.enum(['personal', 'work', 'all']).optional(),
});

const partnerSplitSettingsSchema = z
  .object({
    enabled: z.boolean(),
    fee_pct: z.number().finite().min(0).max(100),
    share_pct: z.number().finite().min(0).max(100),
    fee_label: z.string().trim().max(80).nullable().optional(),
  })
  .strict();

const mpReserveSettingsSchema = z
  .object({
    mode: z.enum(['disabled', 'manual', 'account']),
    amount_ars: z.number().finite().min(0).max(10_000_000_000),
    account_id: z.number().int().positive().nullable(),
    include_in_available: z.boolean(),
    include_in_net_worth: z.boolean(),
    label: z.string().trim().max(80).nullable().optional(),
  })
  .strict();

const settingsPatchSchema = z
  .object({
    usd_rate: z.number().finite().positive().max(100_000_000).optional(),
    monthly_income_goal: z.number().finite().min(0).max(10_000_000_000).optional(),
    savings_goal: z.number().finite().min(0).max(10_000_000_000).optional(),
    savings_goal_min: z.number().finite().min(0).max(10_000_000_000).optional(),
    savings_goal_max: z.number().finite().min(0).max(10_000_000_000).optional(),
    rent_confirmed_only: z.boolean().optional(),
    partner_split: partnerSplitSettingsSchema.optional(),
    mp_reserve: mpReserveSettingsSchema.optional(),
  })
  .strict();

const accountCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    institution: z.string().trim().min(1).max(80),
    kind: accountKindSchema,
    currency: z.string().trim().min(1).max(12).optional(),
    initial_balance: z.number().finite().min(-10_000_000_000).max(10_000_000_000).optional(),
    active: z.boolean().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
const accountPatchSchema = accountCreateSchema.partial().strict();

const cardCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    institution: z.string().trim().min(1).max(80),
    network: z.string().trim().min(1).max(40).optional(),
    last4: z.string().trim().regex(/^\d{4}$/).nullable().optional(),
    closing_day: z.number().int().min(1).max(31).nullable().optional(),
    due_day: z.number().int().min(1).max(31).nullable().optional(),
    limit_ars: z.number().finite().min(0).max(10_000_000_000).nullable().optional(),
    limit_usd: z.number().finite().min(0).max(10_000_000_000).nullable().optional(),
    payment_account_id: z.number().int().positive().nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();
const cardPatchSchema = cardCreateSchema.partial().strict();

const txCreateSchema = z
  .object({
    kind: txKindSchema,
    occurred_at: z.string().regex(DATE_RE),
    description: z.string().trim().min(1).max(200),
    merchant: z.string().trim().max(120).nullable().optional(),
    category: z.string().trim().min(1).max(80).optional(),
    amount: z.number().finite().min(0).max(10_000_000_000),
    currency: z.string().trim().min(1).max(12).optional(),
    account_id: z.number().int().positive().nullable().optional(),
    transfer_account_id: z.number().int().positive().nullable().optional(),
    card_id: z.number().int().positive().nullable().optional(),
    installment_number: z.number().int().min(1).max(60).nullable().optional(),
    installment_total: z.number().int().min(1).max(60).nullable().optional(),
    installment_group_id: z.string().trim().max(80).nullable().optional(),
    generate_installments: z.boolean().optional(),
    status: txStatusSchema.optional(),

    source_type: z.enum(['manual', 'csv', 'card_statement', 'compras_ticket']).optional(),
    source_ref: z.string().trim().max(160).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    rent_confirmed: z.boolean().optional(),
    partner_split_applied: z.boolean().optional(),
    partner_split_fee_pct: z.number().finite().min(0).max(100).nullable().optional(),
    partner_split_share_pct: z.number().finite().min(0).max(100).nullable().optional(),
  })
  .strict();
const txPatchSchema = txCreateSchema.omit({ generate_installments: true }).partial().strict();

const importSchema = z
  .object({
    format: z.enum(['csv', 'icbc-text']).default('csv'),
    content: z.string().min(1).max(2_000_000),
    account_id: z.number().int().positive().nullable().optional(),
    card_id: z.number().int().positive().nullable().optional(),
  })
  .strict();

const syncComprasSchema = z
  .object({
    account_id: z.number().int().positive().nullable().optional(),
    card_id: z.number().int().positive().nullable().optional(),
    confirm_links: z
      .array(
        z
          .object({
            ticket_id: z.number().int().positive(),
            transaction_id: z.number().int().positive(),
          })
          .strict(),
      )
      .max(100)
      .optional(),
    force_import_ticket_ids: z.array(z.number().int().positive()).max(100).optional(),
  })
  .strict()
  .optional();

const linkTicketSchema = z
  .object({
    transaction_id: z.number().int().positive(),
    ticket_id: z.number().int().positive(),
  })
  .strict();

const recurringCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    kind: txKindSchema.optional(),
    category: z.string().trim().min(1).max(80).optional(),
    amount: z.number().finite().min(0).max(10_000_000_000),
    currency: z.string().trim().min(1).max(12).optional(),
    day_of_month: z.number().int().min(1).max(31),
    account_id: z.number().int().positive().nullable().optional(),
    card_id: z.number().int().positive().nullable().optional(),
    active: z.boolean().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
const recurringPatchSchema = recurringCreateSchema.partial().strict();

const positionCreateSchema = z
  .object({
    platform: platformSchema,
    symbol: z.string().trim().min(1).max(30),
    name: z.string().trim().min(1).max(120),
    asset_type: assetTypeSchema,
    quantity: z.number().finite().min(0).max(10_000_000_000),
    avg_cost: z.number().finite().min(0).max(10_000_000_000).optional(),
    current_price: z.number().finite().min(0).max(10_000_000_000).optional(),
    currency: z.string().trim().min(1).max(12).optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
const positionPatchSchema = positionCreateSchema.partial().strict();

const budgetUpsertSchema = z
  .object({
    category: z.string().trim().min(1).max(80),
    limit_ars: z.number().finite().min(0).max(10_000_000_000),
    active: z.boolean().optional(),
  })
  .strict();

const ruleCreateSchema = z
  .object({
    pattern: z.string().trim().min(1).max(120),
    category: z.string().trim().min(1).max(80),
    kind: txKindSchema.nullable().optional(),
    priority: z.number().int().min(0).max(10_000).optional(),
    active: z.boolean().optional(),
  })
  .strict();
const rulePatchSchema = ruleCreateSchema.partial().strict();

const ruleApplySchema = z
  .object({
    onlyUncategorized: z.boolean().optional(),
  })
  .strict()
  .optional();

const txBulkSchema = z
  .object({
    ids: z.array(z.number().int().positive()).min(1).max(500),
    category: z.string().trim().min(1).max(80).optional(),
    kind: txKindSchema.optional(),
    status: txStatusSchema.optional(),
  })
  .strict();

const simulateSchema = z
  .object({
    amount_ars: z.number().finite().positive().max(10_000_000_000),
    installments: z.number().int().min(1).max(60),
    month: z.string().regex(MONTH_RE).optional(),
  })
  .strict();

const askSchema = z
  .object({
    question: z.string().trim().min(2).max(500),
    month: z.string().regex(MONTH_RE).optional(),
  })
  .strict();

const PRIVACY_NOTE =
  'Contexto estructurado, fechado y anonimizado: sin nombres, alias, DNI, CBU/CVU, emails, cuentas ni textos libres de comercios.';

async function loadComprasSummary(
  comprasStore: ComprasStore | undefined,
  owner: string,
  now: Date,
): Promise<ComprasSummaryForAdvisor | null> {
  if (!comprasStore) return null;
  try {
    const co = await comprasStore.getOverview(owner, undefined, now);
    const budgetVal = co.list.budget?.budget ?? null;
    const listEstimated = co.list.comparison.best?.total ?? co.list.budget?.list ?? 0;
    const savingVsBaseline = co.list.comparison.savingVsCoto ?? 0;
    return {
      monthly_budget_ars: typeof budgetVal === 'number' ? budgetVal : null,
      tickets_count: co.summary.tickets,
      tickets_total_ars: co.summary.ticketsTotal,
      list_estimated_ars: listEstimated,
      saving_vs_baseline_ars: savingVsBaseline,
      categories: co.categories.slice(0, 10).map((cat) => ({ category: cat.category, count: cat.count })),
    };
  } catch {
    return null;
  }
}

function setPrivateNoCache(c: Context): void {
  c.header('Cache-Control', 'private, no-store, max-age=0');
  c.header('Pragma', 'no-cache');
  c.header('Vary', 'Cookie, Authorization, Cf-Access-Jwt-Assertion');
}

function parsePositiveId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function parseImportContent(format: 'csv' | 'icbc-text', content: string): ParsedImportRow[] {
  try {
    return format === 'csv' ? parseFinanzasCsv(content) : parseIcbcText(content);
  } catch (err) {
    throw new FinanzasError(400, err instanceof Error ? err.message : 'No se pudo parsear el contenido');
  }
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const importParserSchema = z.enum([
  'auto',
  'mercado-pago',
  'icbc-cuenta-pdf',
  'icbc-visa-pdf',
  'icbc-master-pdf',
  'balanz-pdf',
  'binance-pdf',
]);

function parseOptionalPositiveInt(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return parsePositiveId(trimmed);
}

async function parseMultipartImport(c: Context): Promise<{
  bytes: Uint8Array;
  filename: string;
  parser: ImportParserOption;
  account_id: number | null;
  card_id: number | null;
  owner_name_hint: string | null;
  update_usd_rate: boolean;
}> {
  const form = await c.req.formData().catch(() => null);
  if (!form) {
    throw new FinanzasError(400, 'Se esperaba multipart/form-data con un archivo');
  }
  const file = form.get('file');
  if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
    throw new FinanzasError(400, 'Falta el archivo en el campo "file"');
  }
  if (file.size <= 0) {
    throw new FinanzasError(400, 'El archivo está vacío');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new FinanzasError(413, 'El archivo supera el límite máximo de 10 MB');
  }

  const rawParser = form.get('parser');
  const parserCheck = importParserSchema.safeParse(typeof rawParser === 'string' && rawParser.trim() ? rawParser.trim() : 'auto');
  if (!parserCheck.success) {
    throw new FinanzasError(400, 'Formato de parser inválido');
  }

  const account_id = parseOptionalPositiveInt(form.get('account_id'));
  const card_id = parseOptionalPositiveInt(form.get('card_id'));
  const rawHint = form.get('owner_name_hint');
  const owner_name_hint = typeof rawHint === 'string' && rawHint.trim() ? rawHint.trim().slice(0, 120) : null;
  const update_usd_rate = form.get('update_usd_rate') === 'true';

  const bytes = new Uint8Array(await file.arrayBuffer());
  const filename = (typeof file.name === 'string' && file.name.trim() ? file.name.trim() : 'archivo').slice(0, 200);
  return { bytes, filename, parser: parserCheck.data, account_id, card_id, owner_name_hint, update_usd_rate };
}

export function finanzasRoutes(deps: FinanzasRouteDeps): Hono<Env> {
  const app = new Hono<Env>();

  app.onError((err, c) => {
    setPrivateNoCache(c);
    if (err instanceof FinanzasError) {
      return c.json({ error: err.message, ...(err.details !== undefined ? { details: err.details } : {}) }, err.status as 400);
    }
    return c.json({ error: 'Error interno en Finanzas' }, 500);
  });

  app.use('*', async (c, next) => {
    setPrivateNoCache(c);
    const decision = authorizeFinanzasIdentity(c.get('identity'), deps.access);
    if (!decision.ok) return c.json({ error: decision.error }, decision.status);
    if (c.req.query('scope') === 'work') {
      return c.json({ error: 'Finanzas solo está disponible en el ámbito personal' }, 403);
    }
    if (!deps.store) {
      return c.json({ error: 'Almacén de Finanzas no disponible' }, 503);
    }
    const compras = authorizeComprasIdentity(c.get('identity'), deps.comprasAccess);
    c.set('canReadCompras', compras.ok && compras.owner === decision.owner);
    c.set('finanzasOwner', decision.owner);
    await next();
  });

  // ------------------------------------------------------------------ Overview & Settings
  app.get('/', async (c) => {
    const parsed = overviewQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'Parámetros de consulta inválidos' }, 400);
    if (parsed.data.scope === 'work') return c.json({ error: 'Finanzas solo está disponible en el ámbito personal' }, 403);
    const overview = await deps.store!.getOverview(c.get('finanzasOwner'), parsed.data.month);
    return c.json(overview);
  });

  app.put('/settings', async (c) => {
    const parsed = settingsPatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Ajustes inválidos' }, 400);
    return c.json(await deps.store!.putSettings(c.get('finanzasOwner'), parsed.data));
  });

  // ------------------------------------------------------------------ Accounts
  app.post('/accounts/seed-defaults', async (c) => {
    const result = await deps.store!.seedDefaults(c.get('finanzasOwner'));
    return c.json(result, result.alreadyInitialized ? 200 : 201);
  });

  app.post('/accounts', async (c) => {
    const parsed = accountCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de cuenta inválidos' }, 400);
    return c.json(await deps.store!.createAccount(c.get('finanzasOwner'), parsed.data), 201);
  });

  app.patch('/accounts/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de cuenta inválido' }, 400);
    const parsed = accountPatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de cuenta inválidos' }, 400);
    return c.json(await deps.store!.updateAccount(c.get('finanzasOwner'), id, parsed.data));
  });

  app.delete('/accounts/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de cuenta inválido' }, 400);
    return c.json(await deps.store!.deleteAccount(c.get('finanzasOwner'), id));
  });

  // ------------------------------------------------------------------ Cards
  app.post('/cards', async (c) => {
    const parsed = cardCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de tarjeta inválidos' }, 400);
    return c.json(await deps.store!.createCard(c.get('finanzasOwner'), parsed.data), 201);
  });

  app.patch('/cards/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de tarjeta inválido' }, 400);
    const parsed = cardPatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de tarjeta inválidos' }, 400);
    return c.json(await deps.store!.updateCard(c.get('finanzasOwner'), id, parsed.data));
  });

  app.delete('/cards/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de tarjeta inválido' }, 400);
    return c.json(await deps.store!.deleteCard(c.get('finanzasOwner'), id));
  });

  // ------------------------------------------------------------------ Transactions
  app.get('/transactions', async (c) => {
    const parsed = txListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'Filtros inválidos' }, 400);
    if (parsed.data.scope === 'work') return c.json({ error: 'Finanzas solo está disponible en el ámbito personal' }, 403);
    const { scope: _scope, ...filter } = parsed.data;
    const owner = c.get('finanzasOwner');
    if (deps.store!.listTransactionsPage) {
      const page = await deps.store!.listTransactionsPage(owner, filter);
      return c.json(page);
    }
    const transactions = await deps.store!.listTransactions(owner, filter);
    const limit = Math.min(500, Math.max(1, filter.limit ?? 200));
    const offset = Math.max(0, filter.offset ?? 0);
    return c.json({
      transactions,
      total: transactions.length,
      limit,
      offset,
      has_more: false,
    });
  });

  app.post('/transactions/sync-compras', async (c) => {
    if (!c.get('canReadCompras')) return c.json({ error: 'Sin acceso a Compras' }, 403);
    const raw = await readJson(c);
    const parsed = syncComprasSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: 'Parámetros inválidos' }, 400);
    const owner = c.get('finanzasOwner');
    const now = deps.now ? deps.now() : new Date();
    let ticketsFromCompras: Array<{ id: number; store_code: string; date: string; total: number | null; lines_total: number }> | undefined;
    if (deps.comprasStore) {
      try {
        const co = await deps.comprasStore.getOverview(owner, undefined, now);
        ticketsFromCompras = co.tickets.map((t) => ({
          id: t.id,
          store_code: t.store_code,
          date: t.date,
          total: t.total,
          lines_total: t.lines_total,
        }));
      } catch {
        return c.json({ error: 'Compras no disponible' }, 503);
      }
    }
    const result = await deps.store!.syncComprasTickets(owner, {
      ...(parsed.data ?? {}),
      ...(ticketsFromCompras !== undefined ? { tickets: ticketsFromCompras } : {}),
    });
    return c.json(result);
  });

  app.post('/transactions/link-ticket', async (c) => {
    if (!c.get('canReadCompras')) return c.json({ error: 'Sin acceso a Compras' }, 403);
    const parsed = linkTicketSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de vinculación inválidos' }, 400);
    const owner = c.get('finanzasOwner');
    const updated = deps.store!.linkComprasTicket
      ? await deps.store!.linkComprasTicket(owner, parsed.data.transaction_id, parsed.data.ticket_id)
      : await deps.store!.updateTransaction(owner, parsed.data.transaction_id, {
          compras_ticket_id: parsed.data.ticket_id,
          status: 'reconciled',
        });
    return c.json({ transaction: updated });
  });

  app.post('/transactions/bulk', async (c) => {
    const parsed = txBulkSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de edición masiva inválidos' }, 400);
    const { ids, ...patch } = parsed.data;
    const result = await deps.store!.bulkUpdateTransactions(c.get('finanzasOwner'), ids, patch);
    return c.json(result);
  });

  app.post('/installments/project', async (c) => {
    const result = await deps.store!.projectInstallments(c.get('finanzasOwner'));
    return c.json(result);
  });

  app.post('/transactions', async (c) => {
    const parsed = txCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de movimiento inválidos' }, 400);
    const result = await deps.store!.createTransaction(c.get('finanzasOwner'), parsed.data);
    return c.json(result, 201);
  });

  app.patch('/transactions/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de movimiento inválido' }, 400);
    const parsed = txPatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de movimiento inválidos' }, 400);
    return c.json(await deps.store!.updateTransaction(c.get('finanzasOwner'), id, parsed.data));
  });

  app.delete('/transactions/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de movimiento inválido' }, 400);
    return c.json(await deps.store!.deleteTransaction(c.get('finanzasOwner'), id));
  });

  // ------------------------------------------------------------------ Import
  app.post('/import/preview', async (c) => {
    const parsed = importSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de importación inválidos' }, 400);
    const rows = parseImportContent(parsed.data.format, parsed.data.content);
    const items = await deps.store!.previewImport(c.get('finanzasOwner'), rows);
    return c.json({
      format: parsed.data.format,
      total: items.length,
      duplicates: items.filter((i) => i.duplicate).length,
      items,
    });
  });

  app.post('/import/commit', async (c) => {
    const parsed = importSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de importación inválidos' }, 400);
    const rows = parseImportContent(parsed.data.format, parsed.data.content);
    const result = await deps.store!.commitImport(c.get('finanzasOwner'), rows, {
      account_id: parsed.data.account_id ?? null,
      card_id: parsed.data.card_id ?? null,
    });
    return c.json(result, 201);
  });

  app.post('/import/file/preview', async (c) => {
    const input = await parseMultipartImport(c);
    let parsed;
    try {
      parsed = await parseFinancialFile(input.bytes, {
        filename: input.filename,
        parser: input.parser,
        ownerNameHint: input.owner_name_hint,
      });
    } catch (err) {
      throw new FinanzasError(400, err instanceof Error ? err.message : 'No se pudo parsear el archivo');
    }

    if (parsed.kind === 'transactions') {
      const items = await deps.store!.previewImport(c.get('finanzasOwner'), parsed.rows);
      return c.json({
        detected_format: parsed.detected_format,
        kind: 'transactions' as const,
        summary: parsed.summary,
        total: items.length,
        duplicates: items.filter((i) => i.duplicate).length,
        rows: items,
        positions: [],
        warnings: parsed.warnings,
      });
    }

    return c.json({
      detected_format: parsed.detected_format,
      kind: 'positions' as const,
      summary: parsed.summary,
      total: parsed.positions.length,
      duplicates: 0,
      rows: [],
      positions: parsed.positions,
      warnings: parsed.warnings,
    });
  });

  app.post('/import/file/commit', async (c) => {
    const input = await parseMultipartImport(c);
    let parsed;
    try {
      parsed = await parseFinancialFile(input.bytes, {
        filename: input.filename,
        parser: input.parser,
        ownerNameHint: input.owner_name_hint,
      });
    } catch (err) {
      throw new FinanzasError(400, err instanceof Error ? err.message : 'No se pudo parsear el archivo');
    }

    const owner = c.get('finanzasOwner');
    if (parsed.kind === 'transactions') {
      const result = await deps.store!.commitImport(owner, parsed.rows, {
        account_id: input.account_id,
        card_id: input.card_id,
      });
      return c.json(
        {
          detected_format: parsed.detected_format,
          kind: 'transactions' as const,
          summary: parsed.summary,
          warnings: parsed.warnings,
          ...result,
        },
        201,
      );
    }

    const result = await deps.store!.upsertPositions(owner, parsed.positions);
    let usd_rate_updated: number | null = null;
    if (input.update_usd_rate) {
      const rate = Number(parsed.summary.usd_rate);
      if (Number.isFinite(rate) && rate > 0) {
        await deps.store!.putSettings(owner, { usd_rate: rate });
        usd_rate_updated = rate;
      }
    }
    return c.json(
      {
        detected_format: parsed.detected_format,
        kind: 'positions' as const,
        summary: parsed.summary,
        warnings: parsed.warnings,
        usd_rate_updated,
        ...result,
      },
      201,
    );
  });

  // ------------------------------------------------------------------ Recurring rules
  app.post('/recurring', async (c) => {
    const parsed = recurringCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de regla recurrente inválidos' }, 400);
    return c.json(await deps.store!.createRecurring(c.get('finanzasOwner'), parsed.data), 201);
  });

  app.patch('/recurring/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID inválido' }, 400);
    const parsed = recurringPatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de regla recurrente inválidos' }, 400);
    return c.json(await deps.store!.updateRecurring(c.get('finanzasOwner'), id, parsed.data));
  });

  app.delete('/recurring/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID inválido' }, 400);
    return c.json(await deps.store!.deleteRecurring(c.get('finanzasOwner'), id));
  });

  // ------------------------------------------------------------------ Positions
  app.post('/positions', async (c) => {
    const parsed = positionCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de posición inválidos' }, 400);
    return c.json(await deps.store!.createPosition(c.get('finanzasOwner'), parsed.data), 201);
  });

  app.patch('/positions/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID inválido' }, 400);
    const parsed = positionPatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de posición inválidos' }, 400);
    return c.json(await deps.store!.updatePosition(c.get('finanzasOwner'), id, parsed.data));
  });

  app.delete('/positions/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID inválido' }, 400);
    return c.json(await deps.store!.deletePosition(c.get('finanzasOwner'), id));
  });

  // ------------------------------------------------------------------ Budgets
  app.put('/budgets', async (c) => {
    const parsed = budgetUpsertSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de presupuesto inválidos' }, 400);
    return c.json(await deps.store!.upsertBudget(c.get('finanzasOwner'), parsed.data));
  });

  app.delete('/budgets/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID inválido' }, 400);
    return c.json(await deps.store!.deleteBudget(c.get('finanzasOwner'), id));
  });

  // ------------------------------------------------------------------ Category Rules
  app.get('/rules', async (c) => {
    const rules = await deps.store!.listRules(c.get('finanzasOwner'));
    return c.json({ rules });
  });

  app.post('/rules/apply', async (c) => {
    const raw = await readJson(c);
    const parsed = ruleApplySchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: 'Parámetros inválidos' }, 400);
    const result = await deps.store!.applyRulesToExisting(c.get('finanzasOwner'), parsed.data ?? {});
    return c.json(result);
  });

  app.post('/rules', async (c) => {
    const parsed = ruleCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de regla inválidos' }, 400);
    return c.json(await deps.store!.createRule(c.get('finanzasOwner'), parsed.data), 201);
  });

  app.patch('/rules/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de regla inválido' }, 400);
    const parsed = rulePatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de regla inválidos' }, 400);
    return c.json(await deps.store!.updateRule(c.get('finanzasOwner'), id, parsed.data));
  });

  app.delete('/rules/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de regla inválido' }, 400);
    return c.json(await deps.store!.deleteRule(c.get('finanzasOwner'), id));
  });

  // ------------------------------------------------------------------ Market Quotes Refresh
  app.post('/market/refresh', async (c) => {
    const owner = c.get('finanzasOwner');
    const positions = await deps.store!.listPositions(owner);
    const result = await refreshMarketQuotes(positions, { fetcher: deps.fetcher });
    if (result.usd_rate !== null && Number.isFinite(result.usd_rate) && result.usd_rate > 0) {
      await deps.store!.putSettings(owner, { usd_rate: result.usd_rate });
    }
    for (const u of result.positions) {
      await deps.store!.updatePosition(owner, u.id, { current_price: u.new_price });
    }
    return c.json(result);
  });

  // ------------------------------------------------------------------ Inteligencia proactiva & Asistente IA
  app.get('/insights', async (c) => {
    const parsed = overviewQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'Parámetros de consulta inválidos' }, 400);
    if (parsed.data.scope === 'work') return c.json({ error: 'Finanzas solo está disponible en el ámbito personal' }, 403);
    const owner = c.get('finanzasOwner');
    const now = deps.now ? deps.now() : new Date();
    const [overview, transactions, rules, comprasSummary] = await Promise.all([
      deps.store!.getOverview(owner, parsed.data.month),
      deps.store!.listTransactions(owner, { unlimited: true }),
      deps.store!.listRules(owner),
      loadComprasSummary(c.get('canReadCompras') ? deps.comprasStore : undefined, owner, now),
    ]);
    return c.json(buildFinanzasInsights(overview, transactions, rules, comprasSummary));
  });

  app.post('/simulate', async (c) => {
    const parsed = simulateSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Parámetros de simulación inválidos' }, 400);
    const owner = c.get('finanzasOwner');
    const overview = await deps.store!.getOverview(owner, parsed.data.month);
    return c.json(simulateInstallmentPurchase(overview, parsed.data.amount_ars, parsed.data.installments));
  });

  app.post('/ask', async (c) => {
    const parsed = askSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Pregunta inválida (2 a 500 caracteres)' }, 400);
    const owner = c.get('finanzasOwner');
    const now = deps.now ? deps.now() : new Date();
    const [overview, transactions, rules, comprasSummary] = await Promise.all([
      deps.store!.getOverview(owner, parsed.data.month),
      deps.store!.listTransactions(owner, { unlimited: true }),
      deps.store!.listRules(owner),
      loadComprasSummary(c.get('canReadCompras') ? deps.comprasStore : undefined, owner, now),
    ]);
    const insights = buildFinanzasInsights(overview, transactions, rules, comprasSummary);

    if (!deps.ai) {
      return c.json({
        answer: buildLocalFallbackAnswer(overview, insights),
        provider: 'local',
        isLocal: true,
        generatedAt: now.toISOString(),
        privacyNote: PRIVACY_NOTE,
      });
    }

    const prompt = buildAnonymizedFinancePrompt(
      parsed.data.question,
      overview,
      insights,
      comprasSummary,
      now.toISOString().slice(0, 10),
    );
    try {
      const taskId = deps.pool ? randomUUID() : undefined;
      const answer = await deps.ai.answer({ ...prompt, ...(taskId ? { taskId } : {}) });
      return c.json({
        answer,
        provider: deps.ai.provider,
        isLocal: deps.ai.isLocal,
        generatedAt: now.toISOString(),
        privacyNote: PRIVACY_NOTE,
        ...(taskId ? { feedbackId: taskId } : {}),
      });
    } catch {
      return c.json({ error: 'No se pudo obtener respuesta del asistente IA' }, 502);
    }
  });

  app.all('*', (c) => c.json({ error: 'No encontrado' }, 404));

  return app;
}
