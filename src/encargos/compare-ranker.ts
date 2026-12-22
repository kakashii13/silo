import { isSafeDemoUrl } from './compare-catalog.js';
import { isSafeRealUrl } from './compare-sources.js';
import { canonicalSpecKey, normalizeSpecValue, normalizeText, type ParsedCompareRequest } from './compare-parser.js';
import type { CompareResult, Offer, RankedOffer } from './types.js';

export const STALE_PRICE_HOURS = 48;

export type CompareGroup = CompareResult['groups'][number];
export type ExcludedOffer = CompareResult['excluded'][number];

function matchesRequiredSpec(offerSpecs: Record<string, string>, reqKey: string, reqValue: string): boolean {
  const canonicalKey = canonicalSpecKey(reqKey);
  const offerVal = offerSpecs[canonicalKey];
  if (!offerVal) return false;

  const normOffer = normalizeSpecValue(canonicalKey, offerVal);
  const normReq = normalizeSpecValue(canonicalKey, reqValue);

  if (normOffer === normReq) return true;
  if (canonicalKey === 'modelo' && normOffer.includes(normReq)) return true;
  return false;
}

function buildVariantKey(specs: Record<string, string>, currency: 'ARS' | 'USD'): string {
  const modelo = specs.modelo ?? 'MacBook';
  const chip = specs.chip ?? '';
  const ram = specs.ram ?? '';
  const disco = specs.disco ?? '';
  const pantalla = specs.pantalla ?? '';
  return [modelo, chip, ram, disco, pantalla, currency].map(normalizeText).join('|');
}

function buildVariantLabel(specs: Record<string, string>): string {
  const parts = [
    specs.modelo ?? 'MacBook',
    specs.chip,
    specs.pantalla,
    specs.ram,
    specs.disco,
  ].filter((part): part is string => Boolean(part && part.trim().length > 0));
  return parts.join(' · ');
}

function buildOfferWarnings(
  offer: Offer,
  now: Date,
  maxPrice: number | null,
  currency: 'ARS' | 'USD',
): string[] {
  const warnings: string[] = [];

  if (offer.shipping === null) {
    warnings.push('Envío desconocido (no incluido en el total)');
    if (maxPrice !== null) {
      warnings.push(`Con envío podría superar el tope de ${currency} ${maxPrice}`);
    }
  }

  if (offer.inStock === null) {
    warnings.push('Stock sin confirmar');
  }

  const observedMs = Date.parse(offer.observedAt);
  if (Number.isFinite(observedMs)) {
    const ageHours = (now.getTime() - observedMs) / 3_600_000;
    if (ageHours > STALE_PRICE_HOURS) {
      const days = Math.floor(ageHours / 24);
      const ageLabel = days >= 2 ? `${days} días` : `${Math.round(ageHours)} h`;
      warnings.push(`Precio antiguo (observado hace ${ageLabel})`);
    }
  }

  return warnings;
}

function compareRankedOffers(a: RankedOffer, b: RankedOffer): number {
  if (a.total !== null && b.total === null) return -1;
  if (a.total === null && b.total !== null) return 1;
  if (a.total !== null && b.total !== null && a.total !== b.total) {
    return a.total - b.total;
  }
  if (a.price !== b.price) return a.price - b.price;
  if (a.inStock === true && b.inStock !== true) return -1;
  if (a.inStock !== true && b.inStock === true) return 1;

  const obsA = Date.parse(a.observedAt);
  const obsB = Date.parse(b.observedAt);
  if (Number.isFinite(obsA) && Number.isFinite(obsB) && obsA !== obsB) {
    return obsB - obsA;
  }

  return a.store.localeCompare(b.store, 'es');
}

function groupLowestComparablePrice(group: CompareGroup): number {
  const first = group.offers[0];
  if (!first) return Number.POSITIVE_INFINITY;
  return first.total ?? first.price;
}

export type EvaluateOffersOptions = {
  demo?: boolean;
  sourceWarnings?: readonly string[];
};

