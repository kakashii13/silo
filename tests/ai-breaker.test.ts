import { describe, expect, it, vi } from 'vitest';
import { createModelBreaker } from '../src/ai/breaker.js';
import { AiBudgetError } from '../src/ai/errors.js';
import { withModelFallback } from '../src/ai/service.js';
import { silentLogger } from '../src/logger.js';

const MIN = 60_000;
const models = [{ name: 'flash', model: 'flash' }, { name: 'lite', model: 'lite' }];
const timeout = () => Object.assign(new Error('x'), { name: 'TimeoutError' });
const http = (statusCode: number) => Object.assign(new Error('x'), { statusCode });

function setup() {
  let t = 1_000;
  const breaker = createModelBreaker(() => t);
  const names = () => breaker.available(models).map((m) => m.name);
  return { breaker, names, advance: (ms: number) => { t += ms; } };
}

describe('suspensión de modelos', () => {
  it('tras tres fallos seguidos deja de llamar al modelo y responde el siguiente', async () => {
    const { breaker } = setup();
    const run = vi.fn(async (m: string) => {
      if (m === 'flash') throw timeout();
      return 'ok';
    });
    for (let i = 0; i < 5; i++) await expect(withModelFallback(models, run, silentLogger, 't', breaker)).resolves.toBe('ok');
    expect(run.mock.calls.filter(([m]) => m === 'flash')).toHaveLength(3);
    expect(run.mock.calls.filter(([m]) => m === 'lite')).toHaveLength(5);
  });

  it('un acierto entre medio reinicia la cuenta', () => {
    const { breaker, names } = setup();
    breaker.failed('flash', http(503));
    breaker.failed('flash', http(503));
    breaker.succeeded('flash');
    breaker.failed('flash', http(503));
    expect(names()).toEqual(['flash', 'lite']);
  });

  it('vencida la pausa prueba una vez y, si falla, la duplica hasta seis horas', () => {
    const { breaker, names, advance } = setup();
    breaker.failed('flash', http(429));
    breaker.failed('flash', http(429));
    const pauses = Array.from({ length: 6 }, () => {
      const pause = breaker.failed('flash', http(429))!;
      expect(names()).toEqual(['lite']);
      advance(pause);
      expect(names()).toEqual(['flash', 'lite']);
      return pause / MIN;
    });
    expect(pauses).toEqual([30, 60, 120, 240, 360, 360]);
  });

  it('fallos simultáneos no alargan la suspensión', () => {
    const { breaker } = setup();
    expect(Array.from({ length: 6 }, () => breaker.failed('flash', timeout()))).toEqual([null, null, 30 * MIN, null, null, null]);
  });

  it.each([['presupuesto', new AiBudgetError('x')], ['autenticación', http(401)], ['pedido inválido', http(400)], ['red', Object.assign(new Error('x'), { code: 'ECONNRESET' })]])(
    'no suspende por %s', (_name, err) => {
      const { breaker, names } = setup();
      for (let i = 0; i < 5; i++) breaker.failed('flash', err);
      expect(names()).toEqual(['flash', 'lite']);
    });

  it('si están todos suspendidos los intenta igual', () => {
    const { breaker, names } = setup();
    for (const m of ['flash', 'lite']) for (let i = 0; i < 3; i++) breaker.failed(m, http(503));
    expect(names()).toEqual(['flash', 'lite']);
  });
});
