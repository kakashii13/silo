// Clasifica un resultado de tienda frente a un producto del catálogo (portado de nutrify/src/lib/match.js).
// Regla general: ante la duda no es "exacto". Sólo un precio exacto entra solo a la comparación.
import { normalize } from './text.js';
import { parsePack, type ParsedPack, type SizeUnit } from './units.js';
import { detectBrand, detectFamily, detectVariant, sameBrand, sameVariant, keyTokens } from './taxonomy.js';

export type MatchKind = 'exact' | 'probable' | 'alternative' | 'unrelated' | 'rejected';

export const MATCH_LABELS: Record<MatchKind, string> = {
  exact: 'Mismo producto',
  probable: 'Probable: confirmá',
  alternative: 'Alternativa',
  unrelated: 'No relacionado',
  rejected: 'Descartado por vos',
};

export interface MatchProduct {
  name: string;
  brand?: string | null;
  family?: string | null;
  ean?: string | null;
  size_value?: number | null;
  size_unit?: string | null;
  weighted?: boolean | number | null;
}

export interface MatchCandidate {
  title: string;
  brand?: string | null;
  ean?: string | null;
  external_id?: string | null;
  pack?: ParsedPack | null;
}

export interface MatchLinks {
  confirmed?: Set<string>;
  rejected?: Set<string>;
}

export interface MatchResult {
  match: MatchKind;
  reasons: string[];
  sameBrand: boolean;
  samePack: boolean;
  sameVariant: boolean | null;
}

/** Presentación del producto del catálogo en el mismo formato que parsePack. */
export function productPack(product: MatchProduct): ParsedPack | null {
  if (product.weighted) return { count: 1, unitValue: 1000, unit: 'g', total: 1000, weighted: true, ambiguous: false };
  if (!product.size_value || !product.size_unit) return null;
  return {
    count: 1,
    unitValue: product.size_value,
    unit: product.size_unit as SizeUnit,
    total: product.size_value,
    weighted: false,
    ambiguous: false,
  };
}

function samePack(a: ParsedPack | null, b: ParsedPack | null): boolean {
  if (!a || !b || a.ambiguous || b.ambiguous) return false;
  if (a.weighted || b.weighted) return a.weighted === b.weighted;
  return a.unit === b.unit && Math.abs(a.total - b.total) <= Math.max(a.total, b.total) * 0.02;
}

export function classifyCandidate(product: MatchProduct, cand: MatchCandidate, links: MatchLinks = {}): MatchResult {
  const id = String(cand.external_id ?? '');
  const pBrand = product.brand ?? detectBrand(product.name);
  const cBrand = cand.brand || detectBrand(cand.title);
  const pPack = productPack(product);
  const cPack = cand.pack ?? parsePack(cand.title);
  const brandOk = sameBrand(pBrand, cBrand);
  const packOk = samePack(pPack, cPack);
  const pFam = product.family ?? detectFamily(product.name);
  const cFam = detectFamily(cand.title);
  const variantOk = pFam && cFam === pFam ? sameVariant(detectVariant(product.name, pFam), detectVariant(cand.title, pFam)) : null;
  const base = { sameBrand: brandOk, samePack: packOk, sameVariant: variantOk };

  if (id && links.rejected?.has(id)) return { match: 'rejected', reasons: ['Lo marcaste como otro producto'], ...base };
  if (id && links.confirmed?.has(id)) return { match: 'exact', reasons: ['Confirmado por vos'], ...base };

  const eanKnown = Boolean(product.ean && cand.ean);
  if (eanKnown && product.ean === cand.ean) return { match: 'exact', reasons: ['Mismo código de barras (EAN)'], ...base };

  if (pFam && cFam && pFam !== cFam) return { match: 'unrelated', reasons: ['Otra familia de producto'], ...base };

  const reasons: string[] = [];
  reasons.push(brandOk ? 'Misma marca' : cBrand ? `Otra marca (${cBrand})` : 'Marca no identificada');
  reasons.push(packOk ? 'Mismo tamaño' : cPack?.ambiguous ? 'Presentación ambigua (multipack)' : 'Otro tamaño');
  if (variantOk === false) reasons.push('Variante distinta');

  if (!eanKnown) {
    const pTok = keyTokens(product.name, pBrand);
    const cTok = new Set(keyTokens(cand.title, cBrand));
    const has = (w: string) => cTok.has(w) || [...cTok].some((x) => x.length >= 4 && w.length >= 4 && (x.startsWith(w) || w.startsWith(x)));
    const coverage = pTok.length ? pTok.filter(has).length / pTok.length : 0;
    const sameName = normalize(product.name) === normalize(cand.title);
    if (brandOk && packOk && variantOk !== false && (sameName || coverage === 1)) {
      return { match: 'exact', reasons: sameName ? ['Mismo nombre, marca y tamaño'] : ['Misma marca, tamaño y descripción'], ...base };
    }
    if (brandOk && packOk && variantOk !== false && coverage >= 0.5) {
      reasons.push(`Descripción parecida (${Math.round(coverage * 100)}% de las palabras)`);
      return { match: 'probable', reasons, ...base };
    }
  } else {
    reasons.push('Código de barras distinto');
  }
  if (pFam && cFam === pFam) return { match: 'alternative', reasons, ...base };
  return { match: 'unrelated', reasons, ...base };
}
