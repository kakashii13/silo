// Persistencia de encargos. PostgreSQL es la única fuente de verdad: estado, pasos y reserva viven acá.
import { randomUUID } from 'node:crypto';
import { withTransaction, type Pool, type PoolClient } from '../db/pool.js';
import {
  DRAFT_TTL_MS,
  type CompareConstraints,
  type CompareResult,
  type DiscardDraftResult,
  type DraftResult,
  type Encargo,
  type EncargoArea,
  type EncargoEvent,
  type EncargoEventType,
  type EncargoExecutor,
  type EncargoKind,
  type EncargoOrigin,
  type EncargoStatus,
  type EncargoStep,
  type EncargoSummary,
  type ResolveDraftResult,
} from './types.js';

/** Caídas seguidas sin avanzar antes de dar el encargo por fallido. */
export const MAX_CRASHES = 3;
const LIST_LIMIT = 100;
const EVENT_LIMIT = 200;
const TEXT_LIMIT = 500;
/** Borradores vencidos que limpia cada pasada. */
export const PURGE_LIMIT = 100;

export type StepPlan = readonly { key: string; title: string }[];
export type Access = { owner: string; area: EncargoArea };
export type EncargoAction =
  | { type: 'cancel' }
  | { type: 'retry' }
  | { type: 'answer'; answer: string }
  | { type: 'edit'; goal?: string | undefined; constraints?: CompareConstraints | undefined };
export type MutationResult =
  | { ok: true; item: Encargo; /** Reserva que quedó anulada, para avisar al trabajador local. */ revoked: string | null }
  | { ok: false; error: 'not_found' | 'stale' | 'invalid_state' };

export type Claim = {
  id: string;
  token: string;
  kind: EncargoKind;
  goal: string;
  constraints: CompareConstraints;
  answers: string[];
  /** Salidas de los pasos hechos. La presencia de la clave indica que el paso terminó. */
  outputs: Record<string, unknown>;
};
export type Lease = { id: string; token: string };

type Row = {
  id: string;
  area: EncargoArea;
  kind: EncargoKind;
  title: string;
  status: EncargoStatus;
  note: string | null;
  steps_done: number;
  steps_total: number;
  created_at: Date;
  updated_at: Date;
};
type DetailRow = Row & {
  goal: string;
  constraints: CompareConstraints;
  question: string | null;
  result: CompareResult | null;
  revision: number;
  steps: EncargoStep[] | null;
  events: EncargoEvent[] | null;
};

const SUMMARY_COLUMNS = `e.id, e.area, e.kind, e.title, e.status, e.note, e.created_at, e.updated_at,
  (SELECT count(*)::int FROM encargo_steps s WHERE s.encargo_id = e.id AND s.status = 'done') AS steps_done,
  (SELECT count(*)::int FROM encargo_steps s WHERE s.encargo_id = e.id) AS steps_total`;

const clip = (text: string, max = TEXT_LIMIT) => (text.length > max ? text.slice(0, max - 1) + '…' : text);
const iso = (value: string) => new Date(value).toISOString();
const isoOrNull = (value: string | null) => (value === null ? null : iso(value));

