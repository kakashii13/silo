// Catálogo público de tiendas VTEX (Carrefour, Jumbo, Día) (portado de nutrify/src/sources/vtex.js).
import { fetchJson } from './http.js';
import type { PriceSource, SourceProduct } from './coto.js';
import { parsePack } from '../lib/units.js';

const EAN_RE = /^\d{8,14}$/;

interface VtexOffer {
  Price?: unknown;
  AvailableQuantity?: unknown;
}

interface VtexSeller {
  sellerDefault?: boolean;
  commertialOffer?: VtexOffer;
}

interface VtexItem {
  itemId?: unknown;
  name?: unknown;
  ean?: unknown;
  measurementUnit?: unknown;
  sellers?: VtexSeller[];
}

interface VtexProduct {
  productId?: unknown;
  productName?: unknown;
  brand?: unknown;
  link?: unknown;
  linkText?: unknown;
  categories?: unknown[];
  items?: VtexItem[];
}

/** Convierte la respuesta de VTEX en resultados normalizados. */
export function parseVtex(json: unknown, host: string): SourceProduct[] {
  if (!Array.isArray(json)) return [];
  const out: SourceProduct[] = [];
  for (const raw of json) {
    const p = raw as VtexProduct;
    const item = p?.items?.[0];
    if (!item) continue;
    const offer = item.sellers?.find((s) => s.sellerDefault)?.commertialOffer ?? item.sellers?.[0]?.commertialOffer;
    if (!offer) continue;
    const price = Number(offer.Price);
    const qty = Number(offer.AvailableQuantity);
    const title = String(p.productName ?? item.name ?? '').trim();
    if (!title) continue;
    const measurementUnit = String(item.measurementUnit ?? '').toLowerCase();
    const link =
      typeof p.link === 'string' && p.link.startsWith(`https://${host}/`)
        ? p.link
        : p.linkText
          ? `https://${host}/${encodeURIComponent(String(p.linkText))}/p`
          : null;
    out.push({
      external_id: String(p.productId ?? item.itemId ?? ''),
      title,
      brand: p.brand ? String(p.brand) : null,
      ean: EAN_RE.test(String(item.ean ?? '')) ? String(item.ean) : null,
      url: link,
      price: price > 0 ? price : null,
      available: price > 0 && qty > 0,
      pack: parsePack(title, { measurementUnit }),
      promo: null,
      category: Array.isArray(p.categories) ? String(p.categories[0] ?? '') : '',
    });
  }
  return out;
}

export function vtexSource({ code, name, host }: { code: string; name: string; host: string }): PriceSource {
  const base = `https://${host}/api/catalog_system/pub/products/search`;
  const allowedHosts = [host];
  return {
    code,
    name,
    kind: 'vtex',
    hosts: allowedHosts,
    async search(query, { fetcher, limit = 12 } = {}) {
      const q = String(query ?? '').trim().slice(0, 80);
      if (!q) return [];
      const qs = `ft=${encodeURIComponent(q)}&_from=0&_to=${Math.min(limit, 20) - 1}`;
      return parseVtex(await fetchJson(`${base}?${qs}`, { allowedHosts, ...(fetcher ? { fetcher } : {}) }), host);
    },
    async byEan(ean, { fetcher } = {}) {
      if (!EAN_RE.test(String(ean ?? ''))) return [];
      return parseVtex(
        await fetchJson(`${base}?fq=${encodeURIComponent(`alternateIds_Ean:${ean}`)}`, { allowedHosts, ...(fetcher ? { fetcher } : {}) }),
        host,
      );
    },
  };
}
