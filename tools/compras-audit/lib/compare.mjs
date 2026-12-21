// Comparación de manifiestos origen vs destino: faltantes, sobrantes, diferencias de campo y de relación,
// duplicados y totales en centavos. Un total coincidente NO implica conciliación.
import { TABLES } from './contract.mjs';
import { MANIFEST_KIND, MANIFEST_VERSION, formatCents } from './manifest.mjs';

export const EXIT = { OK: 0, DIFF: 1, CONTRACT: 2 };

export function compareManifests(src, dst) {
  const result = { verdict: 'OK', exitCode: EXIT.OK, notes: [], contract: [], tables: {}, totals: {}, tickets: {}, anomalies: { source: [], dest: [] } };
  for (const [m, side] of [[src, 'source'], [dst, 'dest']]) {
    if (m?.kind !== MANIFEST_KIND || m.version !== MANIFEST_VERSION) result.contract.push(`manifiesto ${side} con formato desconocido`);
    else if (m.side !== side) result.contract.push(`se esperaba un manifiesto de ${side}, llegó ${m.side}`);
  }
  if (result.contract.length) return finish(result);
  if (src.body.contract !== dst.body.contract) result.contract.push(`contratos distintos (${src.body.contract} vs ${dst.body.contract})`);
  if (src.meta?.textMode !== dst.meta?.textMode) result.contract.push('modos de texto distintos (hash vs plain): regenerar ambos igual');
  for (const a of src.body.anomalies) if (a.code === 'contrato') result.contract.push(`origen ${a.table}: ${a.detail}`);
  for (const a of dst.body.anomalies) if (a.code === 'contrato') result.contract.push(`destino ${a.table}: ${a.detail}`);
  if (result.contract.length) return finish(result);

  let diffCount = 0;
  for (const table of TABLES) {
    const s = src.body.tables[table.name];
    const d = dst.body.tables[table.name];
    const r = { sourceCount: s.count, destCount: d.count, missing: [], extra: [], changed: [], extraDuplicatesOf: [] };
    const srcByContent = new Map(Object.entries(s.rows).map(([k, v]) => [v.c, k]));
    for (const [k, sv] of Object.entries(s.rows)) {
      const dv = d.rows[k];
      if (!dv) { r.missing.push(k); continue; }
      if (dv.h === sv.h) continue;
      const fields = [];
      for (const f of table.fields) {
        const a = sv.f[f.name];
        const b = dv.f[f.name];
        if (JSON.stringify(a) !== JSON.stringify(b)) fields.push({ field: f.name, relation: f.type.startsWith('ref:'), source: a, dest: b });
      }
      r.changed.push({ key: k, fields });
    }
    for (const [k, dv] of Object.entries(d.rows)) {
      if (s.rows[k]) continue;
      r.extra.push(k);
      const twin = srcByContent.get(dv.c);
      if (twin !== undefined) r.extraDuplicatesOf.push({ key: k, sameContentAs: twin });
    }
    diffCount += r.missing.length + r.extra.length + r.changed.length;
    if (s.count !== d.count || r.missing.length || r.extra.length || r.changed.length) result.tables[table.name] = r;
    else result.tables[table.name] = { sourceCount: s.count, destCount: d.count, ok: true };
    for (const [field, sv] of Object.entries(s.sums)) {
      const dv = d.sums[field] ?? { sum: '0', nonExact: 0 };
      result.totals[`${table.name}.${field}`] = { source: sv.sum, dest: dv.sum, equal: sv.sum === dv.sum && sv.nonExact === dv.nonExact };
    }
  }

  // Tickets: total declarado (total ?? lines_total) y suma de líneas, globales y por ticket.
  const st = src.body.tickets;
  const dt = dst.body.tickets;
  result.tickets.declaredTotal = { source: st.declaredTotalCents, dest: dt.declaredTotalCents, equal: st.declaredTotalCents === dt.declaredTotalCents };
  result.tickets.lineAmounts = { source: st.lineAmountsCents, dest: dt.lineAmountsCents, equal: st.lineAmountsCents === dt.lineAmountsCents };
  result.tickets.perTicket = [];
  for (const [k, sp] of Object.entries(st.perTicket)) {
    const dp = dt.perTicket[k];
    if (!dp) continue; // ya figura como faltante
    const diffs = ['total', 'lines', 'sumAmountCents', 'sumQtyMilli', 'linesDigest'].filter((f) => JSON.stringify(sp[f]) !== JSON.stringify(dp[f]));
    if (diffs.length) result.tickets.perTicket.push({ key: k, fields: diffs.map((f) => ({ field: f, source: sp[f], dest: dp[f] })) });
  }
  diffCount += result.tickets.perTicket.length;

  result.anomalies.source = src.body.anomalies.filter((a) => a.severity !== 'info');
  result.anomalies.dest = dst.body.anomalies.filter((a) => a.severity !== 'info');
  const errors = [...result.anomalies.source, ...result.anomalies.dest].filter((a) => a.severity === 'error').length;

  if (diffCount || errors) {
    result.verdict = 'DIFERENCIAS';
    result.exitCode = EXIT.DIFF;
    if (result.tickets.declaredTotal.equal) {
      result.notes.push(`El total de tickets coincide (${formatCents(st.declaredTotalCents)}) pero hay ${diffCount} diferencia(s) y ${errors} anomalía(s) de severidad error: NO está conciliado.`);
    }
  }
  return finish(result);
}

