import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEncargoEngine, OriginConflictError, type EncargoEngine, type EngineOptions } from '../src/encargos/engine.js';
import * as db from '../src/encargos/store.js';
import { DRAFT_TTL_MS, type EncargoOrigin } from '../src/encargos/types.js';
import { silentLogger } from '../src/logger.js';
import { fakeExecutor } from './helpers/encargo-fake.js';

const ME: db.Access = { owner: 'yo', area: 'personal' };
const WORK: db.Access = { owner: 'yo', area: 'work' };
const SECRET = 'MacBook para un regalo sorpresa';
const INPUT = { goal: SECRET, constraints: { maxPrice: 2000, required: { color: 'violeta' } } };
const ROUNDS = 12;
let seq = 0;
const origin = (): EncargoOrigin => ({ channel: 'telegram', key: `100:${++seq}` });
const migration = (file: string) => readFile(`src/db/migrations/${file}`, 'utf8');

describe.skipIf(!process.env.SILO_TEST_DATABASE_URL)('origen y borradores de encargos sobre Postgres real', () => {
  const schema = `encargos_origin_${process.pid}_${Date.now()}`;
  const makePool = () => new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${schema}`, max: 5 });
  // Dos conexiones independientes: se comportan como dos procesos.
  const pool = makePool();
  const poolB = makePool();
  const engines: EncargoEngine[] = [];
  const engine = (over: Partial<EngineOptions> = {}) => {
    const e = createEncargoEngine({ pool, executors: [fakeExecutor()], logger: silentLogger, pollMs: 20, ...over });
    engines.push(e);
    return e;
  };
  const count = async () => (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM encargos')).rows[0]!.n;
  const draftRow = async (id: string) => (await pool.query('SELECT status, goal, constraints, encargo_id FROM encargo_drafts WHERE id = $1', [id])).rows[0];
  const overdue = (id: string) => pool.query(`UPDATE encargo_drafts SET expires_at = now() - interval '1 second' WHERE id = $1`, [id]);
  const open = async (e: EncargoEngine, o = origin(), owner = 'yo') => {
    const res = await e.draft(owner, { ...INPUT, origin: o });
    if (res.type !== 'draft') throw new Error(`Se esperaba un borrador: ${res.type}`);
    return res.draft;
  };

  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA ${schema}`);
    for (const file of ['012_encargos.sql', '013_encargo_origin.sql']) await pool.query(await migration(file));
  });
  beforeEach(() => pool.query('TRUNCATE encargos, encargo_drafts CASCADE'));
  afterEach(async () => {
    await Promise.all(engines.splice(0).map((e) => e.stop()));
  });
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await Promise.all([pool.end(), poolB.end()]);
  });

  describe('create con origen', () => {
    it('entregas simultáneas desde dos motores dan un único encargo', async () => {
      const a = engine();
      const b = engine({ pool: poolB });
      for (let i = 1; i <= ROUNDS; i++) {
        const o = origin();
        const items = await Promise.all([a, b, a, b].map((e) => e.create(ME, { ...INPUT, origin: o })));
        expect(new Set(items.map((x) => x.id)).size).toBe(1);
        expect(items[0]!.events).toHaveLength(1);
        expect(await count()).toBe(i);
      }
    });

    it('repetir después de reiniciar no cambia nada, en cualquier estado', async () => {
      const [done, cancelled] = [origin(), origin()];
      const first = engine();
      const { id } = await first.create(ME, { ...INPUT, origin: done });
      await first.runOnce();
      const other = await first.create(ME, { ...INPUT, origin: cancelled });
      await first.mutate(other.id, ME, 1, { type: 'cancel' });
      await first.stop();

      const later = engine({ pool: poolB });
      for (const [o, itemId, status] of [[done, id, 'done'], [cancelled, other.id, 'cancelled']] as const) {
        const before = await later.get(itemId, ME);
        expect(before!.status).toBe(status);
        expect(await later.create(ME, { goal: 'otro texto', constraints: {}, origin: o })).toEqual(before);
        expect(await later.get(itemId, ME)).toEqual(before);
      }
      expect(await later.runOnce()).toBe(false);
      expect(await count()).toBe(2);
    });

    it('el mismo texto con otra clave, otro canal o sin origen es otro encargo', async () => {
      const e = engine();
      const o = origin();
      const items = [
        await e.create(ME, { ...INPUT, origin: o }),
        await e.create(ME, { ...INPUT, origin: origin() }),
        await e.create(ME, { ...INPUT, origin: { ...o, channel: 'web' } }),
        await e.create(ME, INPUT),
        await e.create(ME, INPUT),
      ];
      expect(new Set(items.map((x) => x.id)).size).toBe(5);
    });

    it('separa perfiles, y en otro ámbito avisa sin revelar datos', async () => {
      const e = engine();
      const o = origin();
      const mine = await e.create(ME, { ...INPUT, origin: o });
      const theirs = await e.create({ ...ME, owner: 'otro' }, { ...INPUT, origin: o });
      expect(theirs.id).not.toBe(mine.id);
      const err = await e.create(WORK, { ...INPUT, origin: o }).catch((x: unknown) => x);
      expect(err).toBeInstanceOf(OriginConflictError);
      expect((err as Error).message).not.toMatch(new RegExp(`${mine.id}|personal|MacBook|${o.key}`));
      expect(await e.list(WORK)).toEqual([]);
      expect(await count()).toBe(2);
    });

    it('ámbitos distintos a la vez: uno crea y el otro recibe el conflicto', async () => {
      const a = engine();
      const b = engine({ pool: poolB });
      for (let i = 1; i <= ROUNDS; i++) {
        const o = origin();
        const res = await Promise.allSettled([a.create(ME, { ...INPUT, origin: o }), b.create(WORK, { ...INPUT, origin: o })]);
        const failed = res.filter((r) => r.status === 'rejected');
        expect(failed).toHaveLength(1);
        expect(failed[0]!.reason).toBeInstanceOf(OriginConflictError);
        expect(await count()).toBe(i);
      }
    });

    it('solo despierta al trabajador si creó algo', async () => {
      const own = makePool();
      try {
        const e = engine({ pool: own, pollMs: 60_000, concurrency: 1 });
        const o = origin();
        const { id } = await e.create(ME, { ...INPUT, origin: o });
        e.start();
        await vi.waitFor(async () => expect((await db.getEncargo(pool, id, ME))!.status).toBe('done'), { timeout: 5_000 });
        await new Promise((r) => setTimeout(r, 100));
        const connect = vi.spyOn(own, 'connect');
        await e.create(ME, { ...INPUT, origin: o });
        await new Promise((r) => setTimeout(r, 100));
        // Una sola transacción: la de la creación repetida.
        expect(connect).toHaveBeenCalledTimes(1);
        const next = await e.create(ME, { ...INPUT, origin: origin() });
        await vi.waitFor(async () => expect((await db.getEncargo(pool, next.id, ME))!.status).toBe('done'), { timeout: 5_000 });
        await e.stop();
      } finally {
        await own.end();
      }
    });

    it('un error de la base no repite el texto del pedido', async () => {
      const e = engine();
      // Un sustituto suelto es JSON válido para JavaScript, pero PostgreSQL lo rechaza citando el valor.
      const bad = { goal: SECRET, constraints: { required: { color: `violeta\ud800` } }, origin: origin() };
      for (const run of [() => e.create(ME, bad), () => e.draft('yo', bad)]) {
        const err = (await run().catch((x: unknown) => x)) as Error;
        expect(err).toBeInstanceOf(Error);
        expect(JSON.stringify(Object.getOwnPropertyNames(err).map((k) => String(err[k as keyof Error])))).not.toMatch(/violeta|MacBook/);
      }
      expect(await count()).toBe(0);
    });
  });

  describe('borradores', () => {
    it('se conserva una hora, no es un encargo y es idempotente por origen', async () => {
      const a = engine();
      const b = engine({ pool: poolB });
      const o = origin();
      const all = await Promise.all([a, b, a, b].map((e) => e.draft('yo', { ...INPUT, origin: o })));
      for (const res of all) expect(res).toEqual(all[0]);
      const draft = await open(b, o);
      expect(draft).toMatchObject({ goal: SECRET });
      const left = await pool.query<{ ms: number }>('SELECT (extract(epoch FROM expires_at - now()) * 1000)::float8 AS ms FROM encargo_drafts');
      expect(left.rows).toHaveLength(1);
      expect(left.rows[0]!.ms).toBeGreaterThan(DRAFT_TTL_MS - 30_000);
      expect(left.rows[0]!.ms).toBeLessThanOrEqual(DRAFT_TTL_MS);
      expect(await a.list(ME)).toEqual([]);
      expect(await a.runOnce()).toBe(false);
      // La reentrega conserva el pedido original.
      expect(await a.draft('yo', { goal: 'otro', constraints: {}, origin: o })).toEqual({ type: 'draft', draft });
    });

    it('resolver crea el encargo con su origen, y repetir lo devuelve aunque cambie el ámbito', async () => {
      const e = engine();
      const o = origin();
      const { id } = await open(e, o);
      const res = await e.resolveDraft('yo', id, 'work');
      expect(res).toMatchObject({ ok: true, created: true, item: { area: 'work', status: 'pending', ...INPUT } });
      if (!res.ok) return;
      expect(await draftRow(id)).toEqual({ status: 'resolved', goal: null, constraints: null, encargo_id: res.item.id });
      await e.stop();
      const again = engine({ pool: poolB });
      for (const area of ['work', 'personal'] as const) expect(await again.resolveDraft('yo', id, area)).toEqual({ ok: true, created: false, item: res.item });
      expect(await again.draft('yo', { ...INPUT, origin: o })).toEqual({ type: 'encargo', item: res.item });
      expect(await again.create(WORK, { ...INPUT, origin: o })).toEqual(res.item);
      expect(await again.discardDraft('yo', id)).toEqual({ ok: false, error: 'resolved', item: res.item });
      expect(await count()).toBe(1);
    });

    it('personal y trabajo a la vez dan un único encargo', async () => {
      const a = engine();
      const b = engine({ pool: poolB });
      for (let i = 1; i <= ROUNDS; i++) {
        const { id } = await open(a);
        const res = await Promise.all([a.resolveDraft('yo', id, 'personal'), b.resolveDraft('yo', id, 'work'), a.resolveDraft('yo', id, 'personal')]);
        const ok = res.map((r) => (r.ok ? r : expect.fail(r.error)));
        expect(ok.filter((r) => r.created)).toHaveLength(1);
        expect(new Set(ok.map((r) => `${r.item.id} ${r.item.area}`)).size).toBe(1);
        expect(await count()).toBe(i);
      }
    });

    it('resolver y cancelar a la vez: gana uno y el otro se entera', async () => {
      const a = engine();
      const b = engine({ pool: poolB });
      let expected = 0;
      for (let i = 0; i < ROUNDS; i++) {
        const { id } = await open(a);
        const resolve = () => a.resolveDraft('yo', id, 'personal');
        const discard = () => b.discardDraft('yo', id);
        const [resolved, discarded] = i % 2 ? await Promise.all([resolve(), discard()]) : await Promise.all([discard(), resolve()]).then(([d, r]) => [r, d] as const);
        if (resolved.ok) {
          expected++;
          expect(discarded).toEqual({ ok: false, error: 'resolved', item: resolved.item });
        } else {
          expect(resolved.error).toBe('discarded');
          expect(discarded).toEqual({ ok: true });
        }
        expect(await count()).toBe(expected);
        expect(await draftRow(id)).toMatchObject({ status: resolved.ok ? 'resolved' : 'discarded', goal: null, constraints: null });
      }
    });

    it('crear con el mismo origen mientras se elige el ámbito no duplica', async () => {
      const a = engine();
      const b = engine({ pool: poolB });
      for (let i = 1; i <= ROUNDS; i++) {
        const o = origin();
        const { id } = await open(a, o);
        const [direct, resolved] = await Promise.all([b.create(ME, { ...INPUT, origin: o }), a.resolveDraft('yo', id, 'personal')]);
        expect(resolved).toMatchObject({ ok: true, item: { id: direct.id } });
        expect(await count()).toBe(i);
      }
      // Creado antes del toque: el borrador se cierra solo y sin texto.
      const o = origin();
      const { id } = await open(a, o);
      const item = await b.create(ME, { ...INPUT, origin: o });
      expect(await a.discardDraft('yo', id)).toEqual({ ok: false, error: 'resolved', item });
      expect(await draftRow(id)).toEqual({ status: 'resolved', goal: null, constraints: null, encargo_id: item.id });
    });

    it('cancelar borra el texto, se puede repetir y la reentrega no lo reabre', async () => {
      const e = engine();
      const o = origin();
      const { id } = await open(e, o);
      for (let i = 0; i < 2; i++) expect(await e.discardDraft('yo', id)).toEqual({ ok: true });
      expect(await draftRow(id)).toEqual({ status: 'discarded', goal: null, constraints: null, encargo_id: null });
      expect(await e.draft('yo', { ...INPUT, origin: o })).toEqual({ type: 'closed', reason: 'discarded' });
      expect(await e.resolveDraft('yo', id, 'personal')).toEqual({ ok: false, error: 'discarded' });
      expect(await count()).toBe(0);
    });

    it('vence según la base, aunque el reloj del proceso diga otra cosa', async () => {
      const e = engine({ now: () => new Date('2000-01-01') });
      const actions = [
        [(id: string) => e.resolveDraft('yo', id, 'personal'), { ok: false, error: 'expired' }],
        [(id: string) => e.discardDraft('yo', id), { ok: false, error: 'expired' }],
      ] as const;
      for (const [act, expected] of actions) {
        const o = origin();
        const { id } = await open(e, o);
        await overdue(id);
        expect(await act(id)).toEqual(expected);
        expect(await draftRow(id)).toEqual({ status: 'expired', goal: null, constraints: null, encargo_id: null });
        expect(await e.draft('yo', { ...INPUT, origin: o })).toEqual({ type: 'closed', reason: 'expired' });
      }
      const o = origin();
      const { id } = await open(e, o);
      await overdue(id);
      expect(await e.draft('yo', { ...INPUT, origin: o })).toEqual({ type: 'closed', reason: 'expired' });
      expect(await draftRow(id)).toMatchObject({ goal: null });
      expect(await count()).toBe(0);
    });

    it('el trabajador limpia los vencidos por tandas y no toca los vigentes ni los que se están resolviendo', async () => {
      const e = engine();
      const alive = await open(e);
      const busy = await open(e);
      await overdue(busy.id);
      await pool.query(
        `INSERT INTO encargo_drafts (owner, origin_channel, origin_key, goal, constraints, expires_at)
         SELECT 'yo', 'web', 'lote' || n, 'texto', '{}', now() - interval '1 minute' FROM generate_series(1, $1::int) n`,
        [db.PURGE_LIMIT + 5],
      );
      const client = await poolB.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT 1 FROM encargo_drafts WHERE id = $1 FOR UPDATE', [busy.id]);
        expect(await db.purgeDrafts(pool)).toBe(db.PURGE_LIMIT);
        expect(await db.purgeDrafts(pool)).toBe(5);
        expect(await db.purgeDrafts(pool)).toBe(0);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      expect(await draftRow(busy.id)).toMatchObject({ status: 'open' });
      e.start();
      await vi.waitFor(async () => expect(await draftRow(busy.id)).toMatchObject({ status: 'expired', goal: null, constraints: null }), { timeout: 5_000 });
      expect(await draftRow(alive.id)).toMatchObject({ status: 'open', goal: SECRET });
    });

    it('un borrador ajeno, inexistente o con id inválido no existe', async () => {
      const e = engine();
      const o = origin();
      const { id } = await open(e, o);
      for (const [owner, target] of [['otro', id], ['yo', randomUUID()], ['yo', 'no-uuid'], ['yo', ''], ['yo', `{${id}}`]] as const) {
        expect(await e.resolveDraft(owner, target, 'personal')).toEqual({ ok: false, error: 'not_found' });
        expect(await e.discardDraft(owner, target)).toEqual({ ok: false, error: 'not_found' });
      }
      // La misma clave en otro perfil es otro borrador.
      expect((await open(e, o, 'otro')).id).not.toBe(id);
      expect(await draftRow(id)).toMatchObject({ status: 'open', goal: SECRET });
    });

    it('si se borra el encargo, la reentrega no lo vuelve a crear', async () => {
      const e = engine();
      const o = origin();
      const { id } = await open(e, o);
      await e.resolveDraft('yo', id, 'personal');
      await pool.query('DELETE FROM encargos');
      expect(await draftRow(id)).toEqual({ status: 'resolved', goal: null, constraints: null, encargo_id: null });
      expect(await e.draft('yo', { ...INPUT, origin: o })).toEqual({ type: 'closed', reason: 'discarded' });
      expect(await e.resolveDraft('yo', id, 'personal')).toEqual({ ok: false, error: 'discarded' });
      expect(await e.discardDraft('yo', id)).toEqual({ ok: true });
      expect(await count()).toBe(0);
    });
  });

  it('la 013 conserva los encargos de la 012, admite el código anterior y se puede quitar', async () => {
    const other = `${schema}_mig`;
    const own = new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${other}`, max: 2 });
    // Inserción de la versión anterior, sin columnas de origen.
    const legacy = (goal: string) =>
      own.query(`INSERT INTO encargos (owner, area, kind, title, goal, constraints, note) VALUES ('yo', 'personal', 'compare_prices', $1, $1, '{}', 'En cola')`, [goal]);
    try {
      await own.query(`CREATE SCHEMA ${other}`);
      await own.query(await migration('012_encargos.sql'));
      await legacy('viejo 1');
      await legacy('viejo 2');
      const before = (await own.query('SELECT * FROM encargos ORDER BY title')).rows as object[];
      await own.query(await migration('013_encargo_origin.sql'));
      expect((await own.query('SELECT * FROM encargos ORDER BY title')).rows).toEqual(before.map((r) => ({ ...r, origin_channel: null, origin_key: null })));
      await legacy('viejo 3');
      const e = engine({ pool: own });
      while (await e.runOnce());
      const o = origin();
      const draft = await open(e, o);
      expect(await e.resolveDraft('yo', draft.id, 'personal')).toMatchObject({ ok: true, created: true });
      expect((await e.list(ME)).map((i) => i.status).sort()).toEqual(['done', 'done', 'done', 'pending']);
      await own.query(`BEGIN; DROP TABLE encargo_drafts; ALTER TABLE encargos DROP COLUMN origin_channel, DROP COLUMN origin_key; COMMIT;`);
      expect((await own.query('SELECT * FROM encargos')).fields.map((f) => f.name)).toEqual(Object.keys(before[0]!));
      expect((await own.query('SELECT 1 FROM encargos')).rowCount).toBe(4);
    } finally {
      await own.query(`DROP SCHEMA ${other} CASCADE`);
      await own.end();
    }
  });
});
