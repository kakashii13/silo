// Construcción de manifiestos canónicos y reproducibles a partir de filas crudas (origen o destino).
import {
  canonBool, canonDate, canonInt, canonJson, canonTimestamp, sha256, stableStringify, toScaled,
} from './canon.mjs';
import { TABLES, TABLE_BY_NAME } from './contract.mjs';

export const MANIFEST_KIND = 'compras-audit-manifest';
export const MANIFEST_VERSION = 1;
export const CONTRACT_DIGEST = sha256(stableStringify(TABLES)).slice(0, 16);

const SCALE = { money: 2, dec3: 3, dec4: 4 };
const textHash = (s) => `h:${sha256(s).slice(0, 16)}`;

/**
 * @param {object} input
 * @param {'source'|'dest'} input.side
 * @param {Record<string, object[]>} input.tables  filas con nombres de campo del contrato.
 *        En destino: `id` = source_id, `_dest_id` = id físico y las refs son ids físicos de destino.
 * @param {object[]} [input.schemaIssues]
 * @param {object} [input.meta]  metadatos fuera del digest (rutas, conteos extra, etc.).
 * @param {boolean} [input.plain] incluir textos en claro (por defecto se guardan como hash).
 */
export function buildManifest({ side, tables, schemaIssues = [], meta = {}, plain = false }) {
  const anomalies = schemaIssues.map((i) => ({ severity: 'error', code: 'contrato', ...i }));
  const add = (severity, code, table, key, detail) => anomalies.push({ severity, code, table, key, detail });

  // Mapas id físico de destino -> id de origen para traducir relaciones.
  const idMaps = {};
  if (side === 'dest') {
    for (const t of ['products', 'tickets']) {
      idMaps[t] = new Map((tables[t] ?? []).map((r) => [String(r._dest_id), r.id ?? null]));
    }
  }

  const resolveRef = (refTable, raw, table, rowLabel, field) => {
    if (raw === null || raw === undefined) return null;
    if (side === 'source') {
      const c = canonInt(raw);
      if (c.invalid) add('error', 'valor_invalido', table, rowLabel, `${field}=${String(raw)}`);
      return c.v;
    }
    const map = idMaps[refTable];
    const key = String(raw);
    if (!map.has(key)) {
      add('error', 'relacion_huerfana', table, rowLabel, `${field} -> ${refTable} destino #${key} no existe`);
      return `huerfano#${key}`;
    }
    const src = map.get(key);
    if (src === null || src === undefined) return `sin-origen#${key}`;
    return canonInt(src).v;
  };

  const canonField = (table, field, raw, rowLabel) => {
    const t = field.type;
    if (t.startsWith('ref:')) return resolveRef(t.slice(4), raw, table.name, rowLabel, field.name);
    let r;
    switch (t) {
      case 'text':
        if (raw === null || raw === undefined) return null;
        return plain ? String(raw) : textHash(String(raw));
      case 'int': r = canonInt(raw); break;
      case 'bool': r = canonBool(raw, false); break;
      case 'bool?': r = canonBool(raw, true); break;
      case 'date': r = canonDate(raw); break;
      case 'ts': r = canonTimestamp(raw); break;
      case 'json': r = canonJson(raw); break;
      default: {
        r = toScaled(raw, SCALE[t], { round: Boolean(field.round) });
        if (r.invalid) break;
        if (!r.exact && r.rounded) add('info', 'redondeo_esperado', table.name, rowLabel, `${field.name}=${String(raw)}`);
        else if (!r.exact) add('error', 'precision_excede_destino', table.name, rowLabel, `${field.name}=${String(raw)} no cabe en escala ${SCALE[t]}`);
      }
    }
    if (r.invalid) add('error', 'valor_invalido', table.name, rowLabel, `${field.name}=${String(raw)}`);
    if (r.lossy) add('warning', 'perdida_en_destino', table.name, rowLabel, `${field.name}: ${r.lossy}`);
    return r.v;
  };

  const out = {};
  const canonRowsByTable = {};
  for (const table of TABLES) {
    const rows = tables[table.name] ?? [];
    const recs = new Map();
    const contentSeen = new Map();
    const lowerNames = new Map();
    const sums = {};
    for (const raw of rows) {
      const rowLabel = side === 'dest' && raw._dest_id != null ? `destino#${raw._dest_id}` : stableStringify(table.key.map((k) => raw[k]));
      const f = {};
      for (const field of table.fields) f[field.name] = canonField(table, field, raw[field.name], rowLabel);
      let key = stableStringify(table.key.map((k) => f[k]));
      if (table.key.some((k) => f[k] === null)) {
        key = `sin-origen#${raw._dest_id ?? '?'}`;
        add('error', 'sin_clave_origen', table.name, key, 'fila sin identificador de origen');
      }
      if (recs.has(key)) {
        add('error', 'clave_duplicada', table.name, key, 'la misma clave de origen aparece más de una vez');
        let n = 2;
        while (recs.has(`${key}#dup${n}`)) n++;
        key = `${key}#dup${n}`;
      }
      const fJson = JSON.parse(stableStringify(f));
      // Hash de contenido: sin id ni marcas de tiempo, para detectar la misma fila bajo otra clave.
      const content = {};
      for (const field of table.fields) if (field.name !== 'id' && field.type !== 'ts') content[field.name] = fJson[field.name];
      const c = sha256(stableStringify(content)).slice(0, 16);
      const prev = contentSeen.get(c);
      if (prev !== undefined) add('warning', 'contenido_repetido', table.name, key, `mismo contenido que ${prev}`);
      else contentSeen.set(c, key);
      if (table.name === 'products' && raw.name != null) {
        // lower() de PostgreSQL pliega Unicode; NOCASE de SQLite sólo ASCII: 'AZÚCAR' y 'azúcar' conviven en origen.
        const n = String(raw.name).trim().toLowerCase();
        if (lowerNames.has(n)) add('error', 'colision_nombre_ci', 'products', key, `colisiona con ${lowerNames.get(n)} bajo lower(trim(name))`);
        else lowerNames.set(n, key);
      }
      recs.set(key, { h: sha256(stableStringify(fJson)).slice(0, 16), c, f: fJson });
      for (const field of table.fields) {
        if (!SCALE[field.type]) continue;
        const v = f[field.name];
        sums[field.name] ??= { sum: 0n, nonExact: 0 };
        if (typeof v === 'bigint') sums[field.name].sum += v;
        else if (v !== null) sums[field.name].nonExact++;
      }
    }
    canonRowsByTable[table.name] = recs;
    const sortedKeys = [...recs.keys()].sort();
    const rowsObj = {};
    for (const k of sortedKeys) rowsObj[k] = recs.get(k);
    out[table.name] = {
      count: recs.size,
      digest: sha256(sortedKeys.map((k) => `${k}\t${recs.get(k).h}`).join('\n')).slice(0, 16),
      sums: Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, { sum: v.sum.toString(), nonExact: v.nonExact }])),
      rows: rowsObj,
    };
  }

  businessChecks(canonRowsByTable, add);
  const tickets = ticketSummary(canonRowsByTable, add);

  const body = JSON.parse(stableStringify({ contract: CONTRACT_DIGEST, tables: out, tickets, anomalies: sortAnomalies(anomalies) }));
  return {
    kind: MANIFEST_KIND,
    version: MANIFEST_VERSION,
    side,
    digest: sha256(stableStringify(body)),
    generatedAt: new Date().toISOString(),
    meta: { ...meta, textMode: plain ? 'plain' : 'hash' },
    body,
  };
}