/** Filtra, agrupa por variante equivalente y moneda, y ordena de menor a mayor. */
export function evaluateOffers(
  offers: Offer[],
  parsed: Extract<ParsedCompareRequest, { status: 'ready' }>,
  now: Date,
  options: EvaluateOffersOptions = {},
): CompareResult {
  const demo = options.demo ?? true;
  const excluded: ExcludedOffer[] = [];
  const grouped = new Map<string, CompareGroup>();

  for (const offer of offers) {
    if (offer.inStock === false) {
      excluded.push({ title: offer.title, store: offer.store, reason: 'Sin stock' });
      continue;
    }

    if (parsed.currency !== null && offer.currency !== parsed.currency) {
      excluded.push({
        title: offer.title,
        store: offer.store,
        reason: `Moneda distinta a la solicitada (${offer.currency} ≠ ${parsed.currency})`,
      });
      continue;
    }

    let failedSpec: string | null = null;
    for (const [reqKey, reqVal] of Object.entries(parsed.required)) {
      if (!matchesRequiredSpec(offer.specs, reqKey, reqVal)) {
        failedSpec = `No cumple ${reqKey} requerido (${reqVal})`;
        break;
      }
    }
    if (failedSpec) {
      excluded.push({ title: offer.title, store: offer.store, reason: failedSpec });
      continue;
    }

    const total = offer.shipping === null ? null : offer.price + offer.shipping;

    if (parsed.maxPrice !== null) {
      if (offer.price > parsed.maxPrice) {
        excluded.push({
          title: offer.title,
          store: offer.store,
          reason: `Supera el tope de ${offer.currency} ${parsed.maxPrice}`,
        });
        continue;
      }
      if (total !== null && total > parsed.maxPrice) {
        excluded.push({
          title: offer.title,
          store: offer.store,
          reason: `Precio con envío (${offer.currency} ${total}) supera el tope de ${parsed.maxPrice}`,
        });
        continue;
      }
    }

    const warnings = buildOfferWarnings(offer, now, parsed.maxPrice, offer.currency);
    const ranked: RankedOffer = {
      ...offer,
      specs: { ...offer.specs },
      installments: offer.installments ? { ...offer.installments } : null,
      total,
      warnings,
    };

    const key = buildVariantKey(offer.specs, offer.currency);
    const existing = grouped.get(key);
    if (existing) {
      existing.offers.push(ranked);
    } else {
      grouped.set(key, {
        label: buildVariantLabel(offer.specs),
        currency: offer.currency,
        offers: [ranked],
      });
    }
  }

  const groups = Array.from(grouped.values());
  for (const group of groups) {
    group.offers.sort(compareRankedOffers);
  }

  groups.sort((a, b) => {
    if (a.currency !== b.currency) {
      return a.currency.localeCompare(b.currency);
    }
    const priceDiff = groupLowestComparablePrice(a) - groupLowestComparablePrice(b);
    if (priceDiff !== 0) return priceDiff;
    return a.label.localeCompare(b.label, 'es');
  });

  const allIncluded = groups.flatMap((g) => g.offers);
  const topWarnings: string[] = demo
    ? ['Modo demo: ofertas ficticias y reproducibles (sin conexión a tiendas reales ni IA).']
    : [...(options.sourceWarnings ?? [])];

  if (allIncluded.some((o) => o.shipping === null)) {
    topWarnings.push('Hay ofertas con envío desconocido; su total figura como null y se ordenan después de los totales confirmados.');
  }
  if (allIncluded.some((o) => o.inStock === null)) {
    topWarnings.push('Hay ofertas con stock sin confirmar.');
  }
  if (allIncluded.some((o) => o.warnings.some((w) => w.startsWith('Precio antiguo')))) {
    topWarnings.push(`Hay ofertas con precios antiguos (más de ${STALE_PRICE_HOURS} horas).`);
  }

  const modePrefix = demo ? 'Demo' : 'Real';
  let summary: string;
  if (groups.length === 0) {
    topWarnings.push('No quedaron ofertas compatibles con las restricciones indicadas.');
    summary = `${modePrefix}: 0 ofertas compatibles en ${excluded.length} evaluadas.`;
  } else {
    summary = `${modePrefix}: ${allIncluded.length} ofertas compatibles en ${groups.length} grupo(s); ${excluded.length} excluida(s).`;
  }

  return {
    kind: 'compare_prices',
    demo,
    summary,
    groups,
    excluded,
    warnings: topWarnings,
  };
}

/** Comprueba invariantes del resultado final; lanza si hay incoherencias. */
export function verifyCompareResult(result: CompareResult): void {
  if (result.kind !== 'compare_prices') {
    throw new Error(`Tipo de resultado inválido: ${String(result.kind)}`);
  }
  if (typeof result.demo !== 'boolean') {
    throw new Error('El resultado debe declarar explícitamente demo como booleano.');
  }

  for (const group of result.groups) {
    if (group.offers.length === 0) {
      throw new Error(`El grupo "${group.label}" no tiene ofertas.`);
    }

    for (let i = 0; i < group.offers.length; i++) {
      const offer = group.offers[i]!;
      if (offer.currency !== group.currency) {
        throw new Error(`El grupo "${group.label}" mezcla monedas (${offer.currency} vs ${group.currency}).`);
      }
      if (offer.inStock === false) {
        throw new Error(`Oferta sin stock incluida en "${group.label}": ${offer.title}`);
      }
      if (result.demo) {
        if (!isSafeDemoUrl(offer.url)) {
          throw new Error(`URL fuera del dominio demo seguro: ${offer.url}`);
        }
      } else {
        if (isSafeDemoUrl(offer.url) || !isSafeRealUrl(offer.url)) {
          throw new Error(`URL fuera de fuentes reales permitidas: ${offer.url}`);
        }
      }
      if (!Number.isFinite(Date.parse(offer.observedAt))) {
        throw new Error(`Fecha de observación inválida para ${offer.title}: ${offer.observedAt}`);
      }
      if (typeof offer.specs.modelo !== 'string' || !/macbook/i.test(offer.specs.modelo)) {
        throw new Error(`Variante incompatible (no MacBook) para ${offer.title}`);
      }
      if (offer.shipping === null && offer.total !== null) {
        throw new Error(`Oferta con envío desconocido tiene total no nulo: ${offer.title}`);
      }
      if (offer.shipping !== null && offer.total !== offer.price + offer.shipping) {
        throw new Error(`Total inconsistente para ${offer.title}`);
      }
      if (i > 0) {
        const prev = group.offers[i - 1]!;
        if (compareRankedOffers(prev, offer) > 0) {
          throw new Error(`Ofertas desordenadas en grupo "${group.label}".`);
        }
      }
    }
  }
}
