// Sirve el shell estático de la PWA (src/web en desarrollo, dist/web en producción).
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Hono } from 'hono';
import type { WebServices } from './api.js';

const WEB_DIR = new URL('../web/', import.meta.url);

/** Lista blanca de assets: ruta pública → [archivo, content-type]. */
const ASSETS: Record<string, readonly [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/graph.js': ['graph.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
};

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

  for (const [path, [file, type]] of Object.entries(ASSETS)) {
    app.get(path, async (c) => {
      // En modo cloudflare hasta el shell exige un JWT válido (fail-closed).
      if (s.auth.mode === 'cloudflare' && !(await s.auth.authenticate(c.req.raw))) {
        return c.text('No autenticado', 401);
      }
      let data: Uint8Array<ArrayBuffer>;
      try {
        data = await load(file);
      } catch (err) {
        s.logger.error({ err, file }, 'Asset web no encontrado');
        return c.text('No encontrado', 404);
      }
      const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'no-cache' };
      if (file === 'sw.js') headers['Service-Worker-Allowed'] = '/';
      return new Response(data, { status: 200, headers });
    });
  }
}
