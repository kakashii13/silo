// Autorización explícita de propietario para Compras (por defecto apagado, fail-closed).
import { createHash, timingSafeEqual } from 'node:crypto';
import { safeEqual, type AuthIdentity } from '../http/auth.js';

export const COMPRAS_OWNER_KEY_RE = /^compras:v1:[a-f0-9]{64}$/;

export function isValidComprasOwnerKey(value: string | undefined): value is string {
  return typeof value === 'string' && COMPRAS_OWNER_KEY_RE.test(value);
}

function exactKeyEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export interface ComprasAccessConfig {
  /** Apagado por defecto: requiere activación explícita. */
  enabled: boolean;
  /** Email explícito del propietario para sesiones Cloudflare Access (en minúsculas). */
  ownerEmail?: string;
  /**
   * Identificador explícito `compras:v1:<64 hex>` del propietario para sesiones Cloudflare Access.
   * Verifica `comprasOwnerKey(identity.email)` por igualdad exacta en tiempo constante, sin recuperar el email.
   */
  ownerKey?: string;
  /** Clave explícita de propietario en PostgreSQL (si se omite, se deriva de ownerEmail). */
  ownerId?: string;
  /**
   * Un token compartido no distingue titulares: se rechaza por defecto.
   * Sólo se habilita si el operador lo autoriza explícitamente junto con ownerId.
   */
  allowTokenOwner?: boolean;
}

export type ComprasAuthDecision =
  | { ok: true; owner: string }
  | { ok: false; status: 403 | 404; error: string };

/** Deriva una clave estable y no reversible para el propietario a partir de su email. */
export function comprasOwnerKey(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!normalized) throw new Error('Email de propietario vacío');
  return 'compras:v1:' + createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * Resuelve si la identidad autenticada puede acceder a Compras.
 * Nunca usa el ámbito elegido en pantalla como autorización y siempre rechaza `none`.
 */
export function authorizeComprasIdentity(
  identity: AuthIdentity | undefined,
  cfg: ComprasAccessConfig | undefined,
): ComprasAuthDecision {
  if (!cfg?.enabled) {
    return { ok: false, status: 404, error: 'Compras no está habilitado' };
  }

  const rawOwnerKey = cfg.ownerKey;
  const expectedKey = rawOwnerKey?.trim();
  if (rawOwnerKey !== undefined && !isValidComprasOwnerKey(expectedKey)) {
    return { ok: false, status: 403, error: 'Configuración de propietario de Compras inválida' };
  }

  const expectedEmail = cfg.ownerEmail?.trim().toLowerCase();
  const explicitOwnerId = cfg.ownerId?.trim();

  // Fail-closed ante cualquier conflicto entre ownerKey y otras opciones.
  if (expectedKey) {
    if (expectedEmail && !exactKeyEqual(comprasOwnerKey(expectedEmail), expectedKey)) {
      return { ok: false, status: 403, error: 'Configuración de propietario de Compras en conflicto' };
    }
    if (explicitOwnerId && !exactKeyEqual(explicitOwnerId, expectedKey)) {
      return { ok: false, status: 403, error: 'Configuración de propietario de Compras en conflicto' };
    }
    if (cfg.allowTokenOwner) {
      return { ok: false, status: 403, error: 'Configuración de propietario de Compras en conflicto' };
    }
  }

  if (!identity || identity.method === 'none') {
    return { ok: false, status: 403, error: 'Compras requiere una sesión autenticada de propietario' };
  }

  if (identity.method === 'cloudflare') {
    const actualEmail = identity.email?.trim().toLowerCase();
    if (!actualEmail) {
      return { ok: false, status: 403, error: 'Acceso a Compras restringido al propietario configurado' };
    }
    if (expectedEmail) {
      if (!safeEqual(actualEmail, expectedEmail)) {
        return { ok: false, status: 403, error: 'Acceso a Compras restringido al propietario configurado' };
      }
      if (expectedKey) {
        const actualKey = comprasOwnerKey(actualEmail);
        if (!exactKeyEqual(actualKey, expectedKey)) {
          return { ok: false, status: 403, error: 'Acceso a Compras restringido al propietario configurado' };
        }
        return { ok: true, owner: expectedKey };
      }
      const owner = explicitOwnerId || comprasOwnerKey(expectedEmail);
      return { ok: true, owner };
    }
    if (expectedKey) {
      const actualKey = comprasOwnerKey(actualEmail);
      if (!exactKeyEqual(actualKey, expectedKey)) {
        return { ok: false, status: 403, error: 'Acceso a Compras restringido al propietario configurado' };
      }
      return { ok: true, owner: expectedKey };
    }
    return { ok: false, status: 403, error: 'Acceso a Compras restringido al propietario configurado' };
  }

  if (identity.method === 'token') {
    if (expectedKey) {
      return {
        ok: false,
        status: 403,
        error: 'El acceso por token compartido no está permitido con clave de propietario',
      };
    }
    if (!cfg.allowTokenOwner || !explicitOwnerId) {
      return {
        ok: false,
        status: 403,
        error: 'El acceso por token compartido no distingue titulares; vinculá un propietario explícito',
      };
    }
    return { ok: true, owner: explicitOwnerId };
  }

  return { ok: false, status: 403, error: 'Identidad no autorizada para Compras' };
}
