// Autenticación de la Web App (PWA). Fail-closed: ante cualquier duda, no autenticado.
// Sólo usa node:crypto y fetch nativo (cero dependencias).
import { createHash, createHmac, createPublicKey, timingSafeEqual, verify, type JsonWebKeyInput } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';

export const SESSION_COOKIE = 'silo_session';
export const CF_JWT_HEADER = 'Cf-Access-Jwt-Assertion';
export const CF_JWT_COOKIE = 'CF_Authorization';
const SESSION_MAX_AGE_S = 30 * 24 * 3600; // 2592000
const SESSION_CONTEXT = 'silo-web-session-v1';
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_TIMEOUT_MS = 5_000;
/** Mínimo entre refrescos forzados (kid desconocido) para no martillar a Cloudflare con JWT basura. */
const JWKS_FORCE_MIN_INTERVAL_MS = 30_000;
const NBF_SKEW_S = 30;

export type WebAuthMode = 'off' | 'token' | 'cloudflare' | 'none';

/** Clave pública del JWKS de Cloudflare Access (RSA). */
export type JwksKey = {
  kid: string;
  kty: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  [k: string]: unknown;
};

export type GetKeys = (forceRefresh: boolean) => Promise<JwksKey[]>;

export interface WebAuthConfig {
  mode: WebAuthMode;
  /** Modo token: secreto compartido (≥ 16 caracteres). */
  token?: string;
  /** Modo cloudflare. */
  cloudflare?: {
    teamDomain: string;
    aud: string;
    allowedEmails?: string[];
    /** Override para tests: proveedor de claves JWKS. */
    getKeys?: GetKeys;
  };
}

export type AuthIdentity = {
  method: 'token' | 'cloudflare' | 'none';
  email?: string;
};

export interface WebAuthenticator {
  readonly mode: WebAuthMode;
  /** Devuelve la identidad o null si la request no está autenticada. Nunca lanza. */
  authenticate(req: Request): Promise<AuthIdentity | null>;
  /** Modo token: ¿el token de login es correcto? (siempre false en otros modos). */
  checkLoginToken(candidate: string): boolean;
  /** Header Set-Cookie para una sesión nueva (modo token). */
  sessionCookie(req: Request): string;
  /** Header Set-Cookie que borra la sesión. */
  clearSessionCookie(req: Request): string;
}

// ---------------------------------------------------------------------------
// Primitivas
// ---------------------------------------------------------------------------

export function deriveSessionToken(token: string): string {
  return createHmac('sha256', token).update(SESSION_CONTEXT).digest('hex');
}

