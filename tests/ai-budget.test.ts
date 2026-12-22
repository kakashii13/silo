import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { budgetReport, createBudget, fileTokens, type Budget, type BudgetAlert } from '../src/ai/budget.js';
import { AiBudgetError } from '../src/ai/errors.js';
import { createAiService } from '../src/ai/service.js';
import type { Attempt, Recorder, TaskRun } from '../src/ai/usage.js';
import { loadConfig } from '../src/config.js';
import { silentLogger } from '../src/logger.js';

const env = {
  TELEGRAM_BOT_TOKEN: '123456:abcdefghij', ALLOWED_TELEGRAM_USER_ID: '42', DATABASE_URL: 'postgres://x@localhost/db',
  GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-3.5-flash', GEMINI_FALLBACK_MODELS: 'gemini-3.5-flash-lite',
};
const ok = () => new Response(JSON.stringify({
  candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 },
}), { status: 200, headers: { 'content-type': 'application/json' } });
const stub = (fn: () => Response) => {
  const mock = vi.fn(async (_url: unknown, _init?: { body?: unknown }) => fn());
  vi.stubGlobal('fetch', mock);
  return mock;
};
const memory = () => {
  const runs: TaskRun[] = [];
  return { runs, record: { run: (r) => runs.push(r), reject: () => {} } satisfies Recorder as Recorder };
};
const ask = { system: 's', user: 'u' };
afterEach(() => vi.unstubAllGlobals());

describe('límite de gasto en el servicio de IA', () => {
  it('aparta saldo antes de cada intento, incluido el modelo alternativo', async () => {
    const log: string[] = [];
    const budget: Budget = {
      reserve: async ({ model }) => {
        log.push('reserva ' + model);
        return { settle: (a) => log.push(`concilia ${a.model} ${a.cause}`) };
      },
    };
    let n = 0;
    const mock = stub(() => { log.push('llama'); return n++ ? ok() : new Response('{}', { status: 503 }); });
    await createAiService(loadConfig(env), silentLogger, undefined, budget).answer(ask);
    expect(log).toEqual([
      'reserva gemini-3.5-flash', 'llama', 'concilia gemini-3.5-flash server',
      'reserva gemini-3.5-flash-lite', 'llama', 'concilia gemini-3.5-flash-lite null',
    ]);
    expect(String(mock.mock.calls[0]![1]!.body)).toContain('"maxOutputTokens":16384');
  });

  it('sin saldo no contacta al proveedor y la tarea falla sin intentos', async () => {
    const mock = stub(ok);
    const { runs, record } = memory();
    const reserve = vi.fn(async () => { throw new AiBudgetError('límite'); });
    const ai = createAiService(loadConfig(env), silentLogger, record, { reserve });
    await expect(ai.answer(ask)).rejects.toThrow('límite');
    await expect(ai.embed('hola', 'query')).resolves.toBeNull();
    expect(mock).not.toHaveBeenCalled();
    expect(reserve).toHaveBeenCalledTimes(3); // dos modelos de chat y un embedding, sin reintento
    expect(runs.map((r) => [r.cause, r.attempts.length])).toEqual([['budget', 0], ['budget', 0]]);
  });

  it('si el modelo principal no entra en el saldo prueba uno más barato', async () => {
    const mock = stub(ok);
    const budget: Budget = {
      reserve: async ({ model }) => {
        if (model === 'gemini-3.5-flash') throw new AiBudgetError('caro');
        return { settle: () => {} };
      },
    };
    await expect(createAiService(loadConfig(env), silentLogger, undefined, budget).answer(ask)).resolves.toBe('ok');
    expect(String(mock.mock.calls[0]![0])).toContain('flash-lite');
  });

  it('sin límite configurado no cambia los pedidos', async () => {
    const mock = stub(ok);
    expect(loadConfig({ ...env, AI_MONTHLY_BUDGET_USD: '' }).AI_MONTHLY_BUDGET_USD).toBeUndefined();
    await createAiService(loadConfig(env), silentLogger).answer(ask);
    expect(String(mock.mock.calls[0]![1]!.body)).not.toContain('maxOutputTokens');
  });

  it.each(['0', '-1', 'tres'])('rechaza un límite inválido: %s', (value) => {
    expect(() => loadConfig({ ...env, AI_MONTHLY_BUDGET_USD: value })).toThrow('AI_MONTHLY_BUDGET_USD');
  });

  it('una nota de voz de un minuto queda por encima de su consumo real', () => {
    expect(fileTokens({ data: new Uint8Array(60 * 2_000), mediaType: 'audio/ogg' })).toBeGreaterThan(60 * 32);
  });
});

