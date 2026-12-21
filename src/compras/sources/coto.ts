// COTO Digital: el buscador (Oracle Endeca) devuelve JSON con format=json (portado de nutrify/src/sources/coto.js).
import { fetchJson, type Fetcher } from './http.js';
import { parsePack, type ParsedPack } from '../lib/units.js';

export interface SourceProduct {
  external_id: string;
  title: string;
  brand: string | null;
  ean: string | null;
  url: string | null;
  price: number | null;
  available: boolean;
  pack: ParsedPack | null;
  promo?: string | null;
  category: string;
}

export interface PriceSource {
  code: string;
  name: string;
  kind: 'coto' | 'vtex';
  hosts: string[];
  search(query: string, opts?: { fetcher?: Fetcher; limit?: number }): Promise<SourceProduct[]>;
  byEan: ((ean: string, opts?: { fetcher?: Fetcher }) => Promise<SourceProduct[]>) | null;
}

const HOST = 'www.coto.com.ar';
const EAN_RE = /^\d{8,14}$/;

type AnyRecord = Record<string, unknown>;

function collectRecords(node: unknown, out: AnyRecord[] = [], depth = 0): AnyRecord[] {
  if (!node || typeof node !== 'object' || depth > 14 || out.length > 200) return out;
  const rec = node as AnyRecord;
  if (rec.attributes && typeof rec.attributes === 'object' && (rec.attributes as AnyRecord)['sku.activePrice']) {
    out.push(rec);
    return out;
  }
  const values = Array.isArray(node) ? node : Object.values(rec);
  for (const v of values) collectRecords(v, out, depth + 1);
  return out;
}

function promoText(raw: unknown): string | null {
  try {
    const list = JSON.parse(String(raw ?? '[]'));
    const texts = (Array.isArray(list) ? list : [])
      .map((d: unknown) => String((d as AnyRecord)?.textoDescuento ?? '').trim())
      .filter(Boolean);
    return texts.length ? texts.join(' · ').slice(0, 120) : null;
  } catch {
    return null;
  }
}

/** Convierte la respuesta de COTO en resultados normalizados. */
export function parseCoto(json: unknown): SourceProduct[] {
  const out: SourceProduct[] = [];
  for (const r of collectRecords(json)) {
    const a = r.attributes as AnyRecord;
    const g = (k: string): unknown => (Array.isArray(a[k]) ? (a[k] as unknown[])[0] : a[k]);
    const title = String(g('product.displayName') ?? g('sku.displayName') ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const price = Number(g('sku.activePrice'));
    if (!title) continue;
    const weighted = String(g('product.unidades.esPesable') ?? '0') === '1';
    const detailsAction = r.detailsAction as AnyRecord | undefined;
    const state = String(detailsAction?.recordState ?? '').split('?')[0] ?? '';
    const ean = String(g('product.eanPrincipal') ?? '');
    out.push({
      external_id: String(g('sku.repositoryId') ?? g('product.repositoryId') ?? ''),
      title,
      brand: g('product.brand') ? String(g('product.brand')) : null,
      ean: EAN_RE.test(ean) ? ean : null,
      url: state.startsWith('/') ? new URL(`https://${HOST}/productos${state}`).href : null,
      price: price > 0 ? price : null,
      available: price > 0,
      pack: parsePack(title, weighted ? { measurementUnit: 'kg' } : {}),
      promo: promoText(g('product.dtoDescuentos')),
      category: String(g('parentCategory.displayName') ?? ''),
    });
  }
  return out;
}

export function cotoSource(): PriceSource {
  const allowedHosts = [HOST, 'www.cotodigital.com.ar'];
  return {
    code: 'COTO',
    name: 'COTO',
    kind: 'coto',
    hosts: allowedHosts,
    async search(query, { fetcher, limit = 12 } = {}) {
      const q = String(query ?? '').trim().slice(0, 80);
      if (!q) return [];
      const params = new URLSearchParams({ _dyncharset: 'utf-8', Ntt: q, format: 'json', Nrpp: String(Math.min(limit, 24)) });
      return parseCoto(await fetchJson(`https://${HOST}/sitios/cdigi/categoria?${params}`, { allowedHosts, ...(fetcher ? { fetcher } : {}) }));
    },
    byEan: null,
  };
}
