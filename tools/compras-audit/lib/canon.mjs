// Canonicalización exacta de valores para conciliación (sin aritmética de punto flotante).
// Los importes se convierten a enteros escalados (centavos, milésimas) usando la representación
// decimal más corta de JS para REAL de SQLite y el texto exacto de NUMERIC de PostgreSQL.
import { createHash } from 'node:crypto';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** JSON estable: claves ordenadas, BigInt como texto. */
export function stableStringify(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'bigint') return JSON.stringify(v.toString());
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/**
 * Parsea un decimal (número JS o texto) a { int: BigInt, scale } exacto.
 * Usa String(n), que en JS es la representación decimal más corta que reproduce el double.
 */
export function parseDecimal(raw) {
  const s = (typeof raw === 'number' ? String(raw) : String(raw)).trim();
  const m = /^([+-])?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) return null;
  const sign = m[1] === '-' ? -1n : 1n;
  let digits = (m[2] || '') + (m[3] || '');
  let scale = (m[3] || '').length - Number(m[4] || 0);
  if (scale < 0) {
    digits += '0'.repeat(-scale);
    scale = 0;
  }
  return { int: sign * BigInt(digits || '0'), scale };
}

/**
 * Convierte a entero con `scale` decimales. exact=false si había más decimales distintos de cero.
 * Con round=true redondea half-away-from-zero (sólo para campos derivados documentados).
 */
export function toScaled(raw, scale, { round = false } = {}) {
  if (raw === null || raw === undefined || raw === '') return { v: null, exact: true };
  if (typeof raw === 'number' && !Number.isFinite(raw)) return { v: String(raw), exact: false, invalid: true };
  const d = parseDecimal(raw);
  if (!d) return { v: String(raw), exact: false, invalid: true };
  if (d.scale <= scale) {
    return { v: d.int * 10n ** BigInt(scale - d.scale), exact: true };
  }
  const div = 10n ** BigInt(d.scale - scale);
  const q = d.int / div;
  const r = d.int % div;
  if (r === 0n) return { v: q, exact: true };
  if (round) {
    const abs = r < 0n ? -r : r;
    const up = abs * 2n >= div ? (d.int < 0n ? -1n : 1n) : 0n;
    return { v: q + up, exact: false, rounded: true };
  }
  // No se presume redondeo: el valor canónico conserva la precisión completa como texto.
  return { v: `${d.int}e-${d.scale}`, exact: false };
}

export function canonDate(raw) {
  if (raw === null || raw === undefined || raw === '') return { v: null };
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { v: s };
  const m = /^(\d{4}-\d{2}-\d{2})[ T]\d{2}:\d{2}/.exec(s);
  if (m) return { v: m[1], lossy: `hora descartada (${s.slice(11)})` };
  return { v: s, invalid: true };
}

/** Timestamps a ISO UTC 'YYYY-MM-DDTHH:MM:SS[.frac]Z'. Texto SQLite sin zona = UTC (datetime('now')). */
export function canonTimestamp(raw) {
  if (raw === null || raw === undefined || raw === '') return { v: null };
  const s = String(raw).trim();
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]00(?::?00)?)?$/.exec(s);
  if (m) {
    const frac = (m[3] || '').replace(/0+$/, '');
    return { v: `${m[1]}T${m[2]}${frac ? `.${frac}` : ''}Z` };
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) {
    return { v: new Date(t).toISOString().replace('.000Z', 'Z') };
  }
  return { v: s, invalid: true };
}

export function canonBool(raw, nullable) {
  if (raw === null || raw === undefined) return nullable ? { v: null } : { v: null, invalid: true };
  if (raw === true || raw === 'true' || raw === 't') return { v: true };
  if (raw === false || raw === 'false' || raw === 'f') return { v: false };
  const n = Number(raw);
  if (n === 0 || n === 1) return { v: n === 1 };
  return { v: String(raw), invalid: true };
}

export function canonInt(raw) {
  if (raw === null || raw === undefined || raw === '') return { v: null };
  const s = String(raw).trim();
  if (/^-?\d+$/.test(s)) return { v: BigInt(s) };
  if (typeof raw === 'number' && Number.isInteger(raw)) return { v: BigInt(raw) };
  return { v: s, invalid: true };
}

export function canonJson(raw) {
  if (raw === null || raw === undefined) return { v: null };
  if (typeof raw !== 'string') return { v: stableStringify(raw) };
  try {
    return { v: stableStringify(JSON.parse(raw)) };
  } catch {
    return { v: stableStringify(raw) };
  }
}
