import type { Offer } from './types.js';

export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type OfferSource = {
  readonly id: string;
  readonly demo: boolean;
  collect(ctx: { now: Date; signal: AbortSignal }): Promise<{ offers: Offer[]; warnings: string[] }>;
};

export type ArgentinaMacbookSourceOptions = {
  fetch?: FetchFn;
  maxProductsPerStore?: number;
  requestTimeoutMs?: number;
  userAgent?: string;
};

const DEFAULT_USER_AGENT = 'SiloEncargos/1.0 (read-only price comparison)';
const DEFAULT_MAX_PRODUCTS_PER_STORE = 12;
const DEFAULT_TIMEOUT_MS = 10_000;

export const ALLOWED_REAL_HOSTS: ReadonlySet<string> = new Set([
  'maximstore.com',
  'oneclickstore.com',
  'www.macstation.com.ar',
]);

const ACCESSORY_HINT =
  /\b(funda|cobertor|case|bolso|mochila|maletin|cargador|cable|adaptador|sleeve|teclado|mouse|hardshell|smartshell|protector|lamina|soporte|dock|hub)\b/i;

/** Verifica que una URL real sea HTTPS, sin credenciales y pertenezca a una tienda argentina permitida. */
export function isSafeRealUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.port === '' &&
      parsed.username === '' &&
      parsed.password === '' &&
      ALLOWED_REAL_HOSTS.has(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function normalizeForSpecs(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extrae especificaciones normalizadas de MacBook desde el título o variante. Devuelve null si es accesorio o no es MacBook. */
export function extractMacbookSpecs(title: string): Record<string, string> | null {
  const norm = normalizeForSpecs(title);
  if (ACCESSORY_HINT.test(norm)) return null;
  if (!/\bmacbook\b/.test(norm)) return null;

  const specs: Record<string, string> = {};
  if (/\bmacbook\s+air\b/.test(norm)) {
    specs.modelo = 'MacBook Air';
  } else if (/\bmacbook\s+pro\b/.test(norm)) {
    specs.modelo = 'MacBook Pro';
  } else if (/\bmacbook\s+neo\b/.test(norm)) {
    specs.modelo = 'MacBook Neo';
  } else {
    specs.modelo = 'MacBook';
  }

  const chipMatch = norm.match(/\bm(1|2|3|4|5)(?:\s+(pro|max|ultra))?\b/);
  if (chipMatch?.[1]) {
    const suffix = chipMatch[2] ? ` ${chipMatch[2][0]?.toUpperCase()}${chipMatch[2].slice(1)}` : '';
    specs.chip = `M${chipMatch[1]}${suffix}`;
  }

  const screenMatch =
    norm.match(/\b(13|14|15|16)(?:[.,]\d+)?\s*(?:"|pulgadas?|in)\b/) ??
    norm.match(/\bmacbook\s+(?:air|pro|neo)\s+(13|14|15|16)\b/);
  if (screenMatch?.[1]) {
    specs.pantalla = `${screenMatch[1]}"`;
  }

  const ramMatch = norm.match(/\b(8|16|18|24|32|36|48|64|128)\s*gb(?:\s+(?:de\s+)?ram)?\b/);
  if (ramMatch?.[1]) {
    specs.ram = `${ramMatch[1]} GB`;
  }

  const discoTbMatch = norm.match(/\b([1248])\s*tb\b/);
  if (discoTbMatch?.[1]) {
    specs.disco = `${discoTbMatch[1]} TB`;
  } else {
    const discoGbMatch = norm.match(/\b(256|512)\s*gb\b/);
    if (discoGbMatch?.[1]) {
      specs.disco = `${discoGbMatch[1]} GB`;
    }
  }

  return specs;
}

/** Extrae bloques JSON-LD válidos de un documento HTML. */
export function extractJsonLdBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(regex)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        blocks.push(...parsed);
      } else if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        if (Array.isArray(record['@graph'])) {
          blocks.push(...record['@graph']);
        } else {
          blocks.push(record);
        }
      }
    } catch {
      // Ignora bloques JSON-LD malformados.
    }
  }
  return blocks;
}