function toSummary(r: Row): EncargoSummary {
  return {
    id: r.id,
    area: r.area,
    kind: r.kind,
    title: r.title,
    status: r.status,
    note: r.note,
    stepsDone: r.steps_done,
    stepsTotal: r.steps_total,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

/** Una sola sentencia: pasos, eventos y estado salen de la misma instantánea. */
async function readDetail(db: Pool | PoolClient, id: string, access: Access): Promise<Encargo | null> {
  const { rows } = await db.query<DetailRow>(
    `SELECT ${SUMMARY_COLUMNS}, e.goal, e.constraints, e.question, e.result, e.revision,
       (SELECT json_agg(json_build_object('key', s.key, 'title', s.title, 'status', s.status, 'detail', s.detail,
          'startedAt', s.started_at, 'finishedAt', s.finished_at) ORDER BY s.seq)
          FROM encargo_steps s WHERE s.encargo_id = e.id) AS steps,
       (SELECT json_agg(json_build_object('at', v.at, 'type', v.type, 'text', v.text) ORDER BY v.id)
          FROM (SELECT * FROM encargo_events WHERE encargo_id = e.id ORDER BY id DESC LIMIT ${EVENT_LIMIT}) v) AS events
     FROM encargos e WHERE e.id = $1 AND e.owner = $2 AND e.area = $3`,
    [id, access.owner, access.area],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    ...toSummary(r),
    goal: r.goal,
    constraints: r.constraints,
    question: r.question,
    steps: (r.steps ?? []).map((s) => ({ ...s, startedAt: isoOrNull(s.startedAt), finishedAt: isoOrNull(s.finishedAt) })),
    events: (r.events ?? []).map((e) => ({ ...e, at: iso(e.at) })),
    result: r.result,
    revision: r.revision,
  };
}

async function addEvent(db: PoolClient, id: string, type: EncargoEventType, text: string): Promise<void> {
  await db.query('INSERT INTO encargo_events (encargo_id, type, text) VALUES ($1, $2, $3)', [id, type, clip(text)]);
}

async function resetSteps(db: PoolClient, id: string, plan: StepPlan): Promise<void> {
  await db.query('DELETE FROM encargo_steps WHERE encargo_id = $1', [id]);
  await db.query(
    `INSERT INTO encargo_steps (encargo_id, seq, key, title)
     SELECT $1, t.seq, t.key, t.title FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS t(key, title, seq)`,
    [id, plan.map((s) => s.key), plan.map((s) => s.title)],
  );
}

const titleFrom = (goal: string) => clip(goal.replace(/\s+/g, ' ').trim(), 80);

export async function listEncargos(pool: Pool, access: Access): Promise<EncargoSummary[]> {
  const { rows } = await pool.query<Row>(
    `SELECT ${SUMMARY_COLUMNS} FROM encargos e WHERE e.owner = $1 AND e.area = $2
     ORDER BY e.created_at DESC, e.id LIMIT ${LIST_LIMIT}`,
    [access.owner, access.area],
  );
  return rows.map(toSummary);
}

export const getEncargo = (pool: Pool, id: string, access: Access) => readDetail(pool, id, access);

type NewEncargo = { kind: EncargoKind; goal: string; constraints: CompareConstraints; plan: StepPlan; origin?: EncargoOrigin | undefined };

/** Devuelve null si el origen ya tiene encargo. La restricción única decide, y espera a una entrega simultánea sin confirmar. */
async function insertEncargo(db: PoolClient, access: Access, input: NewEncargo): Promise<Encargo | null> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO encargos (owner, area, kind, title, goal, constraints, note, origin_channel, origin_key)
     VALUES ($1, $2, $3, $4, $5, $6, 'En cola', $7, $8)
     ON CONFLICT (owner, origin_channel, origin_key) WHERE origin_key IS NOT NULL DO NOTHING RETURNING id`,
    [
      access.owner,
      access.area,
      input.kind,
      titleFrom(input.goal),
      input.goal,
      JSON.stringify(input.constraints),
      input.origin?.channel ?? null,
      input.origin?.key ?? null,
    ],
  );
  const id = rows[0]?.id;
  if (!id) return null;
  await resetSteps(db, id, input.plan);
  await addEvent(db, id, 'created', 'Encargo creado');
  return (await readDetail(db, id, access))!;
}

/** Encargo del origen en cualquier ámbito del perfil. */
async function findByOrigin(db: PoolClient, owner: string, origin: EncargoOrigin): Promise<Encargo | null> {
  const { rows } = await db.query<{ id: string; area: EncargoArea }>(
    'SELECT id, area FROM encargos WHERE owner = $1 AND origin_channel = $2 AND origin_key = $3',
    [owner, origin.channel, origin.key],
  );
  return rows[0] ? readDetail(db, rows[0].id, { owner, area: rows[0].area }) : null;
}

/** null = el origen ya se usó en otro ámbito. */
export async function createEncargo(pool: Pool, access: Access, input: NewEncargo): Promise<{ item: Encargo; created: boolean } | null> {
  return withTransaction(pool, async (db) => {
    const item = await insertEncargo(db, access, input);
    if (item) return { item, created: true };
    const existing = await findByOrigin(db, access.owner, input.origin!);
    // Solo posible si alguien lo borró justo en el medio: repetir el pedido alcanza.
    if (!existing) throw new Error('OriginVanished');
    return existing.area === access.area ? { item: existing, created: false } : null;
  });
}

// ---------------------------------------------------------------------------
// Borradores: pedidos que esperan el ámbito
// ---------------------------------------------------------------------------

type DraftRow = {
  id: string;
  origin_channel: EncargoOrigin['channel'];
  origin_key: string;
  goal: string | null;
  constraints: CompareConstraints | null;
  status: 'open' | 'resolved' | 'discarded' | 'expired';
  expires_at: Date;
  overdue: boolean;
};
type DraftState =
  | { type: 'open'; id: string; goal: string; constraints: CompareConstraints; expiresAt: string; origin: EncargoOrigin }
  | { type: 'resolved'; item: Encargo }
  | { type: 'discarded' | 'expired' };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Cierra el borrador y borra el texto del pedido. */
async function closeDraft(db: PoolClient, id: string, status: Exclude<DraftRow['status'], 'open'>, encargoId: string | null = null): Promise<void> {
  await db.query('UPDATE encargo_drafts SET status = $2, encargo_id = $3, goal = NULL, constraints = NULL WHERE id = $1', [id, status, encargoId]);
}

/**
 * Bloquea el borrador y devuelve su situación real. El bloqueo ordena los toques simultáneos: el segundo ve lo que
 * decidió el primero. Si venció, lo cierra en el momento, sin esperar a la limpieza.
 */
async function lockDraft(db: PoolClient, owner: string, by: { id: string } | { origin: EncargoOrigin }): Promise<DraftState | null> {
  const [where, params] =
    'id' in by ? ['id = $2', [owner, by.id]] : ['origin_channel = $2 AND origin_key = $3', [owner, by.origin.channel, by.origin.key]];
  const { rows } = await db.query<DraftRow>(
    `SELECT id, origin_channel, origin_key, goal, constraints, status, expires_at, expires_at <= clock_timestamp() AS overdue
     FROM encargo_drafts WHERE owner = $1 AND ${where} FOR UPDATE`,
    params,
  );
  const row = rows[0];
  if (!row) return null;
  const origin: EncargoOrigin = { channel: row.origin_channel, key: row.origin_key };
  // El encargo manda, también si se creó directamente con el mismo origen.
  const item = await findByOrigin(db, owner, origin);
  if (item) {
    if (row.status === 'open') await closeDraft(db, row.id, 'resolved', item.id);
    return { type: 'resolved', item };
  }
  if (row.status === 'expired') return { type: 'expired' };
  // Resuelto sin encargo: se borró después. No se vuelve a crear.
  if (row.status !== 'open') return { type: 'discarded' };
  if (row.overdue) {
    await closeDraft(db, row.id, 'expired');
    return { type: 'expired' };
  }
  return { type: 'open', id: row.id, goal: row.goal!, constraints: row.constraints!, expiresAt: row.expires_at.toISOString(), origin };
}

export async function saveDraft(
  pool: Pool,
  owner: string,
  input: { goal: string; constraints: CompareConstraints; origin: EncargoOrigin },
): Promise<DraftResult> {
  const { goal, constraints, origin } = input;
  return withTransaction(pool, async (db): Promise<DraftResult> => {
    const { rows } = await db.query<{ id: string; expires_at: Date }>(
      `INSERT INTO encargo_drafts (owner, origin_channel, origin_key, goal, constraints, expires_at)
       SELECT $1::text, $2::text, $3::text, $4::text, $5::jsonb, clock_timestamp() + $6::int * interval '1 millisecond'
       WHERE NOT EXISTS (SELECT 1 FROM encargos WHERE owner = $1 AND origin_channel = $2 AND origin_key = $3)
       ON CONFLICT (owner, origin_channel, origin_key) DO NOTHING RETURNING id, expires_at`,
      [owner, origin.channel, origin.key, goal, JSON.stringify(constraints), DRAFT_TTL_MS],
    );
    if (rows[0]) return { type: 'draft', draft: { id: rows[0].id, goal, expiresAt: rows[0].expires_at.toISOString() } };
    const state = await lockDraft(db, owner, { origin });
    if (!state) {
      const item = await findByOrigin(db, owner, origin);
      if (!item) throw new Error('OriginVanished');
      return { type: 'encargo', item };
    }
    if (state.type === 'open') return { type: 'draft', draft: { id: state.id, goal: state.goal, expiresAt: state.expiresAt } };
    return state.type === 'resolved' ? { type: 'encargo', item: state.item } : { type: 'closed', reason: state.type };
  });
}

export async function resolveDraft(
  pool: Pool,
  owner: string,
  id: string,
  area: EncargoArea,
  plan: { kind: EncargoKind; plan: StepPlan },
): Promise<ResolveDraftResult> {
  if (!UUID.test(id)) return { ok: false, error: 'not_found' };
  return withTransaction(pool, async (db): Promise<ResolveDraftResult> => {
    const state = await lockDraft(db, owner, { id });
    if (!state) return { ok: false, error: 'not_found' };
    if (state.type === 'resolved') return { ok: true, item: state.item, created: false };
    if (state.type !== 'open') return { ok: false, error: state.type };
    const { goal, constraints, origin } = state;
    const created = await insertEncargo(db, { owner, area }, { ...plan, goal, constraints, origin });
    // Sin fila nueva, otra entrega lo creó directamente mientras tanto.
    const item = created ?? (await findByOrigin(db, owner, origin));
    if (!item) throw new Error('OriginVanished');
    await closeDraft(db, id, 'resolved', item.id);
    return { ok: true, item, created: created !== null };
  });
}

export async function discardDraft(pool: Pool, owner: string, id: string): Promise<DiscardDraftResult> {
  if (!UUID.test(id)) return { ok: false, error: 'not_found' };
  return withTransaction(pool, async (db): Promise<DiscardDraftResult> => {
    const state = await lockDraft(db, owner, { id });
    if (!state) return { ok: false, error: 'not_found' };
    if (state.type === 'resolved') return { ok: false, error: 'resolved', item: state.item };
    if (state.type === 'expired') return { ok: false, error: 'expired' };
    if (state.type === 'open') await closeDraft(db, id, 'discarded');
    return { ok: true };
  });
}

/** Borra el texto de una tanda de borradores vencidos. Saltea los que alguien está resolviendo. Devuelve cuántos cerró. */
export async function purgeDrafts(pool: Pool): Promise<number> {
  const res = await pool.query(
    `UPDATE encargo_drafts SET status = 'expired', goal = NULL, constraints = NULL
     WHERE id = ANY(ARRAY(SELECT id FROM encargo_drafts WHERE status = 'open' AND expires_at <= now()
       ORDER BY expires_at LIMIT ${PURGE_LIMIT} FOR UPDATE SKIP LOCKED))`,
  );
  return res.rowCount ?? 0;
}

const BUSY: readonly EncargoStatus[] = ['pending', 'running', 'waiting', 'verifying'];
const ALLOWED: Record<EncargoAction['type'], readonly EncargoStatus[]> = {
  cancel: BUSY,
  retry: ['failed', 'blocked'],
  answer: ['waiting'],
  edit: [...BUSY, 'done', 'failed', 'blocked'],
};

/**
 * Aplica una decisión de la persona. Bloquea la fila, así que se ordena con las escrituras del motor, y anula
 * la reserva vigente: lo que el trabajador intente guardar después no entra.
 */
export async function mutateEncargo(
  pool: Pool,
  id: string,
  access: Access,
  revision: number,
  action: EncargoAction,
  planFor: (kind: EncargoKind) => StepPlan,
): Promise<MutationResult> {
  return withTransaction(pool, async (db): Promise<MutationResult> => {
    const { rows } = await db.query<{ status: EncargoStatus; kind: EncargoKind; revision: number; lease_token: string | null }>(
      'SELECT status, kind, revision, lease_token FROM encargos WHERE id = $1 AND owner = $2 AND area = $3 FOR UPDATE',
      [id, access.owner, access.area],
    );
    const row = rows[0];
    if (!row) return { ok: false, error: 'not_found' };
    if (row.revision !== revision) return { ok: false, error: 'stale' };
    // Repetir una cancelación no es un error ni agrega otro evento.
    const repeated = action.type === 'cancel' && row.status === 'cancelled';
    if (!repeated) {
      if (!ALLOWED[action.type].includes(row.status)) return { ok: false, error: 'invalid_state' };
      await apply(db, id, row, action, planFor(row.kind));
    }
    return { ok: true, item: (await readDetail(db, id, access))!, revoked: row.lease_token };
  });
}

const REQUEUE = `status = 'pending', note = 'En cola', question = NULL, result = NULL,
  lease_token = NULL, lease_until = NULL, crashes = 0, updated_at = now()`;

async function apply(db: PoolClient, id: string, row: { status: EncargoStatus }, action: EncargoAction, plan: StepPlan): Promise<void> {
  switch (action.type) {
    case 'cancel':
      await db.query(
        `UPDATE encargos SET status = 'cancelled', note = 'Cancelado', question = NULL,
           lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = $1`,
        [id],
      );
      await db.query(`UPDATE encargo_steps SET status = 'pending', started_at = NULL WHERE encargo_id = $1 AND status = 'running'`, [id]);
      return addEvent(db, id, 'cancelled', 'Encargo cancelado');
    case 'answer':
      // La revisión también avanza: una respuesta vieja no puede contestar la pregunta siguiente.
      await db.query(`UPDATE encargos SET ${REQUEUE}, answers = answers || jsonb_build_array($2::text), revision = revision + 1 WHERE id = $1`, [
        id,
        action.answer,
      ]);
      return addEvent(db, id, 'answered', `Respuesta: ${action.answer}`);
    case 'edit': {
      // Pedido nuevo, trabajo nuevo: lo hecho y lo respondido correspondían al pedido anterior.
      await db.query(
        `UPDATE encargos SET ${REQUEUE}, answers = '[]'::jsonb, revision = revision + 1,
           goal = COALESCE($2, goal), title = COALESCE($3, title), constraints = COALESCE($4::jsonb, constraints) WHERE id = $1`,
        [
          id,
          action.goal ?? null,
          action.goal === undefined ? null : titleFrom(action.goal),
          action.constraints === undefined ? null : JSON.stringify(action.constraints),
        ],
      );
      await resetSteps(db, id, plan);
      return addEvent(db, id, 'edited', 'Pedido corregido. Empieza de nuevo');
    }
    case 'retry': {
      await db.query(`UPDATE encargos SET ${REQUEUE} WHERE id = $1`, [id]);
      // Si falló un paso, se conserva lo anterior. Bloqueado o con todo hecho, repetir lo mismo daría igual: se rehace.
      const { rows } = await db.query(`SELECT 1 FROM encargo_steps WHERE encargo_id = $1 AND status <> 'done' LIMIT 1`, [id]);
      if (row.status === 'blocked' || !rows.length) await resetSteps(db, id, plan);
      else {
        await db.query(
          `UPDATE encargo_steps SET status = 'pending', detail = NULL, output = NULL, started_at = NULL, finished_at = NULL
           WHERE encargo_id = $1 AND status <> 'done'`,
          [id],
        );
      }
      return addEvent(db, id, 'retried', 'Reintento pedido');
    }
  }
}

// ---------------------------------------------------------------------------
// Motor: reserva y escrituras protegidas
// ---------------------------------------------------------------------------

/**
 * Toma un encargo en cola o abandonado (reserva vencida según el reloj de la base). SKIP LOCKED evita que dos
 * trabajadores tomen el mismo. Devuelve null si no hay nada para hacer.
 */
export async function claimEncargo(pool: Pool, executors: readonly EncargoExecutor[], leaseMs: number): Promise<Claim | null> {
  for (;;) {
    const claim = await withTransaction(pool, async (db): Promise<Claim | 'discarded' | null> => {
      const { rows } = await db.query<Omit<Claim, 'token' | 'outputs'> & { status: EncargoStatus; crashes: number }>(
        `SELECT id, kind, goal, constraints, answers, status, crashes FROM encargos
         WHERE kind = ANY($1::text[])
           AND (status = 'pending' OR (status IN ('running', 'verifying') AND lease_until <= now()))
         ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [executors.map((e) => e.kind)],
      );
      const row = rows[0];
      if (!row) return null;
      const { id } = row;
      const abandoned = row.status !== 'pending';
      if (abandoned && row.crashes + 1 >= MAX_CRASHES) {
        const text = 'Se interrumpió varias veces en el mismo punto. Podés reintentarlo';
        await closeFailed(db, id, text);
        return 'discarded';
      }
      const plan = executors.find((e) => e.kind === row.kind)!.steps;
      const steps = (
        await db.query<{ key: string; status: string; output: unknown }>(
          'SELECT key, status, output FROM encargo_steps WHERE encargo_id = $1 ORDER BY seq',
          [id],
        )
      ).rows;
      // Si una versión nueva cambió los pasos, las salidas guardadas ya no son confiables.
      const samePlan = steps.length === plan.length && steps.every((s, i) => s.key === plan[i]!.key);
      if (!samePlan) await resetSteps(db, id, plan);
      else await db.query(`UPDATE encargo_steps SET status = 'pending', started_at = NULL WHERE encargo_id = $1 AND status = 'running'`, [id]);

      const { rows: seen } = await db.query(
        `SELECT 1 FROM encargo_events WHERE encargo_id = $1 AND type = 'started'
           AND id > COALESCE((SELECT max(id) FROM encargo_events WHERE encargo_id = $1 AND type = 'edited'), 0) LIMIT 1`,
        [id],
      );
      const token = randomUUID();
      await db.query(
        `UPDATE encargos SET status = 'running', note = 'Trabajando', lease_token = $2,
           lease_until = now() + $3::int * interval '1 millisecond', crashes = crashes + $4, updated_at = now() WHERE id = $1`,
        [id, token, leaseMs, abandoned ? 1 : 0],
      );
      if (abandoned) await addEvent(db, id, 'resumed', 'Retomado después de una interrupción');
      else if (seen.length) await addEvent(db, id, 'resumed', 'Trabajo retomado');
      else await addEvent(db, id, 'started', 'Trabajo iniciado');
      const outputs = samePlan ? Object.fromEntries(steps.filter((s) => s.status === 'done').map((s) => [s.key, s.output])) : {};
      return { id, token, kind: row.kind, goal: row.goal, constraints: row.constraints, answers: row.answers, outputs };
    });
    if (claim !== 'discarded') return claim;
  }
}

