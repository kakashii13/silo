import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import {
  createJwksFetcher,
  createWebAuthenticator,
  deriveSessionToken,
  parseCookies,
  passesCsrfCheck,
  safeEqual,
  verifyCloudflareJwt,
  type GetKeys,
} from '../src/http/auth.js';
import { makeKeyPair, signJwt } from './helpers/jwt.js';

const TEAM = 'silo-team.cloudflareaccess.com';
const AUD = 'aud-0123456789abcdef';
const NOW = 1_800_000_000;

const keyA = makeKeyPair('key-a');
const keyB = makeKeyPair('key-b');

function claims(over: Record<string, unknown> = {}) {
  return { iss: `https://${TEAM}`, aud: [AUD], exp: NOW + 600, iat: NOW - 10, nbf: NOW - 10, email: 'Yo@Example.com', sub: 'user-1', ...over };
}

const opts = (getKeys: GetKeys = vi.fn(async () => [keyA.jwk]), allowedEmails?: string[]) => ({
  teamDomain: TEAM,
  aud: AUD,
  nowSec: NOW,
  getKeys,
  ...(allowedEmails ? { allowedEmails } : {}),
});

describe('verifyCloudflareJwt', () => {
  it('acepta un JWT RS256 válido y extrae el email en minúsculas', async () => {
    const res = await verifyCloudflareJwt(signJwt(keyA.privateKey, 'key-a', claims()), opts());
    expect(res).toEqual({ ok: true, email: 'yo@example.com', sub: 'user-1' });
  });

  it('acepta aud como string', async () => {
    const res = await verifyCloudflareJwt(signJwt(keyA.privateKey, 'key-a', claims({ aud: AUD })), opts());
    expect(res.ok).toBe(true);
  });

  it('rechaza aud incorrecto', async () => {
    const res = await verifyCloudflareJwt(signJwt(keyA.privateKey, 'key-a', claims({ aud: ['otro-aud-xxxxxxxx'] })), opts());
    expect(res).toEqual({ ok: false, reason: 'aud' });
  });

  it('rechaza iss incorrecto', async () => {
    const res = await verifyCloudflareJwt(signJwt(keyA.privateKey, 'key-a', claims({ iss: 'https://evil.cloudflareaccess.com' })), opts());
    expect(res).toEqual({ ok: false, reason: 'iss' });
  });

  it('rechaza tokens expirados o sin exp', async () => {
    expect(await verifyCloudflareJwt(signJwt(keyA.privateKey, 'key-a', claims({ exp: NOW - 1 })), opts())).toEqual({ ok: false, reason: 'exp' });
    expect(await verifyCloudflareJwt(signJwt(keyA.privateKey, 'key-a', claims({ exp: undefined })), opts())).toEqual({ ok: false, reason: 'exp' });
  });

  it('rechaza nbf en el futuro (más allá de 30 s de tolerancia)', async () => {
    expect((await verifyCloudflareJwt(signJwt(keyA.privateKey, 'key-a', claims({ nbf: NOW + 20 })), opts())).ok).toBe(true);
    expect(await verifyCloudflareJwt(signJwt(keyA.privateKey, 'key-a', claims({ nbf: NOW + 120 })), opts())).toEqual({ ok: false, reason: 'nbf' });
  });

  it('rechaza firma adulterada', async () => {
    const jwt = signJwt(keyA.privateKey, 'key-a', claims());
    const [h, , s] = jwt.split('.');
    const forged = Buffer.from(JSON.stringify(claims({ email: 'atacante@example.com' }))).toString('base64url');
    expect(await verifyCloudflareJwt(`${h}.${forged}.${s}`, opts())).toEqual({ ok: false, reason: 'signature' });
    // Firmado con otra clave pero declarando el kid de A
    expect(await verifyCloudflareJwt(signJwt(keyB.privateKey, 'key-a', claims()), opts())).toEqual({ ok: false, reason: 'signature' });
  });

  it('rechaza alg distinto de RS256 y kid vacío', async () => {
    expect(await verifyCloudflareJwt(signJwt(keyA.privateKey, 'key-a', claims(), { alg: 'HS256' }), opts())).toEqual({ ok: false, reason: 'alg' });
    expect(await verifyCloudflareJwt(signJwt(keyA.privateKey, '', claims()), opts())).toEqual({ ok: false, reason: 'kid' });
    expect(await verifyCloudflareJwt('no.es-un.jwt!', opts())).toEqual({ ok: false, reason: 'malformed' });
  });

  it('aplica la lista de emails permitidos', async () => {
    const jwt = signJwt(keyA.privateKey, 'key-a', claims());
    expect((await verifyCloudflareJwt(jwt, opts(undefined, ['yo@example.com']))).ok).toBe(true);
    expect(await verifyCloudflareJwt(jwt, opts(undefined, ['otro@example.com']))).toEqual({ ok: false, reason: 'email' });
  });

  it('refresca el JWKS una vez si el kid no está (rotación de claves)', async () => {
    const getKeys = vi.fn(async (force: boolean) => (force ? [keyA.jwk, keyB.jwk] : [keyA.jwk]));
    const res = await verifyCloudflareJwt(signJwt(keyB.privateKey, 'key-b', claims()), opts(getKeys));
    expect(res.ok).toBe(true);
    expect(getKeys.mock.calls).toEqual([[false], [true]]);
  });

  it('kid desconocido aun tras refrescar → rechazo', async () => {
    const getKeys = vi.fn(async () => [keyA.jwk]);
    expect(await verifyCloudflareJwt(signJwt(keyB.privateKey, 'key-z', claims()), opts(getKeys))).toEqual({ ok: false, reason: 'kid' });
    expect(getKeys).toHaveBeenCalledTimes(2);
  });
});

