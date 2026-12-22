// Rutas de /api/encargos (montadas tras auth + CSRF en src/http/api.ts).
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { OriginConflictError, type EncargoEngine } from '../encargos/engine.js';
import type { Access, EncargoAction } from '../encargos/store.js';
import type { AuthIdentity } from './auth.js';
import { googleOwner } from './google.js';

type Env = { Variables: { identity: AuthIdentity } };

const idSchema = z.uuid();
const areaSchema = z.enum(['personal', 'work']);
// PostgreSQL no admite el carácter nulo en texto.
const text = (max: number) => z.string().trim().min(1).max(max).refine((v) => !v.includes('\0'), 'Texto inválido');
const constraintsSchema = z
  .object({
    maxPrice: z.number().finite().positive().max(1_000_000_000_000).optional(),
    currency: z.enum(['ARS', 'USD']).optional(),
    required: z
      .record(text(40), text(80))
      .refine((r) => Object.keys(r).length <= 20, 'Demasiadas características')
      .optional(),
  })
  .strict();
const goalSchema = text(2_000);
const createSchema = z
  .object({
    goal: goalSchema,
    constraints: constraintsSchema.default({}),
    // Identifica el envío del formulario: repetirlo devuelve el mismo encargo. Un UUID vale igual en mayúsculas.
    requestId: z.uuid().toLowerCase().optional(),
  })
  .strict();
const revision = z.number().int().positive().max(2_147_483_647);
const plain = z.object({ revision }).strict();
const answerSchema = z.object({ revision, answer: text(1_000) }).strict();
const editSchema = z
  .object({ revision, goal: goalSchema.optional(), constraints: constraintsSchema.optional() })
  .strict()
  .refine((b) => b.goal !== undefined || b.constraints !== undefined, 'No hay cambios');

const ERRORS = {
  not_found: [404, 'No encontrado'],
  stale: [409, 'El encargo cambió. Actualizá y volvé a intentar'],
  invalid_state: [409, 'El encargo ya no admite esa acción'],
} as const;

export function encargosRoutes(engine: EncargoEngine | undefined): Hono<Env> {
  const app = new Hono<Env>();
  const invalid = (c: Context, details?: unknown) => c.json({ error: 'Datos inválidos', ...(details ? { details } : {}) }, 400);
  const body = (c: Context): Promise<unknown> => c.req.json().catch(() => undefined);
  /** El ámbito es obligatorio: sin él no se elige uno por defecto. */
  const accessOf = (c: Context<Env>): Access | null => {
    const area = areaSchema.safeParse(c.req.query('scope'));
    return area.success ? { owner: googleOwner(c.get('identity')), area: area.data } : null;
  };

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    if (!engine) return c.json({ error: 'Encargos no disponibles' }, 503);
    await next();
  });

  app.get('/', async (c) => {
    const access = accessOf(c);
    if (!access) return c.json({ error: 'Ámbito inválido' }, 400);
    return c.json({ items: await engine!.list(access) });
  });

  app.post('/', async (c) => {
    const access = accessOf(c);
    if (!access) return c.json({ error: 'Ámbito inválido' }, 400);
    const parsed = createSchema.safeParse(await body(c));
    if (!parsed.success) return invalid(c, z.flattenError(parsed.error).fieldErrors);
    const { requestId, ...input } = parsed.data;
    try {
      const item = await engine!.create(access, { ...input, ...(requestId ? { origin: { channel: 'web', key: requestId } } : {}) });
      return c.json({ item }, 201);
    } catch (err) {
      if (!(err instanceof OriginConflictError)) throw err;
      return c.json({ error: 'No se pudo crear el encargo. Volvé a cargar el formulario' }, 409);
    }
  });

  app.get('/:id', async (c) => {
    const access = accessOf(c);
    if (!access) return c.json({ error: 'Ámbito inválido' }, 400);
    const id = idSchema.safeParse(c.req.param('id'));
    const item = id.success ? await engine!.get(id.data, access) : null;
    return item ? c.json({ item }) : c.json({ error: 'No encontrado' }, 404);
  });

  const action = <T extends { revision: number }>(name: EncargoAction['type'], schema: z.ZodType<T>, build: (data: T) => EncargoAction) =>
    app.post(`/:id/${name}`, async (c) => {
      const access = accessOf(c);
      if (!access) return c.json({ error: 'Ámbito inválido' }, 400);
      const id = idSchema.safeParse(c.req.param('id'));
      if (!id.success) return c.json({ error: 'No encontrado' }, 404);
      const parsed = schema.safeParse(await body(c));
      if (!parsed.success) return invalid(c, z.flattenError(parsed.error).fieldErrors);
      const res = await engine!.mutate(id.data, access, parsed.data.revision, build(parsed.data));
      if (res.ok) return c.json({ item: res.item });
      const [status, error] = ERRORS[res.error];
      return c.json({ error }, status);
    });

  action('cancel', plain, () => ({ type: 'cancel' }));
  action('retry', plain, () => ({ type: 'retry' }));
  action('answer', answerSchema, ({ answer }) => ({ type: 'answer', answer }));
  action('edit', editSchema, ({ goal, constraints }) => ({ type: 'edit', goal, constraints }));

  return app;
}