function sortAnomalies(list) {
  return list
    .map((a) => JSON.parse(stableStringify(a)))
    .sort((a, b) => stableStringify(a).localeCompare(stableStringify(b)));
}

function businessChecks(t, add) {
  // Relaciones colgantes (válido en ambos lados).
  for (const table of TABLES) {
    for (const [key, rec] of t[table.name]) {
      for (const field of table.fields) {
        if (!field.type.startsWith('ref:')) continue;
        const v = rec.f[field.name];
        if (v === null || typeof v !== 'string' || !/^\d+$/.test(v)) continue;
        const refKey = stableStringify([v]);
        if (!t[field.type.slice(4)].has(refKey)) add('error', 'relacion_huerfana', table.name, key, `${field.name} -> ${field.type.slice(4)} ${v} no existe`);
      }
    }
  }
  // Tickets del mismo comercio, día y total: posible duplicado (se informa, no se bloquea).
  const tk = new Map();
  for (const [key, rec] of t.tickets) {
    const k = stableStringify([rec.f.store_code, rec.f.date, rec.f.total ?? rec.f.lines_total]);
    if (tk.has(k)) add('warning', 'posible_ticket_duplicado', 'tickets', key, `mismo comercio/fecha/total que ${tk.get(k)}`);
    else tk.set(k, key);
  }
}

function ticketSummary(t, add) {
  const per = {};
  let declared = 0n;
  let linesTotal = 0n;
  let lineAmounts = 0n;
  for (const [key, rec] of t.tickets) {
    const total = rec.f.total ?? rec.f.lines_total;
    if (isInt(total)) declared += BigInt(total);
    if (isInt(rec.f.lines_total)) linesTotal += BigInt(rec.f.lines_total);
    per[key] = { total, lines_total: rec.f.lines_total, lines: 0, amount: 0n, qty: 0n, lineDigests: [] };
  }
  for (const [lkey, rec] of t.ticket_lines) {
    const tkey = stableStringify([rec.f.ticket_id]);
    const p = per[tkey];
    if (!p) continue;
    p.lines++;
    if (isInt(rec.f.amount)) p.amount += BigInt(rec.f.amount);
    if (isInt(rec.f.qty)) p.qty += BigInt(rec.f.qty);
    p.lineDigests.push(`${lkey}:${rec.f.product_id ?? '-'}:${rec.h}`);
  }
  const perTicket = {};
  for (const [k, p] of Object.entries(per)) {
    lineAmounts += p.amount;
    if (isInt(p.lines_total) && BigInt(p.lines_total) !== p.amount) {
      add('warning', 'lineas_no_suman', 'tickets', k, `suma de líneas ${p.amount} vs lines_total ${p.lines_total} (centavos)`);
    }
    perTicket[k] = {
      total: p.total,
      lines_total: p.lines_total,
      lines: p.lines,
      sumAmountCents: p.amount.toString(),
      sumQtyMilli: p.qty.toString(),
      linesMatchTotal: isInt(p.lines_total) ? BigInt(p.lines_total) === p.amount : null,
      linesDigest: sha256(p.lineDigests.sort().join('\n')).slice(0, 16),
    };
  }
  return {
    declaredTotalCents: declared.toString(),
    linesTotalCents: linesTotal.toString(),
    lineAmountsCents: lineAmounts.toString(),
    perTicket,
  };
}

const isInt = (v) => typeof v === 'bigint' || (typeof v === 'string' && /^-?\d+$/.test(v));

export function formatCents(c) {
  const n = BigInt(c);
  const neg = n < 0n;
  const a = neg ? -n : n;
  const ent = (a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '-' : ''}$${ent},${(a % 100n).toString().padStart(2, '0')}`;
}

export { TABLE_BY_NAME };