function parsePrice(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^0-9.,]/g, '').replace(',', '.');
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? num : null;
  }
  return null;
}

function parseCurrency(value: unknown): 'ARS' | 'USD' | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  if (upper === 'ARS' || upper === 'USD') return upper;
  return null;
}

function parseAvailability(value: unknown): boolean | null {
  if (typeof value !== 'string') return null;
  const norm = value.toLowerCase();
  if (norm.includes('outofstock') || norm.includes('soldout') || norm.includes('discontinued')) {
    return false;
  }
  if (norm.includes('instock')) {
    return true;
  }
  return null;
}

function parseOffersFromProductLd(product: Record<string, unknown>, store: string, fallbackUrl: string, observedAt: string): Offer[] {
  const productName = typeof product.name === 'string' ? product.name.trim() : '';
  const productUrl = typeof product.url === 'string' ? product.url.trim() : fallbackUrl;
  const rawOffers = product.offers;
  if (!rawOffers) return [];

  const offerList = Array.isArray(rawOffers) ? rawOffers : [rawOffers];
  const results: Offer[] = [];

  for (const item of offerList) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const title = (typeof raw.name === 'string' && raw.name.trim()) || productName;
    if (!title) continue;

    const specs = extractMacbookSpecs(title);
    if (!specs) continue;

    const price = parsePrice(raw.price);
    const currency = parseCurrency(raw.priceCurrency);
    const url = (typeof raw.url === 'string' && raw.url.trim()) || productUrl;

    if (price === null || currency === null || !isSafeRealUrl(url)) continue;

    results.push({
      title,
      store,
      specs,
      price,
      currency,
      shipping: null,
      installments: null,
      inStock: parseAvailability(raw.availability),
      url,
      observedAt,
    });
  }

  return results;
}

async function fetchText(
  fetchFn: FetchFn,
  url: string,
  opts: { signal: AbortSignal; timeoutMs: number; userAgent: string },
): Promise<string> {
  if (!isSafeRealUrl(url)) throw new Error('URL de tienda no autorizada');
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs);
  const signal = AbortSignal.any([opts.signal, timeoutSignal]);
  const res = await fetchFn(url, {
    method: 'GET',
    redirect: 'error',
    headers: {
      'User-Agent': opts.userAgent,
      Accept: 'text/html,application/xml,text/xml;q=0.9,*/*;q=0.8',
    },
    signal,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.text();
}

function extractProductOffersFromHtml(html: string, store: string, fallbackUrl: string, observedAt: string): Offer[] {
  const blocks = extractJsonLdBlocks(html);
  const offers: Offer[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    const record = block as Record<string, unknown>;
    if (record['@type'] === 'Product') {
      offers.push(...parseOffersFromProductLd(record, store, fallbackUrl, observedAt));
    }
  }
  return offers;
}

async function collectMaximStore(
  fetchFn: FetchFn,
  maxProducts: number,
  reqOpts: { signal: AbortSignal; timeoutMs: number; userAgent: string },
  observedAt: string,
): Promise<Offer[]> {
  const collections = [
    'https://maximstore.com/ar/coleccion/macbook-air',
    'https://maximstore.com/ar/coleccion/macbook-pro',
  ];
  const productUrls = new Set<string>();
  for (const colUrl of collections) {
    const html = await fetchText(fetchFn, colUrl, reqOpts);
    for (const match of html.matchAll(/\/ar\/producto\/(macbook-[a-z0-9\-_%]+)/gi)) {
      const slug = match[1];
      if (!slug || ACCESSORY_HINT.test(slug)) continue;
      productUrls.add(`https://maximstore.com/ar/producto/${slug}`);
    }
  }

  const offers: Offer[] = [];
  for (const url of [...productUrls].slice(0, maxProducts)) {
    const html = await fetchText(fetchFn, url, reqOpts);
    offers.push(...extractProductOffersFromHtml(html, 'Maxim Store', url, observedAt));
  }
  return offers;
}

async function collectOneClick(
  fetchFn: FetchFn,
  maxProducts: number,
  reqOpts: { signal: AbortSignal; timeoutMs: number; userAgent: string },
  observedAt: string,
): Promise<Offer[]> {
  const collections = [
    'https://oneclickstore.com/mac/macbook-air',
    'https://oneclickstore.com/mac/macbook-pro',
  ];
  const productUrls = new Set<string>();
  for (const colUrl of collections) {
    const html = await fetchText(fetchFn, colUrl, reqOpts);
    for (const block of extractJsonLdBlocks(html)) {
      if (!block || typeof block !== 'object') continue;
      const record = block as Record<string, unknown>;
      if (record['@type'] !== 'ItemList' || !Array.isArray(record.itemListElement)) continue;
      for (const item of record.itemListElement) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as Record<string, unknown>;
        const url = typeof entry.url === 'string' ? entry.url.trim() : '';
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (!url || !isSafeRealUrl(url) || !url.includes('/producto/')) continue;
        if (ACCESSORY_HINT.test(name) || ACCESSORY_HINT.test(url)) continue;
        productUrls.add(url);
      }
    }
  }

  const offers: Offer[] = [];
  for (const url of [...productUrls].slice(0, maxProducts)) {
    const html = await fetchText(fetchFn, url, reqOpts);
    offers.push(...extractProductOffersFromHtml(html, 'OneClick', url, observedAt));
  }
  return offers;
}