describe.skipIf(!process.env.SILO_TEST_DATABASE_URL)('límite de gasto sobre Postgres real', () => {
  const schema = `ai_budget_${process.pid}_${Date.now()}`;
  const pool = new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${schema}`, max: 10 });
  const flash = { provider: 'gemini', model: 'gemini-3.5-flash' };
  const cent = { inputTokens: 0, maxOutputTokens: 100_000 }; // USD 0,90
  const attempt = (extra: Partial<Attempt> = {}): Attempt => ({
    ...flash, operation: 'answer', startedAt: new Date(), durationMs: 1_000, cause: null, httpStatus: null, inputTokens: 0, outputTokens: 0, ...extra,
  });
  const make = (limitUsd: number) => {
    const alerts: BudgetAlert[] = [];
    const onError = vi.fn();
    return { alerts, onError, budget: createBudget(pool, { limitUsd, onAlert: (a) => alerts.push(a), onError }) };
  };

  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA ${schema}`);
    for (const f of ['004_ai_usage', '010_ai_budget']) await pool.query(await readFile(`src/db/migrations/${f}.sql`, 'utf8'));
  });
  beforeEach(() => pool.query('DELETE FROM ai_budget_months; DELETE FROM ai_usage_daily'));
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });

  it('reservas simultáneas no comprometen el mismo saldo', async () => {
    const { budget, alerts } = make(3);
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => budget.reserve(flash, cent)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3); // 3 × 0,90
    expect(results.filter((r) => r.status === 'rejected').every((r) => r.reason instanceof AiBudgetError)).toBe(true);
    expect(await budgetReport(pool, 3)).toMatchObject({ spent: 0, held: 2.7, refused: true });
    expect(alerts).toEqual([{ kind: 'refused', usedUsd: 0, limitUsd: 3 }]);
  });

  it('concilia el costo real y libera el resto', async () => {
    const { budget } = make(1);
    const hold = await budget.reserve(flash, cent);
    await expect(budget.reserve(flash, cent)).rejects.toThrow(AiBudgetError);
    hold.settle(attempt({ outputTokens: 1_000 }));
    await budget.flush();
    expect(await budgetReport(pool, 1)).toMatchObject({ spent: 0.009, uncertain: 0, held: 0 });
    await expect(budget.reserve(flash, cent)).resolves.toBeDefined();
  });

  it('no cobra errores HTTP y estima aparte los timeouts', async () => {
    const { budget, onError } = make(3);
    const unknown = { inputTokens: null, outputTokens: null };
    (await budget.reserve(flash, cent)).settle(attempt({ ...unknown, cause: 'server', httpStatus: 503 }));
    (await budget.reserve(flash, cent)).settle(attempt({ ...unknown, cause: 'timeout', durationMs: 30_000 }));
    await budget.flush();
    // 30 s × 250 tokens/s × USD 9 por millón
    expect(await budgetReport(pool, 3)).toMatchObject({ spent: 0, uncertain: 0.0675, held: 0 });
    expect(onError).not.toHaveBeenCalled();
  });

  it('avisa una sola vez al 80 %', async () => {
    const { budget, alerts } = make(1);
    for (const outputTokens of [80_000, 10_000, 1_000]) {
      const hold = await budget.reserve(flash, { inputTokens: 0, maxOutputTokens: 1_000 });
      hold.settle(attempt({ outputTokens }));
      await budget.flush();
    }
    expect(alerts.map((a) => a.kind)).toEqual(['threshold']);
  });

  it('un proceso sin avisos no consume el aviso pendiente', async () => {
    const silent = createBudget(pool, { limitUsd: 0.5 });
    await expect(silent.reserve(flash, cent)).rejects.toThrow(AiBudgetError);
    const { budget, alerts } = make(0.5);
    await expect(budget.reserve(flash, cent)).rejects.toThrow(AiBudgetError);
    expect(alerts.map((a) => a.kind)).toEqual(['refused']);
  });

  it('rechaza un modelo sin tarifa', async () => {
    await expect(make(3).budget.reserve({ provider: 'gemini', model: 'nuevo' }, cent)).rejects.toThrow('No hay tarifa');
  });

  it('una reserva abandonada por un proceso caído se carga completa', async () => {
    const { budget } = make(3);
    const old = await budget.reserve(flash, cent);
    await pool.query("UPDATE ai_budget_holds SET created_at = now() - interval '1 hour'");
    await budget.reserve(flash, cent);
    old.settle(attempt({ outputTokens: 5 })); // llega tarde: no se cobra dos veces
    await budget.flush();
    expect(await budgetReport(pool, 3)).toMatchObject({ spent: 0, uncertain: 0.9, held: 0.9 });
  });

  it('abre el mes con el consumo ya registrado y no cuenta meses anteriores', async () => {
    await pool.query(`INSERT INTO ai_usage_daily (day,provider,model,operation,calls,errors,input_tokens,output_tokens,missing) VALUES
      ((now() AT TIME ZONE 'UTC')::date,'gemini','gemini-3.5-flash','${randomUUID()}',1,0,0,200000,0),
      ((date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 day')::date,'gemini','gemini-3.5-flash','x',1,0,0,900000,0)`);
    await expect(make(2.5).budget.reserve(flash, cent)).rejects.toThrow(AiBudgetError);
    expect(await budgetReport(pool, 2.5)).toMatchObject({ spent: 1.8 });
  });
});