/** Extiende la reserva. false = la perdió (cancelación, edición u otro trabajador). */
export async function renewLease(pool: Pool, lease: Lease, leaseMs: number): Promise<boolean> {
  const res = await pool.query(
    `UPDATE encargos SET lease_until = now() + $3::int * interval '1 millisecond' WHERE id = $1 AND lease_token = $2`,
    [lease.id, lease.token, leaseMs],
  );
  return res.rowCount === 1;
}

/** Ejecuta la escritura solo si la reserva sigue siendo propia. */
async function fenced(pool: Pool, lease: Lease, write: (db: PoolClient) => Promise<void>): Promise<boolean> {
  return withTransaction(pool, async (db) => {
    const { rowCount } = await db.query('SELECT 1 FROM encargos WHERE id = $1 AND lease_token = $2 FOR UPDATE', [lease.id, lease.token]);
    if (!rowCount) return false;
    await write(db);
    return true;
  });
}

async function closeFailed(db: PoolClient, id: string, text: string): Promise<void> {
  await db.query(`UPDATE encargo_steps SET status = 'failed', detail = $2, finished_at = now() WHERE encargo_id = $1 AND status = 'running'`, [
    id,
    clip(text),
  ]);
  await db.query(
    `UPDATE encargos SET status = 'failed', note = $2, lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = $1`,
    [id, clip(text)],
  );
  await addEvent(db, id, 'failed', text);
}

