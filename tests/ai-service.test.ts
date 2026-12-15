import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAiService, isTransientAiError, withModelFallback, type NamedModel } from '../src/ai/service.js';
import { loadConfig } from '../src/config.js';
import { silentLogger } from '../src/logger.js';

function httpError(statusCode: number, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(`HTTP ${statusCode}`), { name: 'AI_APICallError', statusCode, ...extra });
}

function namedError(name: string): Error {
  return Object.assign(new Error('aborted'), { name });
}

describe('isTransientAiError', () => {
  it.each([503, 429, 500, 502, 504, 408, 404])('true para HTTP %i', (code) => {
    expect(isTransientAiError(httpError(code))).toBe(true);
  });

  it('true con isRetryable: true', () => {
    expect(isTransientAiError(Object.assign(new Error('boom'), { isRetryable: true }))).toBe(true);
  });

  it('true para TimeoutError y AbortError', () => {
    expect(isTransientAiError(namedError('TimeoutError'))).toBe(true);
    expect(isTransientAiError(namedError('AbortError'))).toBe(true);
  });

  it('true si el error transitorio viene envuelto en cause', () => {
    const wrapped = new Error('No se pudo generar', { cause: httpError(503) });
    expect(isTransientAiError(wrapped)).toBe(true);
  });

  it('true para errores de red de fetch', () => {
    expect(isTransientAiError(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) }))).toBe(true);
  });

  it.each([400, 401, 403])('false para HTTP %i', (code) => {
    expect(isTransientAiError(httpError(code))).toBe(false);
  });

  it('false para errores no transitorios', () => {
    expect(isTransientAiError(new Error('schema mismatch'))).toBe(false);
  });

  it('no se cuelga con causas cíclicas', () => {
    const a: Error & { cause?: unknown } = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect(isTransientAiError(a)).toBe(false);
  });
});

describe('withModelFallback', () => {
  const models: NamedModel<string>[] = [
    { name: 'primary', model: 'm0' },
    { name: 'fallback-1', model: 'm1' },
    { name: 'fallback-2', model: 'm2' },
  ];

  it('usa el primario si responde', async () => {
    const run = vi.fn(async (model: string) => `ok:${model}`);
    await expect(withModelFallback(models, run, silentLogger, 'test')).resolves.toBe('ok:m0');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('primario 503 → fallback 1 responde', async () => {
    const run = vi.fn(async (model: string, _name: string) => {
      if (model === 'm0') throw httpError(503);
      return `ok:${model}`;
    });
    await expect(withModelFallback(models, run, silentLogger, 'test')).resolves.toBe('ok:m1');
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.map((c) => c[1])).toEqual(['primary', 'fallback-1']);
  });

  it('primario 503 + fallback 1 429 → fallback 2 responde', async () => {
    const run = vi.fn(async (model: string) => {
      if (model === 'm0') throw httpError(503);
      if (model === 'm1') throw httpError(429);
      return `ok:${model}`;
    });
    await expect(withModelFallback(models, run, silentLogger, 'test')).resolves.toBe('ok:m2');
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('primario 401 → relanza sin probar fallbacks', async () => {
    const err = httpError(401);
    const run = vi.fn(async () => {
      throw err;
    });
    await expect(withModelFallback(models, run, silentLogger, 'test')).rejects.toBe(err);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('todos fallan transitoriamente → relanza el último error', async () => {
    const last = httpError(504);
    const run = vi.fn(async (model: string) => {
      if (model === 'm2') throw last;
      throw httpError(503);
    });
    await expect(withModelFallback(models, run, silentLogger, 'test')).rejects.toBe(last);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('falla sin modelos', async () => {
    await expect(withModelFallback([], async () => 1, silentLogger, 'test')).rejects.toThrow();
  });
});

describe('loadConfig: fallback y timeout de IA', () => {
  const base = {
    TELEGRAM_BOT_TOKEN: '123456:abcdefghij',
    ALLOWED_TELEGRAM_USER_ID: '42',
    DATABASE_URL: 'postgres://x@localhost/db',
    GEMINI_API_KEY: 'test-key',
  };

  it('defaults', () => {
    const cfg = loadConfig({ ...base });
    expect(cfg.GEMINI_FALLBACK_MODELS).toEqual(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
    expect(cfg.LLM_TIMEOUT_MS).toBe(30_000);
  });

  it('vacío desactiva el fallback', () => {
    expect(loadConfig({ ...base, GEMINI_FALLBACK_MODELS: '' }).GEMINI_FALLBACK_MODELS).toEqual([]);
  });

  it('lista custom con espacios', () => {
    expect(loadConfig({ ...base, GEMINI_FALLBACK_MODELS: ' a , b ,, c ' }).GEMINI_FALLBACK_MODELS).toEqual(['a', 'b', 'c']);
  });

  it('LLM_TIMEOUT_MS custom', () => {
    expect(loadConfig({ ...base, LLM_TIMEOUT_MS: '45000' }).LLM_TIMEOUT_MS).toBe(45_000);
  });
});

describe('createAiService.embedMany', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const cfg = () =>
    loadConfig({
      TELEGRAM_BOT_TOKEN: '123456:abcdefghij',
      ALLOWED_TELEGRAM_USER_ID: '42',
      DATABASE_URL: 'postgres://x@localhost/db',
      LLM_PROVIDER: 'ollama',
      OLLAMA_BASE_URL: 'http://ollama.test/v1',
      OLLAMA_EMBEDDING_MODEL: 'embed-test',
    });

  it('procesa en lotes de 16 y devuelve null sólo para el lote que falla', async () => {
    const batchSizes: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        batchSizes.push(body.input.length);
        if (batchSizes.length === 2) return new Response(JSON.stringify({ error: { message: 'bad request' } }), { status: 400 });
        const dims = batchSizes.length === 3 ? 10 : 768; // tercer lote: dimensión inválida
        return new Response(
          JSON.stringify({ data: body.input.map((_, i) => ({ index: i, embedding: new Array(dims).fill(0.1) })), usage: { prompt_tokens: 1 } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    const ai = createAiService(cfg(), silentLogger);
    const texts = Array.from({ length: 40 }, (_, i) => `chunk ${i}`);
    const out = await ai.embedMany!(texts, 'document');
    expect(batchSizes).toEqual([16, 16, 8]);
    expect(out).toHaveLength(40);
    expect(out.slice(0, 16).every((v) => v?.length === 768)).toBe(true);
    expect(out.slice(16).every((v) => v === null)).toBe(true);
  });
});
