// Tamaños de envase y normalización de precios a $/kg, $/l o $/unidad (portado de nutrify/src/lib/units.js).
import { normalize } from './text.js';

export type CanonicalUnit = 'g' | 'kg' | 'ml' | 'l' | 'u';
export type SizeUnit = 'g' | 'ml' | 'u';
export type BaseUnit = 'kg' | 'l' | 'u';

export interface ProductSizeInfo {
  weighted?: boolean | number | null;
  size_value?: number | null;
  size_unit?: string | null;
}

export interface PriceOfferInfo {
  price: number;
  pack_value?: number | null;
  pack_unit?: string | null;
  pack_count?: number | null;
  per_base: number;
  base_unit: string;
}

const UNIT_ALIASES: Record<string, CanonicalUnit> = {
  g: 'g', gr: 'g', grs: 'g', gramos: 'g', grm: 'g',
  kg: 'kg', kgm: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg',
  ml: 'ml', cc: 'ml', cm3: 'ml',
  l: 'l', lt: 'l', lts: 'l', ltr: 'l', litro: 'l', litros: 'l',
  u: 'u', un: 'u', uni: 'u', unid: 'u', unidades: 'u', unidad: 'u',
};

/** Unidad canónica de una unidad escrita a mano o en un nombre. */
export function canonicalUnit(unit: string | null | undefined): CanonicalUnit | null {
  if (!unit) return null;
  return UNIT_ALIASES[normalize(unit).replace(/\./g, '')] ?? null;
}

/**
 * Detecta el tamaño del envase en el nombre del producto.
 * Productos "X KG" se venden por peso: cantidad en kg, precio por kg.
 */
export function parseSize(name: string): { sizeValue: number | null; sizeUnit: SizeUnit | null; weighted: boolean } {
  const n = normalize(name);
  if (/\bx ?kg\b|\bxkg\b|\bx kgm?\b/.test(n)) return { sizeValue: 1000, sizeUnit: 'g', weighted: true };
  const re = /(\d+(?:[.,]\d+)?) ?(kgm?|kgs|kilos?|grs?|grm|gramos|g|ml|cc|ltr|lts|lt|litros?|l)\b/g;
  let m: RegExpExecArray | null;
  let last: RegExpExecArray | null = null;
  while ((m = re.exec(n))) last = m;
  if (last) {
    const value = Number(last[1]!.replace(',', '.'));
    const unit = canonicalUnit(last[2]);
    if (unit === 'kg') return { sizeValue: value * 1000, sizeUnit: 'g', weighted: false };
    if (unit === 'l') return { sizeValue: value * 1000, sizeUnit: 'ml', weighted: false };
    if (unit === 'g' || unit === 'ml') return { sizeValue: value, sizeUnit: unit, weighted: false };
  }
  return { sizeValue: null, sizeUnit: null, weighted: false };
}

/** Precio por unidad base: $/kg para sólidos, $/l para líquidos, $/u para unidades. */
export function normalizePrice(price: number, packValue: number, packUnit: string): { perBase: number; baseUnit: BaseUnit } {
  const unit = canonicalUnit(packUnit);
  const value = Number(packValue);
  if (!(price > 0) || !(value > 0) || !unit) throw new Error('Precio, contenido y unidad deben ser válidos');
  switch (unit) {
    case 'g': return { perBase: price / (value / 1000), baseUnit: 'kg' };
    case 'kg': return { perBase: price / value, baseUnit: 'kg' };
    case 'ml': return { perBase: price / (value / 1000), baseUnit: 'l' };
    case 'l': return { perBase: price / value, baseUnit: 'l' };
    default: return { perBase: price / value, baseUnit: 'u' };
  }
}

/** Unidad base del producto según su envase de referencia. */
export function productBaseUnit(product: ProductSizeInfo): BaseUnit | null {
  if (product.weighted || product.size_unit === 'g') return 'kg';
  if (product.size_unit === 'ml') return 'l';
  if (product.size_unit === 'u') return 'u';
  return null;
}

/** Cantidad de unidades base en el envase de referencia del producto (1 kg si es por peso). */
export function productBaseQty(product: ProductSizeInfo): number | null {
  if (product.weighted) return 1;
  if (!product.size_value) return null;
  if (product.size_unit === 'g' || product.size_unit === 'ml') return product.size_value / 1000;
  return product.size_value;
}

/**
 * Precio equivalente para la unidad de compra del producto (un envase de referencia o 1 kg).
 * Permite comparar un paquete de 300 g en COTO contra 1 kg en ML.
 */
export function priceForProductUnit(product: ProductSizeInfo, offer: PriceOfferInfo): number | null {
  const base = productBaseUnit(product);
  const qty = productBaseQty(product);
  if (offer.base_unit && base && qty && offer.base_unit === base) return offer.per_base * qty;
  return offer.base_unit === 'pack' || !base ? offer.price : null;
}

