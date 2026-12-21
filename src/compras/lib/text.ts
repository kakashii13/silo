// Utilidades puras de texto, redondeo monetario (centavos) y enlaces portadas de Nutrify.

/** Minúsculas, sin tildes, espacios simples. */
export function normalize(s: string | null | undefined): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9%.,/ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function slug(s: string | null | undefined): string {
  return normalize(s)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Convierte importes escritos de varias formas a número:
 * "2499.00", "$ 2.499,00", "2,499.00", "14999", "0,25".
 */
export function parseMoney(input: number | string | null | undefined): number {
  if (typeof input === 'number') return input;
  let s = String(input ?? '').replace(/[$\s]/g, '').trim();
  if (!s) return NaN;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    const decimals = s.length - lastComma - 1;
    const commas = s.split(',').length - 1;
    s = commas === 1 && decimals !== 3 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if (lastDot >= 0) {
    const dots = s.split('.').length - 1;
    const decimals = s.length - lastDot - 1;
    if (dots > 1 || decimals === 3) s = s.replace(/\./g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

/** Convierte un importe a centavos enteros para conciliación sin deriva de punto flotante. */
export function toCents(n: number | string | null | undefined): number {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Math.sign(num) * Number.EPSILON) * 100);
}

/** Redondeo a centavos como número decimal (2 decimales). */
export function cents(n: number | string): number {
  return toCents(n) / 100;
}

/** dd/mm/aaaa → aaaa-mm-dd. Devuelve la entrada si ya es ISO. */
export function toIsoDate(s: string | null | undefined): string | null {
  const str = String(s ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const m = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

/** Formatea un importe a cadena fija con 2 decimales para columnas PostgreSQL NUMERIC(12,2). */
export function toNumericMoney(n: number | string | null | undefined): string | null {
  if (n === null || n === undefined || n === '') return null;
  const num = Number(n);
  if (!Number.isFinite(num) || num !== toCents(num) / 100) {
    throw new Error('Importe inválido o con fracciones de centavo');
  }
  return (toCents(num) / 100).toFixed(2);
}

/** Formatea un número con escala fija para NUMERIC (cantidades, per_base). */
export function toNumericScale(n: number | string | null | undefined, scale: number): string | null {
  if (n === null || n === undefined || n === '') return null;
  const num = Number(n);
  if (!Number.isFinite(num)) return null;
  return num.toFixed(scale);
}

export function mlSearchUrl(query: string): string {
  return 'https://listado.mercadolibre.com.ar/' + slug(query);
}

export function cotoSearchUrl(query: string, template?: string): string {
  const t = template || 'https://www.cotodigital.com.ar/sitios/cdigi/categoria?_dyncharset=utf-8&Ntt={q}';
  return t.replace('{q}', encodeURIComponent(String(query ?? '').trim()));
}
