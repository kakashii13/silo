// Clave idempotente (UUID v4) y bloqueo anti-doble toque para crear encargos sin duplicados.
// No persiste pedidos ni claves en el almacenamiento del navegador.
import type { CompareConstraints, EncargoArea } from './encargos.js';

export type EncargoCreatePayload = {
  area: EncargoArea;
  goal: string;
  constraints: CompareConstraints;
};

/** Genera un UUID v4 válido incluso sin contexto seguro (HTTP común, sin crypto.randomUUID). */
export function generateUuidV4(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function canonicalConstraints(c: CompareConstraints): string {
  const required = c.required
    ? Object.keys(c.required)
        .sort()
        .map((k) => [k, c.required![k]])
    : [];
  return JSON.stringify({
    maxPrice: c.maxPrice ?? null,
    currency: c.currency ?? null,
    required,
  });
}

export function encargoRequestFingerprint(p: EncargoCreatePayload): string {
  return JSON.stringify([p.area, p.goal, canonicalConstraints(p.constraints)]);
}

export type EncargoRequestGuard = {
  /** Devuelve el requestId para este intento, o null si ya hay un envío en curso (doble toque). */
  begin(payload: EncargoCreatePayload): string | null;
  /** Limpia el estado tras una creación exitosa para que un pedido posterior igual use otra clave. */
  succeed(): void;
  /** Libera el bloqueo tras un error conservando la clave para reintentar el mismo pedido. */
  fail(): void;
  /** Indica si hay un envío en curso. */
  isInFlight(): boolean;
};

export function createEncargoRequestGuard(uuid: () => string = generateUuidV4): EncargoRequestGuard {
  let inFlight = false;
  let lastFingerprint: string | null = null;
  let lastRequestId: string | null = null;

  return {
    begin(payload) {
      if (inFlight) return null;
      inFlight = true;
      const fp = encargoRequestFingerprint(payload);
      if (fp !== lastFingerprint || !lastRequestId) {
        lastFingerprint = fp;
        lastRequestId = uuid();
      }
      return lastRequestId;
    },
    succeed() {
      inFlight = false;
      lastFingerprint = null;
      lastRequestId = null;
    },
    fail() {
      inFlight = false;
    },
    isInFlight() {
      return inFlight;
    },
  };
}
