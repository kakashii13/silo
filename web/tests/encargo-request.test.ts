import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEncargoRequestGuard, encargoRequestFingerprint, generateUuidV4 } from '../src/lib/encargoRequest';

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('generateUuidV4', () => {
  it('genera un UUID v4 válido con crypto.randomUUID', () => {
    const id = generateUuidV4();
    expect(id).toMatch(UUID_V4_RE);
  });

  it('usa crypto.getRandomValues cuando falta crypto.randomUUID (HTTP común)', () => {
    const getRandomValues = vi.fn((arr: Uint8Array) => {
      for (let i = 0; i < arr.length; i++) arr[i] = (i * 17 + 5) & 0xff;
      return arr;
    });
    vi.stubGlobal('crypto', { getRandomValues });

    const id = generateUuidV4();
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(id).toMatch(UUID_V4_RE);
  });
});

describe('createEncargoRequestGuard', () => {
  it('conserva la clave al reintentar el mismo pedido tras un error', () => {
    let n = 0;
    const guard = createEncargoRequestGuard(() => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`);

    const first = guard.begin({ area: 'personal', goal: 'MacBook Air', constraints: { maxPrice: 1500, currency: 'USD', required: { ram: '16 GB', disco: '512 GB' } } });
    expect(first).toBe('00000000-0000-4000-8000-000000000001');
    guard.fail();

    const retry = guard.begin({ area: 'personal', goal: 'MacBook Air', constraints: { maxPrice: 1500, currency: 'USD', required: { disco: '512 GB', ram: '16 GB' } } });
    expect(retry).toBe(first);
  });

  it('cambia la clave si cambia el texto, las restricciones o el ámbito', () => {
    let n = 0;
    const guard = createEncargoRequestGuard(() => `id-${++n}`);

    const a = guard.begin({ area: 'personal', goal: 'MacBook Air', constraints: {} });
    guard.fail();
    const b = guard.begin({ area: 'personal', goal: 'MacBook Pro', constraints: {} });
    guard.fail();
    const c = guard.begin({ area: 'personal', goal: 'MacBook Pro', constraints: { maxPrice: 2000, currency: 'USD' } });
    guard.fail();
    const d = guard.begin({ area: 'work', goal: 'MacBook Pro', constraints: { maxPrice: 2000, currency: 'USD' } });

    expect(new Set([a, b, c, d]).size).toBe(4);
  });

  it('cambia la clave después de una creación exitosa', () => {
    let n = 0;
    const guard = createEncargoRequestGuard(() => `id-${++n}`);
    const payload = { area: 'work' as const, goal: 'Monitor 27', constraints: {} };

    const first = guard.begin(payload);
    guard.succeed();
    const second = guard.begin(payload);

    expect(first).toBe('id-1');
    expect(second).toBe('id-2');
  });

  it('bloquea el doble toque mientras hay un envío en curso', () => {
    let n = 0;
    const guard = createEncargoRequestGuard(() => `id-${++n}`);
    const payload = { area: 'personal' as const, goal: 'Silla', constraints: {} };

    expect(guard.begin(payload)).toBe('id-1');
    expect(guard.isInFlight()).toBe(true);
    expect(guard.begin(payload)).toBeNull();
    guard.fail();
    expect(guard.isInFlight()).toBe(false);
    expect(guard.begin(payload)).toBe('id-1');
  });

  it('no toca localStorage ni sessionStorage', () => {
    const getItem = vi.fn();
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem, setItem });
    vi.stubGlobal('sessionStorage', { getItem, setItem });

    const guard = createEncargoRequestGuard();
    guard.begin({ area: 'personal', goal: 'Notebook', constraints: {} });
    guard.fail();
    guard.begin({ area: 'personal', goal: 'Notebook', constraints: {} });
    guard.succeed();

    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(encargoRequestFingerprint({ area: 'personal', goal: 'a', constraints: {} })).not.toBe(
      encargoRequestFingerprint({ area: 'work', goal: 'a', constraints: {} }),
    );
  });
});
