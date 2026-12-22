import { describe, expect, it } from 'vitest';
import { compareExecutor } from '../src/encargos/compare.js';
import { isSafeDemoUrl } from '../src/encargos/compare-catalog.js';
import type { CompareConstraints, CompareResult, StepContext, StepOutcome } from '../src/encargos/types.js';

const FIXED_NOW = new Date('2026-12-21T15:00:00.000Z');

function makeContext(overrides: Partial<StepContext> = {}): StepContext {
  return {
    goal: 'Buscame una MacBook y compará precios',
    constraints: {},
    answers: [],
    outputs: {},
    now: FIXED_NOW,
    signal: new AbortController().signal,
    ...overrides,
  };
}

async function runFullExecutor(overrides: Partial<StepContext> = {}): Promise<{
  outcomes: Record<string, StepOutcome>;
  result: CompareResult | null;
  stoppedAt?: { key: string; outcome: Exclude<StepOutcome, { type: 'ok' }> };
}> {
  const outputs: Record<string, unknown> = {};
  const outcomes: Record<string, StepOutcome> = {};
  const baseCtx = makeContext(overrides);

  for (const step of compareExecutor.steps) {
    const ctx: StepContext = { ...baseCtx, outputs: { ...outputs } };
    const outcome = await step.run(ctx);
    outcomes[step.key] = outcome;
    if (outcome.type !== 'ok') {
      return { outcomes, result: null, stoppedAt: { key: step.key, outcome } };
    }
    outputs[step.key] = outcome.output;
  }

  const result = compareExecutor.finish({ ...baseCtx, outputs: { ...outputs } });
  return { outcomes, result };
}

