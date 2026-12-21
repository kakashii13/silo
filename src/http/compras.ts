// Rutas Hono de Compras para /api/compras (montadas tras auth + CSRF en src/http/api.ts).
// Paridad funcional completa con Nutrify: sin modo solo lectura, manteniendo autorización estricta,
// rechazo de scope=work, aislamiento por owner y validación Zod. Sin compras ni pagos automáticos.
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authorizeComprasIdentity, type ComprasAccessConfig } from '../compras/auth.js';
import { ComprasError } from '../compras/errors.js';
import { parseComprasCsv, parseCotoText, verifyTicket, type ParsedTicket } from '../compras/importers/tickets.js';
import { RuleError } from '../compras/lib/rules.js';
import { FAMILIES } from '../compras/lib/taxonomy.js';
import { defaultSources, describeSources, SourceError, type Fetcher, type PriceSource } from '../compras/sources/index.js';
import type { ComprasStore } from '../compras/types.js';
import type { AuthIdentity } from './auth.js';

export interface ComprasRouteDeps {
  access: ComprasAccessConfig;
  store?: ComprasStore;
  sources?: PriceSource[];
  fetcher?: Fetcher;
  now?: () => Date;
}

type Env = { Variables: { identity: AuthIdentity; comprasOwner: string } };

const scopeSchema = z.enum(['personal', 'work', 'all']).optional();

const overviewQuerySchema = z.object({
  scope: scopeSchema,
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  store: z.string().trim().max(30).optional(),
});

const baseQuerySchema = z.object({
  scope: scopeSchema,
});

const alternativesQuerySchema = z.object({
  scope: scopeSchema,
  qty: z.coerce.number().positive().max(10_000).optional(),
});

const settingsPatchSchema = z
  .object({
    budget: z.number().finite().min(0).max(100_000_000).optional(),
    weeks_per_month: z.number().finite().min(1).max(6).optional(),
    chicken_week: z.number().finite().min(0).max(10_000_000).optional(),
    chicken_kg_week: z.number().finite().min(0).max(1_000).optional(),
    veg_week: z.number().finite().min(0).max(10_000_000).optional(),
    eggs_week: z.number().finite().min(0).max(10_000_000).optional(),
    reserve: z.number().finite().min(0).max(10_000_000).optional(),
  })
  .catchall(z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]));

const storePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    shipping: z.number().finite().min(0).max(1_000_000).optional(),
    min_order: z.number().finite().min(0).max(10_000_000).optional(),
    active: z.boolean().optional(),
    shipping_known: z.boolean().optional(),
  })
  .strict();

const sizeUnitSchema = z.enum(['g', 'ml', 'u']).nullable().optional();

const createProductSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    category: z.string().trim().min(1).max(80).optional(),
    size_value: z.number().finite().positive().max(100_000).nullable().optional(),
    size_unit: sizeUnitSchema,
    weighted: z.boolean().optional(),
    store_lock: z.string().trim().max(30).nullable().optional(),
    brand_lock: z.boolean().optional(),
    notes: z.string().trim().max(1_000).nullable().optional(),
    brand: z.string().trim().max(100).nullable().optional(),
    family: z.string().trim().max(80).nullable().optional(),
    ean: z.string().trim().max(20).nullable().optional(),
  })
  .strict();

const updateProductSchema = createProductSchema.partial().strict();

const stockSchema = z
  .object({
    qty: z.number().finite().min(0).max(10_000).optional(),
    target: z.number().finite().min(0).max(10_000).optional(),
  })
  .strict();

