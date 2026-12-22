// Persistencia de encargos. PostgreSQL es la única fuente de verdad: estado, pasos y reserva viven acá.
import { randomUUID } from 'node:crypto';
import { withTransaction, type Pool, type PoolClient } from '../db/pool.js';
import type {
  CompareConstraints,
  CompareResult,
  Encargo,
  EncargoArea,
  EncargoEvent,
  EncargoEventType,
  EncargoExecutor,
  EncargoKind,
  EncargoStatus,
  EncargoStep,
  EncargoSummary,
} from './types.js';

/** Caídas seguidas sin avanzar antes de dar el encargo por fallido. */
export const MAX_CRASHES = 3;
const LIST_LIMIT = 100;
const EVENT_LIMIT = 200;
const TEXT_LIMIT = 500;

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

export async function createEncargo(
  pool: Pool,
  access: Access,
  input: { kind: EncargoKind; goal: string; constraints: CompareConstraints; plan: StepPlan },
): Promise<Encargo> {
  return withTransaction(pool, async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO encargos (owner, area, kind, title, goal, constraints, note)
       VALUES ($1, $2, $3, $4, $5, $6, 'En cola') RETURNING id`,
      [access.owner, access.area, input.kind, titleFrom(input.goal), input.goal, JSON.stringify(input.constraints)],
    );
    const id = rows[0]!.id;
    await resetSteps(db, id, input.plan);
    await addEvent(db, id, 'created', 'Encargo creado');
    return (await readDetail(db, id, access))!;
  });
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