/** Contenido de un precio cargado, en la unidad base del producto (para paquetes enteros). */
export function offerPackBase(product: ProductSizeInfo, offer: Pick<PriceOfferInfo, 'pack_value' | 'pack_unit' | 'pack_count'> | null | undefined): number | null {
  const base = productBaseUnit(product);
  if (!offer || !offer.pack_value || !offer.pack_unit || !base) return null;
  const unit = canonicalUnit(offer.pack_unit);
  const count = Number(offer.pack_count) || 1;
  const v = Number(offer.pack_value) * count;
  if ((unit === 'g' && base === 'kg') || (unit === 'ml' && base === 'l')) return v / 1000;
  if ((unit === 'kg' && base === 'kg') || (unit === 'l' && base === 'l') || (unit === 'u' && base === 'u')) return v;
  return null;
}

const SIZE_UNIT = '(kgm?|kgs|kilos?|grs?|grm|gramos|g|ml|cc|ltr|lts|lt|litros?|l)';

function toBase(value: string, unit: string): { value: number; unit: SizeUnit } | null {
  const v = Number(String(value).replace(',', '.'));
  const u = canonicalUnit(unit);
  if (!(v > 0) || !u) return null;
  if (u === 'kg') return { value: v * 1000, unit: 'g' };
  if (u === 'l') return { value: v * 1000, unit: 'ml' };
  return { value: v, unit: u };
}

export interface ParsedPack {
  count: number;
  unitValue: number;
  unit: SizeUnit;
  total: number;
  weighted: boolean;
  ambiguous: boolean;
}

/** Presentación de un título de tienda: "15 x 500 Gr" (multipack), "Coca Zero 354 Ml", "Rapiditas 10u", "Por Kg". */
export function parsePack(title: string, opts: { measurementUnit?: string } = {}): ParsedPack | null {
  const n = normalize(title).replace(/(\d),(\d)/g, '$1.$2');
  if (opts.measurementUnit === 'kg' || /\b(x|por) ?(kg|kilo)\b|\bxkg\b|\ba granel\b/.test(n)) {
    return { count: 1, unitValue: 1000, unit: 'g', total: 1000, weighted: true, ambiguous: false };
  }
  const multi = n.match(new RegExp(`\\b(\\d{1,3}) ?x ?(\\d+(?:\\.\\d+)?) ?${SIZE_UNIT}\\b`));
  if (multi && Number(multi[1]) > 1) {
    const s = toBase(multi[2]!, multi[3]!);
    if (s) {
      const count = Number(multi[1]);
      return { count, unitValue: s.value, unit: s.unit, total: count * s.value, weighted: false, ambiguous: true };
    }
  }
  const re = new RegExp(`(\\d+(?:\\.\\d+)?) ?${SIZE_UNIT}\\b`, 'g');
  let m: RegExpExecArray | null;
  let last: RegExpExecArray | null = null;
  while ((m = re.exec(n))) last = m;
  if (last) {
    const s = toBase(last[1]!, last[2]!);
    if (s) return { count: 1, unitValue: s.value, unit: s.unit, total: s.value, weighted: false, ambiguous: false };
  }
  const units = n.match(/\b(?:x ?)?(\d{1,3}) ?(?:u|un|uni|unid|unidades|unidad)\b/) ?? n.match(/\bx ?(\d{1,3})\b/);
  if (units && Number(units[1]) > 0) {
    const count = Number(units[1]);
    return { count, unitValue: 1, unit: 'u', total: count, weighted: false, ambiguous: false };
  }
  return null;
}

export function packBaseQty(pack: ParsedPack | null | undefined): number | null {
  if (!pack) return null;
  if (pack.weighted) return 1;
  return pack.unit === 'u' ? pack.total : pack.total / 1000;
}

export function baseUnitOf(unit: string | null | undefined, weighted = false): BaseUnit | null {
  if (weighted || unit === 'g' || unit === 'kg') return 'kg';
  if (unit === 'ml' || unit === 'l') return 'l';
  return unit === 'u' ? 'u' : null;
}

export function packLabel(pack: ParsedPack | null | undefined): string {
  if (!pack) return 'sin tamaño';
  if (pack.weighted) return 'por kg';
  const one = (v: number, u: SizeUnit) =>
    u === 'u' ? `${v} u` : v >= 1000 ? `${+(v / 1000).toFixed(3)} ${u === 'g' ? 'kg' : 'l'}` : `${+v.toFixed(1)} ${u}`;
  return pack.count > 1 && pack.unit !== 'u' ? `${pack.count} × ${one(pack.unitValue, pack.unit)}` : one(pack.total, pack.unit);
}
