/**
 * Ventana de agrupación de ráfagas: junta mensajes enviados seguidos (o álbumes)
 * en un solo lote por clave (chat). Cada mensaje nuevo reinicia la ventana, con un
 * tope máximo para que una conversación larga no quede retenida indefinidamente.
 */
export interface BurstBufferOptions<T, M> {
  windowMs: number;
  /** Tope absoluto desde el primer mensaje del lote. Default: 4 × windowMs. */
  maxWindowMs?: number;
  onFlush: (key: string, items: T[], meta: M) => Promise<void> | void;
  onError?: (err: unknown, key: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface Batch<T, M> {
  items: T[];
  meta: M;
  startedAt: number;
  timer: unknown;
}

export class BurstBuffer<T, M = undefined> {
  private readonly batches = new Map<string, Batch<T, M>>();
  private readonly inFlight = new Set<Promise<void>>();
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly maxWindowMs: number;

  constructor(private readonly opts: BurstBufferOptions<T, M>) {
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
    this.maxWindowMs = opts.maxWindowMs ?? opts.windowMs * 4;
  }

  /**
   * Agrega un elemento al lote de `key`. `makeMeta` sólo se invoca al abrir un lote nuevo
   * (ej. para enviar el "⏳ Procesando..."). Devuelve si abrió un lote nuevo.
   */
  add(key: string, item: T, makeMeta: () => M): { isFirst: boolean; size: number } {
    let batch = this.batches.get(key);
    const isFirst = !batch;
    if (!batch) {
      batch = { items: [], meta: makeMeta(), startedAt: this.now(), timer: undefined };
      this.batches.set(key, batch);
    }
    batch.items.push(item);

    if (batch.timer !== undefined) this.clearTimer(batch.timer);
    const elapsed = this.now() - batch.startedAt;
    const wait = Math.max(0, Math.min(this.opts.windowMs, this.maxWindowMs - elapsed));
    if (wait === 0) {
      batch.timer = undefined;
      void this.flush(key);
    } else {
      batch.timer = this.setTimer(() => void this.flush(key), wait);
    }
    return { isFirst, size: batch.items.length };
  }

  has(key: string): boolean {
    return this.batches.has(key);
  }

  size(key: string): number {
    return this.batches.get(key)?.items.length ?? 0;
  }

  /** Cierra el lote de `key` y ejecuta onFlush. */
  flush(key: string): Promise<void> {
    const batch = this.batches.get(key);
    if (!batch) return Promise.resolve();
    this.batches.delete(key);
    if (batch.timer !== undefined) this.clearTimer(batch.timer);
    const p = (async () => {
      try {
        await this.opts.onFlush(key, batch.items, batch.meta);
      } catch (err) {
        this.opts.onError?.(err, key);
      }
    })();
    this.inFlight.add(p);
    void p.finally(() => this.inFlight.delete(p));
    return p;
  }

  /** Cierra todos los lotes (apagado ordenado) y espera los flushes en curso. */
  async flushAll(): Promise<void> {
    await Promise.all([...this.batches.keys()].map((k) => this.flush(k)));
    await Promise.all([...this.inFlight]);
  }
}
