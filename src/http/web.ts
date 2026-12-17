// Sirve el frontend compilado por Vite (dist/web): shell + assets hasheados en /assets/*.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context, Hono } from 'hono';
import type { WebServices } from './api.js';

/**
 * Producción: dist/http/web.js → dist/web/.
 * Desarrollo/tests (src/http/web.ts): cae a dist/web/ en la raíz del repo (requiere `pnpm build`).
 */
function resolveWebDir(): URL {
  const prod = new URL('../web/', import.meta.url);
  if (existsSync(fileURLToPath(new URL('index.html', prod)))) return prod;
  return new URL('../../dist/web/', import.meta.url);
}

const WEB_DIR = resolveWebDir();

/** Archivos raíz (no hasheados): ruta pública → [archivo, content-type]. Siempre `no-cache`. */
const ROOT_FILES: Record<string, readonly [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/esfera-180.png': ['esfera-180.png', 'image/png'],
  '/esfera-192.png': ['esfera-192.png', 'image/png'],
  '/esfera-512.png': ['esfera-512.png', 'image/png'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
};

/** Lista blanca de extensiones servibles desde /assets/*. */
const ASSET_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const ASSET_NAME_RE = /^[A-Za-z0-9._-]+$/;

export function webAssetPath(file: string): string {
  return fileURLToPath(new URL(file, WEB_DIR));
}

export function mountWebRoutes(app: Hono, s: WebServices): void {
  const cache = new Map<string, Uint8Array<ArrayBuffer>>();
  const load = async (file: string): Promise<Uint8Array<ArrayBuffer>> => {
    const hit = cache.get(file);
    if (hit) return hit;
    const data = new Uint8Array(await readFile(webAssetPath(file)));
    cache.set(file, data);
    return data;
  };

  /** En modo cloudflare todo el frontend exige un JWT válido (fail-closed). */
  const denied = async (c: Context): Promise<boolean> =>
    s.auth.mode === 'cloudflare' && !(await s.auth.authenticate(c.req.raw));

  for (const [path, [file, type]] of Object.entries(ROOT_FILES)) {
    app.get(path, async (c) => {
      if (await denied(c)) return c.text('No autenticado', 401);
      let data: Uint8Array<ArrayBuffer>;
      try {
        data = await load(file);
      } catch (err) {
        s.logger.error({ err, file }, 'Archivo web no encontrado (¿falta `pnpm build`?)');
        return c.text('No encontrado', 404);
      }
      const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'no-cache' };
      if (file === 'sw.js') headers['Service-Worker-Allowed'] = '/';
      return new Response(data, { status: 200, headers });
    });
  }

  app.get('/assets/:file', async (c) => {
    if (await denied(c)) return c.text('No autenticado', 401);
    const name = c.req.param('file');
    // Sin separadores, sin "..", sólo nombres planos con extensión de la lista blanca.
    if (!name || !ASSET_NAME_RE.test(name) || name.includes('..') || name.startsWith('.')) {
      return c.text('Ruta inválida', 400);
    }
    const type = ASSET_TYPES[extname(name).toLowerCase()];
    if (!type) return c.text('Tipo no permitido', 400);
    let data: Uint8Array<ArrayBuffer>;
    try {
      data = await load(`assets/${name}`);
    } catch {
      return c.text('No encontrado', 404);
    }
    return new Response(data, {
      status: 200,
      headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable' },
    });
  });
}