async function collectMacStation(
  fetchFn: FetchFn,
  maxProducts: number,
  reqOpts: { signal: AbortSignal; timeoutMs: number; userAgent: string },
  observedAt: string,
): Promise<Offer[]> {
  const sitemapXml = await fetchText(fetchFn, 'https://www.macstation.com.ar/sitemap.xml', reqOpts);
  const productUrls = new Set<string>();
  for (const match of sitemapXml.matchAll(/<loc>(https:\/\/www\.macstation\.com\.ar\/shop\/[^<]*macbook[^<]*)<\/loc>/gi)) {
    const url = match[1]?.trim();
    if (!url || !isSafeRealUrl(url) || ACCESSORY_HINT.test(url)) continue;
    productUrls.add(url);
  }

  const offers: Offer[] = [];
  for (const url of [...productUrls].slice(0, maxProducts)) {
    const html = await fetchText(fetchFn, url, reqOpts);
    offers.push(...extractProductOffersFromHtml(html, 'MacStation', url, observedAt));
  }
  return offers;
}

/**
 * Adaptador de solo lectura para precios reales de MacBook en resellers oficiales de Argentina
 * (Maxim Store, OneClick y MacStation), usando únicamente páginas públicas permitidas por robots.txt
 * y datos estructurados Schema.org JSON-LD.
 */
export function createArgentinaMacbookSource(options: ArgentinaMacbookSourceOptions = {}): OfferSource {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const maxProducts = options.maxProductsPerStore ?? DEFAULT_MAX_PRODUCTS_PER_STORE;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;

  return {
    id: 'argentina-apple-resellers',
    demo: false,
    async collect({ now, signal }) {
      const observedAt = now.toISOString();
      const reqOpts = { signal, timeoutMs, userAgent };
      const collectors = [
        { name: 'Maxim Store', run: () => collectMaximStore(fetchFn, maxProducts, reqOpts, observedAt) },
        { name: 'OneClick', run: () => collectOneClick(fetchFn, maxProducts, reqOpts, observedAt) },
        { name: 'MacStation', run: () => collectMacStation(fetchFn, maxProducts, reqOpts, observedAt) },
      ];

      const offers: Offer[] = [];
      const warnings: string[] = [];

      const settled = await Promise.allSettled(collectors.map((c) => c.run()));
      for (let i = 0; i < settled.length; i++) {
        const res = settled[i]!;
        const name = collectors[i]!.name;
        if (res.status === 'fulfilled') {
          offers.push(...res.value);
        } else {
          if (signal.aborted) throw res.reason;
          const msg = res.reason instanceof Error ? res.reason.message : 'Error de red';
          warnings.push(`No se pudo consultar ${name} (${msg}).`);
        }
      }

      if (offers.length === 0 && warnings.length === collectors.length) {
        throw new Error(`No se pudo obtener ninguna oferta real: ${warnings.join(' ')}`);
      }

      return { offers, warnings };
    },
  };
}