describe('createJwksFetcher', () => {
  it('cachea 10 min, deduplica fetches concurrentes y normaliza el dominio', async () => {
    let t = 0;
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ keys: [keyA.jwk, { bogus: true }] }), { status: 200 }));
    const getKeys = createJwksFetcher(`https://${TEAM}/`, { fetch: fetchMock as unknown as typeof fetch, now: () => t });
    const [a, b] = await Promise.all([getKeys(false), getKeys(false)]);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
    t = 5 * 60_000;
    await getKeys(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    t = 11 * 60_000;
    await getKeys(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('si Cloudflare falla, conserva las claves cacheadas', async () => {
    let t = 0;
    let fail = false;
    const fetchMock = vi.fn(async () => (fail ? new Response('x', { status: 503 }) : new Response(JSON.stringify({ keys: [keyA.jwk] }))));
    const getKeys = createJwksFetcher(TEAM, { fetch: fetchMock as unknown as typeof fetch, now: () => t });
    await getKeys(false);
    fail = true;
    t = 60 * 60_000;
    expect(await getKeys(true)).toHaveLength(1);
  });
});

describe('primitivas de sesión', () => {
  it('safeEqual compara sin depender de la longitud', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', 'x')).toBe(false);
  });

  it('deriveSessionToken es determinístico y distinto del token', () => {
    const t = 'un-token-bien-largo-123';
    expect(deriveSessionToken(t)).toBe(deriveSessionToken(t));
    expect(deriveSessionToken(t)).not.toContain(t);
    expect(deriveSessionToken(t)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('parseCookies', () => {
    expect(parseCookies('a=1; silo_session=xyz; b="q%20r"')).toEqual({ a: '1', silo_session: 'xyz', b: 'q r' });
    expect(parseCookies(null)).toEqual({});
  });

  it('CSRF: mutaciones a /api exigen X-Requested-With o Bearer', () => {
    const hdr = (o: Record<string, string>) => new Headers(o);
    expect(passesCsrfCheck('GET', '/api/items', hdr({}))).toBe(true);
    expect(passesCsrfCheck('POST', '/api/captures', hdr({}))).toBe(false);
    expect(passesCsrfCheck('PATCH', '/api/items/x', hdr({ 'X-Requested-With': 'fetch' }))).toBe(true);
    expect(passesCsrfCheck('DELETE', '/api/items/x', hdr({ Authorization: 'Bearer abc' }))).toBe(true);
    expect(passesCsrfCheck('POST', '/api/auth/login', hdr({}))).toBe(true);
    expect(passesCsrfCheck('POST', '/api/auth/logout', hdr({}))).toBe(true);
  });

  it('el autenticador token acepta cookie derivada o Bearer, nada más', async () => {
    const token = 'super-secreto-de-prueba-1234';
    const auth = createWebAuthenticator({ mode: 'token', token });
    const req = (headers: Record<string, string>) => new Request('http://silo.test/api/overview', { headers });
    expect(await auth.authenticate(req({}))).toBeNull();
    expect(await auth.authenticate(req({ cookie: `silo_session=${deriveSessionToken(token)}` }))).toEqual({ method: 'token' });
    expect(await auth.authenticate(req({ cookie: `silo_session=${token}` }))).toBeNull();
    expect(await auth.authenticate(req({ authorization: `Bearer ${token}` }))).toEqual({ method: 'token' });
    expect(await auth.authenticate(req({ authorization: 'Bearer otro' }))).toBeNull();
    expect(auth.sessionCookie(req({ 'x-forwarded-proto': 'https' }))).toContain('; Secure');
    expect(auth.sessionCookie(req({}))).not.toContain('Secure');
    expect(auth.sessionCookie(req({}))).toContain('HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000');
  });

  it('modo off nunca autentica', async () => {
    const auth = createWebAuthenticator({ mode: 'off' });
    expect(await auth.authenticate(new Request('http://x/', { headers: { authorization: 'Bearer x' } }))).toBeNull();
    expect(auth.checkLoginToken('x')).toBe(false);
  });

  it('modo cloudflare lee header o cookie CF_Authorization', async () => {
    const auth = createWebAuthenticator({ mode: 'cloudflare', cloudflare: { teamDomain: TEAM, aud: AUD, getKeys: async () => [keyA.jwk] } });
    const jwt = signJwt(keyA.privateKey, 'key-a', claims({ exp: Math.floor(Date.now() / 1000) + 600, nbf: undefined }));
    expect(await auth.authenticate(new Request('http://x/', { headers: { 'Cf-Access-Jwt-Assertion': jwt } }))).toEqual({ method: 'cloudflare', email: 'yo@example.com' });
    expect(await auth.authenticate(new Request('http://x/', { headers: { cookie: `CF_Authorization=${jwt}` } }))).toEqual({ method: 'cloudflare', email: 'yo@example.com' });
    expect(await auth.authenticate(new Request('http://x/'))).toBeNull();
  });
});

describe('loadConfig · Web App', () => {
  const base = {
    TELEGRAM_BOT_TOKEN: '123456:abcdefghijk',
    ALLOWED_TELEGRAM_USER_ID: '42',
    DATABASE_URL: 'postgres://x@localhost/silo',
    GEMINI_API_KEY: 'k',
  };

  it('WEB_AUTH_MODE es off por defecto', () => {
    const cfg = loadConfig({ ...base });
    expect(cfg.WEB_AUTH_MODE).toBe('off');
    expect(cfg.WEB_TOKEN).toBeUndefined();
    expect(cfg.CF_ACCESS_ALLOWED_EMAILS).toEqual([]);
  });

  it('token exige WEB_TOKEN de ≥ 16 caracteres', () => {
    expect(() => loadConfig({ ...base, WEB_AUTH_MODE: 'token' })).toThrow(/WEB_TOKEN/);
    expect(() => loadConfig({ ...base, WEB_AUTH_MODE: 'token', WEB_TOKEN: 'corto' })).toThrow(/16 caracteres/);
    expect(() => loadConfig({ ...base, WEB_AUTH_MODE: 'token', WEB_TOKEN: '' })).toThrow(/WEB_TOKEN/);
    expect(loadConfig({ ...base, WEB_AUTH_MODE: 'token', WEB_TOKEN: 'x'.repeat(16) }).WEB_TOKEN).toBe('x'.repeat(16));
  });

  it('cloudflare exige team domain y aud', () => {
    expect(() => loadConfig({ ...base, WEB_AUTH_MODE: 'cloudflare' })).toThrow(/CF_ACCESS_TEAM_DOMAIN[\s\S]*CF_ACCESS_AUD/);
    expect(() => loadConfig({ ...base, WEB_AUTH_MODE: 'cloudflare', CF_ACCESS_TEAM_DOMAIN: TEAM })).toThrow(/CF_ACCESS_AUD/);
  });

  it('normaliza el dominio y parsea emails permitidos', () => {
    const cfg = loadConfig({
      ...base,
      WEB_AUTH_MODE: 'cloudflare',
      CF_ACCESS_TEAM_DOMAIN: `https://${TEAM}/`,
      CF_ACCESS_AUD: AUD,
      CF_ACCESS_ALLOWED_EMAILS: ' Yo@Example.com, ,otra@example.com ',
    });
    expect(cfg.CF_ACCESS_TEAM_DOMAIN).toBe(TEAM);
    expect(cfg.CF_ACCESS_ALLOWED_EMAILS).toEqual(['yo@example.com', 'otra@example.com']);
  });

  it('rechaza modos desconocidos', () => {
    expect(() => loadConfig({ ...base, WEB_AUTH_MODE: 'abierto' })).toThrow(/WEB_AUTH_MODE/);
  });
});