const addPriceSchema = z
  .object({
    product_id: z.number().int().positive(),
    store_code: z.string().trim().min(1).max(30),
    price: z.number().finite().positive().max(100_000_000),
    pack_value: z.number().finite().positive().max(100_000).nullable().optional(),
    pack_unit: z.string().trim().max(20).nullable().optional(),
    pack_count: z.number().finite().positive().max(1_000).optional(),
    same_brand: z.boolean().optional(),
    observed_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    note: z.string().trim().max(500).nullable().optional(),
    url: z.string().trim().max(1_000).nullable().optional(),
    title: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const refreshQuotesSchema = z
  .object({
    force: z.boolean().optional(),
  })
  .strict();

const listAddSchema = z
  .object({
    product_id: z.number().int().positive(),
    qty: z.number().finite().min(0).max(10_000).optional(),
    store_override: z.string().trim().max(30).nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const listPatchSchema = z
  .object({
    qty: z.number().finite().min(0).max(10_000).optional(),
    store_override: z.string().trim().max(30).nullable().optional(),
    checked: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const listClearSchema = z
  .object({
    onlyChecked: z.boolean().optional(),
  })
  .strict();

const substituteSchema = z
  .object({
    product_id: z.number().int().positive().optional(),
    candidate_id: z.number().int().positive().optional(),
  })
  .strict();

const declaredSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  subtotal: z.union([z.number().finite(), z.string()]).nullable().optional(),
  discount: z.union([z.number().finite(), z.string()]).nullable().optional(),
  shipping: z.union([z.number().finite(), z.string()]).nullable().optional(),
  total: z.union([z.number().finite(), z.string()]).nullable().optional(),
});

const ticketImportSchema = z.object({
  format: z.enum(['coto-text', 'csv']).default('coto-text'),
  content: z.string().min(1).max(2_000_000),
  store: z.string().trim().max(30).optional(),
  declared: z.union([declaredSchema, z.array(declaredSchema)]).optional(),
  force: z.boolean().optional(),
});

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

function isWorkScope(c: Context): boolean {
  return c.req.query('scope') === 'work';
}

function parseImportTickets(body: z.infer<typeof ticketImportSchema>): ParsedTicket[] {
  let tickets: ParsedTicket[];
  try {
    tickets = body.format === 'coto-text' ? [parseCotoText(body.content)] : parseComprasCsv(body.content);
  } catch (err) {
    throw new ComprasError(400, err instanceof Error ? err.message : 'No se pudo parsear el ticket');
  }
  return tickets.map((t, i) => {
    const d = body.declared ? (Array.isArray(body.declared) ? body.declared[i] : body.declared) : undefined;
    const out: ParsedTicket = { ...t, store: body.store?.trim().toUpperCase() || t.store };
    if (d) {
      if (d.date) out.date = d.date;
      if (d.subtotal !== undefined && d.subtotal !== '' && d.subtotal !== null) out.subtotal = Number(d.subtotal);
      if (d.discount !== undefined && d.discount !== '' && d.discount !== null) out.discount = Number(d.discount);
      if (d.shipping !== undefined && d.shipping !== '' && d.shipping !== null) out.shipping = Number(d.shipping);
      if (d.total !== undefined && d.total !== '' && d.total !== null) out.total = Number(d.total);
    }
    return out;
  });
}

function mapError(c: Context, err: unknown) {
  if (err instanceof ComprasError) {
    return c.json({ error: err.message, ...(err.details !== undefined ? { details: err.details } : {}) }, err.status as 400);
  }
  if (err instanceof RuleError) {
    return c.json({ error: err.message }, 422);
  }
  if (err instanceof SourceError) {
    return c.json({ error: err.message, code: err.code }, 502);
  }
  throw err;
}

export function comprasRoutes(deps: ComprasRouteDeps): Hono<Env> {
  const app = new Hono<Env>();
  const sources = deps.sources ?? defaultSources();
  const quoteCtx = (force = false) => ({
    sources,
    ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
    force,
    now: deps.now?.() ?? new Date(),
  });

  app.onError((err, c) => {
    setPrivateNoCache(c);
    if (err instanceof ComprasError || err instanceof RuleError || err instanceof SourceError) {
      return mapError(c, err);
    }
    return c.json({ error: 'Error interno en Compras' }, 500);
  });

  app.use('*', async (c, next) => {
    setPrivateNoCache(c);
    const decision = authorizeComprasIdentity(c.get('identity'), deps.access);
    if (!decision.ok) return c.json({ error: decision.error }, decision.status);
    if (isWorkScope(c)) {
      return c.json({ error: 'Compras solo está disponible en el ámbito personal' }, 403);
    }
    if (!deps.store) {
      return c.json({ error: 'Almacén de Compras no disponible' }, 503);
    }
    c.set('comprasOwner', decision.owner);
    await next();
  });

  // ------------------------------------------------------------------ Overview
  app.get('/', async (c) => {
    const parsed = overviewQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'Parámetros de consulta inválidos' }, 400);
    if (parsed.data.scope === 'work') return c.json({ error: 'Compras solo está disponible en el ámbito personal' }, 403);

    const overview = await deps.store!.getOverview(
      c.get('comprasOwner'),
      {
        ...(parsed.data.q ? { q: parsed.data.q } : {}),
        ...(parsed.data.category ? { category: parsed.data.category } : {}),
        ...(parsed.data.store ? { store: parsed.data.store } : {}),
      },
      deps.now?.() ?? new Date(),
    );
    return c.json(overview);
  });

  // ------------------------------------------------------------------ Meta: fuentes y familias
  app.get('/sources', (c) => c.json(describeSources(sources)));
  app.get('/families', (c) => c.json(FAMILIES.map((f) => ({ key: f.key, label: f.label }))));

  // ------------------------------------------------------------------ Settings y comercios
  app.get('/settings', async (c) => {
    return c.json(await deps.store!.getSettings(c.get('comprasOwner')));
  });

  app.put('/settings', async (c) => {
    const parsed = settingsPatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Ajustes inválidos' }, 400);
    return c.json(await deps.store!.putSettings(c.get('comprasOwner'), parsed.data));
  });

  app.patch('/stores/:code', async (c) => {
    const code = c.req.param('code').trim().toUpperCase();
    if (!/^[A-Z0-9_]{1,30}$/.test(code)) return c.json({ error: 'Código de comercio inválido' }, 400);
    const parsed = storePatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de comercio inválidos' }, 400);
    return c.json(await deps.store!.updateStore(c.get('comprasOwner'), code, parsed.data));
  });

  // ------------------------------------------------------------------ Productos y stock
  app.post('/products', async (c) => {
    const parsed = createProductSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de producto inválidos' }, 400);
    const product = await deps.store!.createProduct(c.get('comprasOwner'), parsed.data, deps.now?.() ?? new Date());
    return c.json(product, 201);
  });

  app.get('/products/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de producto inválido' }, 400);
    const product = await deps.store!.getProduct(c.get('comprasOwner'), id, deps.now?.() ?? new Date());
    if (!product) return c.json({ error: 'Producto no encontrado' }, 404);
    return c.json(product);
  });

  app.patch('/products/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de producto inválido' }, 400);
    const parsed = updateProductSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de producto inválidos' }, 400);
    return c.json(await deps.store!.updateProduct(c.get('comprasOwner'), id, parsed.data, deps.now?.() ?? new Date()));
  });

  app.put('/products/:id/stock', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de producto inválido' }, 400);
    const parsed = stockSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de stock inválidos' }, 400);
    return c.json(await deps.store!.setStock(c.get('comprasOwner'), id, parsed.data));
  });

  app.get('/stock', async (c) => {
    return c.json({ items: await deps.store!.getStockView(c.get('comprasOwner')) });
  });

  // ------------------------------------------------------------------ Precios manuales
  app.post('/prices', async (c) => {
    const parsed = addPriceSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de precio inválidos' }, 400);
    const price = await deps.store!.addPrice(c.get('comprasOwner'), parsed.data, deps.now?.() ?? new Date());
    return c.json(price, 201);
  });

  app.delete('/prices/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de precio inválido' }, 400);
    return c.json(await deps.store!.deletePrice(c.get('comprasOwner'), id));
  });

  // ------------------------------------------------------------------ Cotizaciones y alternativas
  app.get('/products/:id/quotes', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de producto inválido' }, 400);
    return c.json(await deps.store!.getQuotes(c.get('comprasOwner'), id, deps.now?.() ?? new Date()));
  });

  app.post('/products/:id/quotes/refresh', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de producto inválido' }, 400);
    const raw = await readJson(c);
    const parsed = refreshQuotesSchema.safeParse(raw ?? {});
    if (!parsed.success) return c.json({ error: 'Parámetros inválidos' }, 400);
    return c.json(await deps.store!.refreshQuotes(c.get('comprasOwner'), id, quoteCtx(Boolean(parsed.data.force))));
  });

  app.get('/products/:id/alternatives', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de producto inválido' }, 400);
    const qParsed = alternativesQuerySchema.safeParse(c.req.query());
    if (!qParsed.success) return c.json({ error: 'Parámetros inválidos' }, 400);
    return c.json(
      await deps.store!.alternatives(c.get('comprasOwner'), id, {
        ...(qParsed.data.qty !== undefined ? { qty: qParsed.data.qty } : {}),
        now: deps.now?.() ?? new Date(),
      }),
    );
  });

  app.post('/products/:id/alternatives/search', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de producto inválido' }, 400);
    return c.json(await deps.store!.searchAlternatives(c.get('comprasOwner'), id, quoteCtx(true)));
  });

  app.post('/quotes/candidates/:id/confirm', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de candidato inválido' }, 400);
    return c.json(await deps.store!.confirmCandidate(c.get('comprasOwner'), id, deps.now?.() ?? new Date()));
  });

  app.post('/quotes/candidates/:id/reject', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de candidato inválido' }, 400);
    return c.json(await deps.store!.rejectCandidate(c.get('comprasOwner'), id, deps.now?.() ?? new Date()));
  });

  // ------------------------------------------------------------------ Lista de compras
  app.post('/list', async (c) => {
    const parsed = listAddSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de lista inválidos' }, 400);
    const item = await deps.store!.addToList(c.get('comprasOwner'), parsed.data);
    return c.json(item, 201);
  });

  app.post('/list/from-stock', async (c) => {
    return c.json(await deps.store!.fillFromStock(c.get('comprasOwner')));
  });

  app.post('/list/clear', async (c) => {
    const raw = await readJson(c);
    const parsed = listClearSchema.safeParse(raw ?? {});
    if (!parsed.success) return c.json({ error: 'Parámetros inválidos' }, 400);
    return c.json(await deps.store!.clearList(c.get('comprasOwner'), { onlyChecked: Boolean(parsed.data.onlyChecked) }));
  });

  app.patch('/list/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de ítem inválido' }, 400);
    const parsed = listPatchSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de ítem inválidos' }, 400);
    return c.json(await deps.store!.updateListItem(c.get('comprasOwner'), id, parsed.data));
  });

  app.post('/list/:id/substitute', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de ítem inválido' }, 400);
    const parsed = substituteSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de sustitución inválidos' }, 400);
    let productId = parsed.data.product_id;
    if (!productId && parsed.data.candidate_id) {
      const created = await deps.store!.candidateToProduct(c.get('comprasOwner'), parsed.data.candidate_id, deps.now?.() ?? new Date());
      productId = created.id;
    }
    if (!productId) return c.json({ error: 'Indicá product_id o candidate_id' }, 400);
    return c.json(await deps.store!.substituteListItem(c.get('comprasOwner'), id, productId));
  });

  app.post('/list/:id/revert', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de ítem inválido' }, 400);
    return c.json(await deps.store!.revertSubstitution(c.get('comprasOwner'), id));
  });

  app.delete('/list/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de ítem inválido' }, 400);
    return c.json(await deps.store!.removeListItem(c.get('comprasOwner'), id));
  });

  // ------------------------------------------------------------------ Tickets
  app.post('/tickets/preview', async (c) => {
    const parsed = ticketImportSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de ticket inválidos' }, 400);
    const tickets = parseImportTickets(parsed.data);
    return c.json(tickets.map((t) => ({ ticket: t, verification: verifyTicket(t) })));
  });

  app.post('/tickets/import', async (c) => {
    const parsed = ticketImportSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: 'Datos de ticket inválidos' }, 400);
    const tickets = parseImportTickets(parsed.data);
    const results = [];
    for (const t of tickets) {
      results.push(
        await deps.store!.importTicket(c.get('comprasOwner'), t, {
          source: parsed.data.format,
          force: Boolean(parsed.data.force),
          now: deps.now?.() ?? new Date(),
        }),
      );
    }
    return c.json(results, 201);
  });

  app.get('/tickets/:id', async (c) => {
    const qParsed = baseQuerySchema.safeParse(c.req.query());
    if (!qParsed.success) return c.json({ error: 'Parámetros de consulta inválidos' }, 400);
    if (qParsed.data.scope === 'work') return c.json({ error: 'Compras solo está disponible en el ámbito personal' }, 403);

    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de ticket inválido' }, 400);

    const ticket = await deps.store!.getTicket(c.get('comprasOwner'), id);
    if (!ticket) return c.json({ error: 'Ticket no encontrado' }, 404);
    return c.json({ ticket });
  });

  app.delete('/tickets/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: 'ID de ticket inválido' }, 400);
    return c.json(await deps.store!.deleteTicket(c.get('comprasOwner'), id));
  });

  app.all('*', (c) => c.json({ error: 'No encontrado' }, 404));

  return app;
}