/** Comparación en tiempo constante que no filtra la longitud (hashea ambos lados). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name || name in out) continue;
    let value = part.slice(idx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function isSecureRequest(req: Request): boolean {
  return req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase() === 'https' || req.url.startsWith('https://');
}

function cookieAttrs(req: Request, maxAge: number): string {
  return `HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${isSecureRequest(req) ? '; Secure' : ''}`;
}

export function normalizeDomain(domain: string): string {
  return domain.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
}

function bearerToken(req: Request): string | null {
  const h = req.headers.get('authorization');
  const m = h ? /^Bearer\s+(.+)$/i.exec(h.trim()) : null;
  return m ? m[1]!.trim() : null;
}

// ---------------------------------------------------------------------------
// Cloudflare Access (JWT RS256)
// ---------------------------------------------------------------------------

export interface VerifyJwtOptions {
  teamDomain: string;
  aud: string;
  allowedEmails?: string[];
  nowSec?: number;
  getKeys: GetKeys;
}

export type VerifyJwtResult = { ok: true; email?: string; sub?: string } | { ok: false; reason: string };

function decodeSegment(seg: string): Record<string, unknown> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(seg)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function verifyCloudflareJwt(jwt: string, opts: VerifyJwtOptions): Promise<VerifyJwtResult> {
  const parts = jwt.trim().split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed' };
  const [h, p, s] = parts as [string, string, string];
  const header = decodeSegment(h);
  const payload = decodeSegment(p);
  if (!header || !payload || !/^[A-Za-z0-9_-]+$/.test(s)) return { ok: false, reason: 'malformed' };
  if (header.alg !== 'RS256') return { ok: false, reason: 'alg' };
  const kid = typeof header.kid === 'string' ? header.kid : '';
  if (!kid) return { ok: false, reason: 'kid' };

  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (payload.iss !== `https://${normalizeDomain(opts.teamDomain)}`) return { ok: false, reason: 'iss' };
  const aud = payload.aud;
  const audOk = typeof aud === 'string' ? aud === opts.aud : Array.isArray(aud) && aud.includes(opts.aud);
  if (!audOk) return { ok: false, reason: 'aud' };
  if (typeof payload.exp !== 'number' || !(nowSec < payload.exp)) return { ok: false, reason: 'exp' };
  if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf > nowSec + NBF_SKEW_S)) {
    return { ok: false, reason: 'nbf' };
  }
  const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined;
  if (opts.allowedEmails?.length && (!email || !opts.allowedEmails.includes(email))) return { ok: false, reason: 'email' };

  let key: JwksKey | undefined;
  try {
    key = (await opts.getKeys(false)).find((k) => k.kid === kid);
    if (!key) key = (await opts.getKeys(true)).find((k) => k.kid === kid);
  } catch {
    return { ok: false, reason: 'jwks' };
  }
  if (!key) return { ok: false, reason: 'kid' };

  try {
    const publicKey = createPublicKey({ key: key as unknown as JsonWebKeyInput['key'], format: 'jwk' });
    const valid = verify('RSA-SHA256', Buffer.from(`${h}.${p}`, 'utf8'), publicKey, Buffer.from(s, 'base64url'));
    if (!valid) return { ok: false, reason: 'signature' };
  } catch {
    return { ok: false, reason: 'signature' };
  }
  return { ok: true, ...(email ? { email } : {}), ...(typeof payload.sub === 'string' ? { sub: payload.sub } : {}) };
}

/** Descarga y cachea (10 min) el JWKS del team de Cloudflare Access; deduplica fetches en vuelo. */
export function createJwksFetcher(
  teamDomain: string,
  deps: { fetch?: typeof fetch; now?: () => number } = {},
): GetKeys {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const url = `https://${normalizeDomain(teamDomain)}/cdn-cgi/access/certs`;
  let cache: { keys: JwksKey[]; at: number } | null = null;
  let inflight: Promise<JwksKey[]> | null = null;

  const load = (): Promise<JwksKey[]> => {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const res = await doFetch(url, { signal: AbortSignal.timeout(JWKS_TIMEOUT_MS), headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error(`JWKS HTTP ${res.status}`);
        const body = (await res.json()) as { keys?: unknown };
        const keys = Array.isArray(body.keys)
          ? body.keys.filter((k): k is JwksKey => Boolean(k) && typeof (k as JwksKey).kid === 'string' && typeof (k as JwksKey).kty === 'string')
          : [];
        cache = { keys, at: now() };
        return keys;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };

  return async (forceRefresh) => {
    const age = cache ? now() - cache.at : Number.POSITIVE_INFINITY;
    if (cache && (forceRefresh ? age < JWKS_FORCE_MIN_INTERVAL_MS : age < JWKS_TTL_MS)) return cache.keys;
    try {
      return await load();
    } catch (err) {
      // Si Cloudflare no responde, seguimos con las claves que ya teníamos (si hay).
      if (cache) return cache.keys;
      throw err;
    }
  };
}

// ---------------------------------------------------------------------------
// Autenticador
// ---------------------------------------------------------------------------

export function createWebAuthenticator(cfg: WebAuthConfig): WebAuthenticator {
  const mode = cfg.mode;
  const token = cfg.token ?? '';
  const sessionValue = token ? deriveSessionToken(token) : '';
  const cf = cfg.cloudflare;
  const getKeys: GetKeys | null = cf ? (cf.getKeys ?? createJwksFetcher(cf.teamDomain)) : null;
  const allowedEmails = (cf?.allowedEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean);

  if (mode === 'token' && token.length < 16) throw new Error('WEB_AUTH_MODE=token requiere WEB_TOKEN (≥ 16 caracteres)');
  if (mode === 'cloudflare' && (!cf?.teamDomain || !cf.aud)) {
    throw new Error('WEB_AUTH_MODE=cloudflare requiere CF_ACCESS_TEAM_DOMAIN y CF_ACCESS_AUD');
  }

  return {
    mode,
    async authenticate(req) {
      try {
        switch (mode) {
          case 'off':
            return null;
          case 'none':
            return { method: 'none' };
          case 'token': {
            const cookie = parseCookies(req.headers.get('cookie'))[SESSION_COOKIE];
            if (cookie && safeEqual(cookie, sessionValue)) return { method: 'token' };
            const bearer = bearerToken(req);
            if (bearer && safeEqual(bearer, token)) return { method: 'token' };
            return null;
          }
          case 'cloudflare': {
            if (!cf || !getKeys) return null;
            const jwt = req.headers.get(CF_JWT_HEADER) ?? parseCookies(req.headers.get('cookie'))[CF_JWT_COOKIE];
            if (!jwt) return null;
            const res = await verifyCloudflareJwt(jwt, { teamDomain: cf.teamDomain, aud: cf.aud, allowedEmails, getKeys });
            return res.ok ? { method: 'cloudflare', ...(res.email ? { email: res.email } : {}) } : null;
          }
        }
      } catch {
        return null;
      }
    },
    checkLoginToken(candidate) {
      return mode === 'token' && candidate.length > 0 && safeEqual(candidate, token);
    },
    sessionCookie(req) {
      return `${SESSION_COOKIE}=${sessionValue}; ${cookieAttrs(req, SESSION_MAX_AGE_S)}`;
    },
    clearSessionCookie(req) {
      return `${SESSION_COOKIE}=; ${cookieAttrs(req, 0)}`;
    },
  };
}

// ---------------------------------------------------------------------------
// CSRF y headers de seguridad
// ---------------------------------------------------------------------------

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const CSRF_EXEMPT = new Set(['/api/auth/login', '/api/auth/logout']);

/**
 * Las requests mutantes a /api/* (salvo login/logout) deben traer `X-Requested-With: fetch`
 * (un header que un formulario cross-site no puede mandar sin preflight CORS) o un Bearer token.
 */
export function passesCsrfCheck(method: string, path: string, headers: Headers): boolean {
  if (!MUTATING.has(method.toUpperCase())) return true;
  if (!path.startsWith('/api/') || CSRF_EXEMPT.has(path)) return true;
  if (headers.get('x-requested-with')?.toLowerCase() === 'fetch') return true;
  return /^Bearer\s+\S+/i.test(headers.get('authorization')?.trim() ?? '');
}

export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'";

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  if (c.req.path.startsWith('/api/') && !c.res.headers.get('Cache-Control')) c.header('Cache-Control', 'no-store');
};