export const startStep = (pool: Pool, lease: Lease, step: { key: string; title: string }) =>
  fenced(pool, lease, async (db) => {
    await db.query(
      `UPDATE encargo_steps SET status = 'running', detail = NULL, started_at = now(), finished_at = NULL WHERE encargo_id = $1 AND key = $2`,
      [lease.id, step.key],
    );
    await db.query('UPDATE encargos SET note = $2, updated_at = now() WHERE id = $1', [lease.id, clip(step.title)]);
  });

export const completeStep = (pool: Pool, lease: Lease, step: { key: string; title: string }, outputJson: string, detail: string | undefined) =>
  fenced(pool, lease, async (db) => {
    await db.query(
      `UPDATE encargo_steps SET status = 'done', output = $3::jsonb, detail = $4, finished_at = now() WHERE encargo_id = $1 AND key = $2`,
      [lease.id, step.key, outputJson, detail === undefined ? null : clip(detail)],
    );
    await db.query('UPDATE encargos SET crashes = 0, updated_at = now() WHERE id = $1', [lease.id]);
    await addEvent(db, lease.id, 'step', detail ? `${step.title}: ${detail}` : step.title);
  });

export const askQuestion = (pool: Pool, lease: Lease, key: string, question: string) =>
  fenced(pool, lease, async (db) => {
    await db.query(`UPDATE encargo_steps SET status = 'pending', started_at = NULL WHERE encargo_id = $1 AND key = $2`, [lease.id, key]);
    await db.query(
      `UPDATE encargos SET status = 'waiting', question = $2, note = 'Espera tu respuesta',
         lease_token = NULL, lease_until = NULL, crashes = 0, updated_at = now() WHERE id = $1`,
      [lease.id, question],
    );
    await addEvent(db, lease.id, 'asked', question);
  });

