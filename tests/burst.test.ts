import { describe, expect, it, vi } from 'vitest';
import { BurstBuffer } from '../src/ingest/burst.js';

function setup(windowMs = 8000, maxWindowMs?: number) {
  let now = 0;
  const timers: Array<{ fn: () => void; at: number; id: number; cleared: boolean }> = [];
  let nextId = 0;
  const flushed: Array<{ key: string; items: string[]; meta: number }> = [];
  const buffer = new BurstBuffer<string, number>({
    windowMs,
    ...(maxWindowMs !== undefined ? { maxWindowMs } : {}),
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { fn, at: now + ms, id: nextId++, cleared: false };
      timers.push(t);
      return t.id;
    },
    clearTimer: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    onFlush: (key, items, meta) => {
      flushed.push({ key, items, meta });
    },
  });
  const advance = async (ms: number) => {
    now += ms;
    for (const t of timers) {
      if (!t.cleared && t.at <= now) {
        t.cleared = true;
        t.fn();
      }
    }
    await Promise.resolve();
    await Promise.resolve();
  };
  return { buffer, flushed, advance };
}

describe('BurstBuffer (ventana de ráfagas)', () => {
  it('agrupa mensajes seguidos en un solo lote y crea meta una sola vez', async () => {
    const { buffer, flushed, advance } = setup();
    const makeMeta = vi.fn(() => 7);
    expect(buffer.add('chat', 'a', makeMeta).isFirst).toBe(true);
    await advance(3000);
    expect(buffer.add('chat', 'b', makeMeta).isFirst).toBe(false);
    await advance(3000);
    buffer.add('chat', 'c', makeMeta);
    await advance(7999);
    expect(flushed).toHaveLength(0);
    await advance(1);
    expect(flushed).toEqual([{ key: 'chat', items: ['a', 'b', 'c'], meta: 7 }]);
    expect(makeMeta).toHaveBeenCalledTimes(1);
  });

  it('mensajes separados por más que la ventana generan lotes distintos', async () => {
    const { buffer, flushed, advance } = setup(1000);
    buffer.add('chat', 'a', () => 1);
    await advance(1000);
    buffer.add('chat', 'b', () => 2);
    await advance(1000);
    expect(flushed.map((f) => f.items)).toEqual([['a'], ['b']]);
    expect(flushed.map((f) => f.meta)).toEqual([1, 2]);
  });

  it('separa lotes por chat', async () => {
    const { buffer, flushed, advance } = setup(1000);
    buffer.add('A', 'a1', () => 0);
    buffer.add('B', 'b1', () => 0);
    buffer.add('A', 'a2', () => 0);
    await advance(1000);
    expect(flushed.find((f) => f.key === 'A')?.items).toEqual(['a1', 'a2']);
    expect(flushed.find((f) => f.key === 'B')?.items).toEqual(['b1']);
  });

  it('respeta el tope máximo aunque sigan llegando mensajes', async () => {
    const { buffer, flushed, advance } = setup(1000, 2500);
    buffer.add('c', '1', () => 0);
    await advance(900);
    buffer.add('c', '2', () => 0);
    await advance(900);
    buffer.add('c', '3', () => 0); // elapsed 1800 → espera sólo 700
    await advance(700);
    expect(flushed).toHaveLength(1);
    expect(flushed[0]!.items).toEqual(['1', '2', '3']);
  });

  it('ventana 0 procesa inmediatamente', async () => {
    const { buffer, flushed, advance } = setup(0, 0);
    buffer.add('c', 'x', () => 0);
    await advance(0);
    expect(flushed).toHaveLength(1);
  });

  it('flushAll cierra todo (apagado ordenado) y errores no rompen el buffer', async () => {
    const onError = vi.fn();
    const buffer = new BurstBuffer<string, null>({
      windowMs: 60_000,
      onFlush: (key) => {
        if (key === 'bad') throw new Error('boom');
      },
      onError,
    });
    buffer.add('ok', 'a', () => null);
    buffer.add('bad', 'b', () => null);
    await buffer.flushAll();
    expect(buffer.has('ok')).toBe(false);
    expect(onError).toHaveBeenCalledOnce();
  });
});