function finish(r) {
  if (r.contract.length) {
    r.verdict = 'CONTRATO';
    r.exitCode = EXIT.CONTRACT;
    r.notes.push('El contrato no se cumple: no se compararon datos y no se presume paridad.');
  }
  return r;
}

export function formatComparison(r, { limit = 20 } = {}) {
  const L = [`Veredicto: ${r.verdict}`];
  for (const c of r.contract) L.push(`  contrato: ${c}`);
  for (const n of r.notes) L.push(`  ! ${n}`);
  if (r.verdict === 'CONTRATO') return L.join('\n');
  L.push('Tablas:');
  for (const [t, v] of Object.entries(r.tables)) {
    if (v.ok) { L.push(`  ${t}: ${v.sourceCount} = ${v.destCount} OK`); continue; }
    L.push(`  ${t}: origen ${v.sourceCount}, destino ${v.destCount}, faltan ${v.missing.length}, sobran ${v.extra.length}, cambian ${v.changed.length}`);
    for (const k of v.missing.slice(0, limit)) L.push(`    - falta ${k}`);
    for (const k of v.extra.slice(0, limit)) L.push(`    + sobra ${k}`);
    for (const d of v.extraDuplicatesOf.slice(0, limit)) L.push(`    = ${d.key} duplica el contenido de ${d.sameContentAs}`);
    for (const c of v.changed.slice(0, limit)) {
      L.push(`    ~ ${c.key}: ${c.fields.map((f) => `${f.relation ? 'relación ' : ''}${f.field} ${JSON.stringify(f.source)} -> ${JSON.stringify(f.dest)}`).join('; ')}`);
    }
  }
  L.push(`Total tickets: origen ${formatCents(r.tickets.declaredTotal.source)}, destino ${formatCents(r.tickets.declaredTotal.dest)} ${r.tickets.declaredTotal.equal ? '(=)' : '(DIFERENTE)'}`);
  L.push(`Suma de líneas: origen ${formatCents(r.tickets.lineAmounts.source)}, destino ${formatCents(r.tickets.lineAmounts.dest)} ${r.tickets.lineAmounts.equal ? '(=)' : '(DIFERENTE)'}`);
  for (const p of r.tickets.perTicket.slice(0, limit)) L.push(`  ticket ${p.key}: ${p.fields.map((f) => `${f.field} ${JSON.stringify(f.source)} -> ${JSON.stringify(f.dest)}`).join('; ')}`);
  const badTotals = Object.entries(r.totals).filter(([, v]) => !v.equal);
  if (badTotals.length) L.push(`Sumas distintas: ${badTotals.map(([k, v]) => `${k} ${v.source}->${v.dest}`).join(', ')}`);
  for (const side of ['source', 'dest']) {
    for (const a of r.anomalies[side].slice(0, limit)) L.push(`  [${side === 'source' ? 'origen' : 'destino'} ${a.severity}] ${a.code} ${a.table} ${a.key ?? ''} ${a.detail ?? ''}`);
  }
  return L.join('\n');
}