describe('encargos/compareExecutor', () => {
  it('cumple el contrato, marca demo:true y usa solo URLs ficticias seguras', async () => {
    expect(compareExecutor.kind).toBe('compare_prices');

    const { outcomes, result, stoppedAt } = await runFullExecutor();
    expect(stoppedAt).toBeUndefined();
    expect(result).not.toBeNull();
    if (!result) return;

    expect(result.kind).toBe('compare_prices');
    expect(result.demo).toBe(true);
    expect(result.groups.length).toBeGreaterThan(0);

    for (const outcome of Object.values(outcomes)) {
      if (outcome.type === 'ok') {
        expect(JSON.parse(JSON.stringify(outcome.output))).toEqual(outcome.output);
      }
    }

    for (const group of result.groups) {
      for (const offer of group.offers) {
        expect(isSafeDemoUrl(offer.url)).toBe(true);
      }
    }
  });

  it('es reproducible e idempotente ante reintentos de pasos', async () => {
    const first = await runFullExecutor({
      goal: 'Comparar MacBook Air M3 16 GB',
      constraints: { currency: 'USD' },
    });
    const second = await runFullExecutor({
      goal: 'Comparar MacBook Air M3 16 GB',
      constraints: { currency: 'USD' },
    });

    expect(first.result).toEqual(second.result);

    const step = compareExecutor.steps[0]!;
    const ctx = makeContext({ goal: 'MacBook Air M3' });
    const run1 = await step.run(ctx);
    const run2 = await step.run(ctx);
    expect(run1).toEqual(run2);
  });

  it('agrupa variantes equivalentes sin mezclar monedas y ordena por total conocido', async () => {
    const { result } = await runFullExecutor({
      goal: 'Comparar MacBook Air M3 13" 16 GB 512 GB',
    });
    expect(result).not.toBeNull();
    if (!result) return;

    const currencies = new Set(result.groups.map((g) => g.currency));
    expect(currencies.has('ARS')).toBe(true);
    expect(currencies.has('USD')).toBe(true);

    for (const group of result.groups) {
      for (const offer of group.offers) {
        expect(offer.currency).toBe(group.currency);
      }
    }

    const usdGroup = result.groups.find((g) => g.currency === 'USD');
    expect(usdGroup).toBeDefined();
    if (!usdGroup) return;

    // $1399 + $0 envío ($1399) debe quedar antes que $1380 + $45 envío ($1425),
    // y el envío desconocido ($1340 + null) debe ir al final con total === null.
    expect(usdGroup.offers.map((o) => o.total)).toEqual([1399, 1425, null]);
    expect(usdGroup.offers[0]?.installments).toEqual({ count: 6, amount: 233.17 });
    expect(usdGroup.offers[2]?.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Envío desconocido'),
        expect.stringContaining('Stock sin confirmar'),
        expect.stringContaining('Precio antiguo'),
      ]),
    );
  });

  it('excluye sin stock y respeta restricciones de moneda, tope y specs normalizadas', async () => {
    const constraints: CompareConstraints = {
      currency: 'USD',
      maxPrice: 1450,
      required: {
        RAM: '16gb',
        almacenamiento: '512 GB',
        pantalla: '13.6 pulgadas',
      },
    };

    const { result } = await runFullExecutor({
      goal: 'Buscame una MacBook Air M3',
      constraints,
    });
    expect(result).not.toBeNull();
    if (!result) return;

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.currency).toBe('USD');
    expect(result.groups[0]?.offers.every((o) => o.inStock !== false)).toBe(true);

    expect(result.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'Sin stock' }),
        expect.objectContaining({ reason: expect.stringContaining('Moneda distinta') }),
      ]),
    );

    const unknownShipping = result.groups[0]?.offers.find((o) => o.shipping === null);
    expect(unknownShipping?.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining('podría superar el tope')]),
    );
  });

  it('devuelve grupos vacíos sin recomendar producto equivocado si ninguna oferta cumple el tope', async () => {
    const { result } = await runFullExecutor({
      goal: 'Buscame una MacBook',
      constraints: { currency: 'USD', maxPrice: 500 },
    });

    expect(result).not.toBeNull();
    if (!result) return;

    expect(result.demo).toBe(true);
    expect(result.groups).toEqual([]);
    expect(result.excluded.length).toBeGreaterThan(0);
    expect(result.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining('No quedaron ofertas compatibles')]),
    );
  });

  it('bloquea pedidos incompatibles para evitar recomendar el producto equivocado', async () => {
    const incompatibleGoals = [
      'Buscame una ThinkPad X1 Carbon y compará precios',
      'Compará precios de iPhone 16 Pro',
      'Quiero una notebook gamer Windows con RTX 4070',
    ];

    for (const goal of incompatibleGoals) {
      const { stoppedAt, result } = await runFullExecutor({ goal });
      expect(result).toBeNull();
      expect(stoppedAt?.key).toBe('parse_request');
      expect(stoppedAt?.outcome.type).toBe('block');
      if (stoppedAt?.outcome.type === 'block') {
        expect(stoppedAt.outcome.reason).toContain('Pedido incompatible');
      }

      expect(() => compareExecutor.finish(makeContext({ goal }))).toThrow(/Pedido incompatible/);
    }
  });

  it('bloquea restricciones inválidas', async () => {
    const { stoppedAt } = await runFullExecutor({
      goal: 'Buscame una MacBook',
      constraints: { maxPrice: -100 },
    });
    expect(stoppedAt?.outcome.type).toBe('block');
  });

  it('pide aclaración ante pedido ambiguo y respeta answers al reanudar', async () => {
    const first = await runFullExecutor({ goal: 'Buscame una notebook para programar' });
    expect(first.result).toBeNull();
    expect(first.stoppedAt?.outcome.type).toBe('ask');

    const confirmed = await runFullExecutor({
      goal: 'Buscame una notebook para programar',
      answers: ['Sí, una MacBook Pro 14 M4 de 16 GB en USD'],
    });
    expect(confirmed.stoppedAt).toBeUndefined();
    expect(confirmed.result?.groups.length).toBe(1);
    expect(confirmed.result?.groups[0]?.currency).toBe('USD');
    expect(confirmed.result?.groups[0]?.label).toContain('MacBook Pro');

    const rejected = await runFullExecutor({
      goal: 'Buscame una notebook para programar',
      answers: ['No, prefiero una Dell XPS con Linux'],
    });
    expect(rejected.result).toBeNull();
    expect(rejected.stoppedAt?.outcome.type).toBe('block');
  });

  it('respeta AbortSignal en pasos y en finish', async () => {
    const controller = new AbortController();
    controller.abort(new Error('Cancelado por usuario'));

    const ctx = makeContext({ signal: controller.signal });
    for (const step of compareExecutor.steps) {
      await expect(step.run(ctx)).rejects.toThrow('Cancelado por usuario');
    }
    expect(() => compareExecutor.finish(ctx)).toThrow('Cancelado por usuario');
  });
});

it('aclara la moneda del tope antes de filtrar y retoma con la respuesta', async () => {
  const constraints = { maxPrice: 2000 };
  const first = await runFullExecutor({ constraints });
  expect(first.stoppedAt?.outcome).toMatchObject({ type: 'ask', question: expect.stringMatching(/ARS.*USD/) });
  const resumed = await runFullExecutor({ constraints, answers: ['En dólares'] });
  expect(resumed.result?.groups.length).toBeGreaterThan(0);
  expect(resumed.result?.groups.every(group => group.currency === 'USD')).toBe(true);
});