export const blockEncargo = (pool: Pool, lease: Lease, key: string, reason: string) =>
  fenced(pool, lease, async (db) => {
    await db.query(`UPDATE encargo_steps SET status = 'failed', detail = $3, finished_at = now() WHERE encargo_id = $1 AND key = $2`, [
      lease.id,
      key,
      clip(reason),
    ]);
    await db.query(
      `UPDATE encargos SET status = 'blocked', note = $2, lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = $1`,
      [lease.id, clip(reason)],
    );
    await addEvent(db, lease.id, 'blocked', reason);
  });

export const failEncargo = (pool: Pool, lease: Lease, text: string) => fenced(pool, lease, (db) => closeFailed(db, lease.id, text));

export const startVerifying = (pool: Pool, lease: Lease) =>
  fenced(pool, lease, async (db) => {
    await db.query(`UPDATE encargos SET status = 'verifying', note = 'Comprobando el resultado', updated_at = now() WHERE id = $1`, [lease.id]);
  });

export const completeEncargo = (pool: Pool, lease: Lease, result: CompareResult) =>
  fenced(pool, lease, async (db) => {
    await db.query(
      `UPDATE encargos SET status = 'done', result = $2::jsonb, note = $3, lease_token = NULL, lease_until = NULL, crashes = 0, updated_at = now()
       WHERE id = $1`,
      [lease.id, JSON.stringify(result), clip(result.summary)],
    );
    await addEvent(db, lease.id, 'done', 'Resultado listo');
  });

/** Apagado ordenado: vuelve a la cola sin contar como caída. */
export const releaseEncargo = (pool: Pool, lease: Lease) =>
  fenced(pool, lease, async (db) => {
    await db.query(`UPDATE encargo_steps SET status = 'pending', started_at = NULL WHERE encargo_id = $1 AND status = 'running'`, [lease.id]);
    await db.query(
      `UPDATE encargos SET status = 'pending', note = 'En cola', lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = $1`,
      [lease.id],
    );
  });
