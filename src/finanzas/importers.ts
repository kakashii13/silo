// Importadores reales de Finanzas Personales (CSV, XLSX y PDF) con autodetección de formato.
// Reutiliza unpdf para PDFs y el lector liviano node:zlib (./xlsx.js) para .xlsx.
import { createHash } from 'node:crypto';
import { extractPdfText } from '../extract/pdf.js';
import { makeSourceRef, parseDateToIso, parseInstallmentTag, round2 } from './logic.js';
import type {
  CreatePositionInput,
  FinanzasAssetType,
  FinanzasTxKind,
  ParsedImportRow,
} from './types.js';
import { readXlsxSheetRows } from './xlsx.js';

export type ImportParserOption =
  | 'auto'
  | 'mercado-pago'
  | 'icbc-cuenta-pdf'
  | 'icbc-visa-pdf'
  | 'icbc-master-pdf'
  | 'balanz-pdf'
  | 'binance-pdf';

export type DetectedImportFormat = Exclude<ImportParserOption, 'auto'>;

export interface FileImportOptions {
  filename: string;
  parser?: ImportParserOption;
  ownerNameHint?: string | null;
}

export interface FileImportResult {
  detected_format: DetectedImportFormat;
  kind: 'transactions' | 'positions';
  summary: Record<string, unknown>;
  rows: ParsedImportRow[];
  positions: CreatePositionInput[];
  warnings: string[];
}

const SPANISH_MONTHS: Record<string, string> = {
  ene: '01',
  jan: '01',
  feb: '02',
  mar: '03',
  abr: '04',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  ago: '08',
  aug: '08',
  sep: '09',
  set: '09',
  oct: '10',
  nov: '11',
  dic: '12',
  dec: '12',
};

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[,;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parsea importes argentinos (`12.345,67`, `-12.345,67`, `14.996,20-`, `1234.56`). */
export function parseArNumber(raw: string): number | null {
  let s = raw.trim().replace(/\s+/g, '').replace(/(ARS|USD|USDT|U\$S|US\$|U\$D|\$)/gi, '');
  if (!s) return null;
  let neg = false;
  if (s.startsWith('-') || s.startsWith('(')) neg = true;
  if (s.endsWith('-') || s.endsWith(')')) neg = true;
  s = s.replace(/[()+\-]/g, '');
  if (!s) return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      // 12.345,67
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      // 12,345.67
      s = s.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    const decimals = s.length - lastComma - 1;
    s = decimals === 3 ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (lastDot > -1) {
    const decimals = s.length - lastDot - 1;
    if (decimals === 3) s = s.replace(/\./g, '');
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/** Parsea importes en formato US (`1,234.56`, `$0.000123`, `-45.67`). */
function parseUsNumber(raw: string): number | null {
  let s = raw.trim().replace(/\s+/g, '').replace(/(USD|USDT|U\$S|US\$|\$)/gi, '');
  if (!s) return null;
  const neg = s.startsWith('-') || s.startsWith('(') || s.endsWith('-');
  s = s.replace(/[()+\-,]/g, '');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/** Parsea fecha tipo `19 Dic 26`, `01-Nov-26`, `12.11.26`, `26/11/2026`, `2026/12/21`. */
function parseFlexibleDate(raw: string): string | null {
  const s = raw.trim();
  const ymdSlash = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(s);
  if (ymdSlash) {
    return `${ymdSlash[1]}-${ymdSlash[2]!.padStart(2, '0')}-${ymdSlash[3]!.padStart(2, '0')}`;
  }
  const dmyDot = /^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/.exec(s);
  if (dmyDot) {
    let year = dmyDot[3]!;
    if (year.length === 2) year = Number(year) >= 70 ? `19${year}` : `20${year}`;
    return `${year}-${dmyDot[2]!.padStart(2, '0')}-${dmyDot[1]!.padStart(2, '0')}`;
  }
  const dMonY = /^(\d{1,2})[\s/-]([A-Za-záéíóúÁÉÍÓÚ]{3})[a-z]*[\s/-](\d{2,4})$/.exec(s);
  if (dMonY) {
    const mon = SPANISH_MONTHS[dMonY[2]!.toLowerCase().slice(0, 3)];
    if (mon) {
      let year = dMonY[3]!;
      if (year.length === 2) year = Number(year) >= 70 ? `19${year}` : `20${year}`;
      return `${year}-${mon}-${dMonY[1]!.padStart(2, '0')}`;
    }
  }
  return parseDateToIso(s);
}

/** Deduplica líneas que PDF.js duplica concatenadas por efecto bold/sombra. */
function dedupePdfLine(line: string): string {
  const s = line.trim();
  if (s.length >= 16 && s.length % 2 === 0) {
    const half = s.length / 2;
    if (s.slice(0, half) === s.slice(half)) return s.slice(0, half).trim();
  }
  // A veces hay 2 copias exactas separadas por espacio o prefijo de fecha repetido (DD.MM.YY ... DD.MM.YY ...)
  const visaDup = /^(\d{2}\.\d{2}\.\d{2}\s+[\s\S]+?)\1$/.exec(s);
  if (visaDup) return visaDup[1]!.trim();
  return s;
}

function guessMerchantCategory(merchant: string): string {
  const d = normalizeText(merchant);
  if (/coto|dia\b|carrefour|jumbo|disco|vea|supermercado|chango|farmacity|dietetica|verduleria|carniceria|panaderia|kiosco|almacen/.test(d)) {
    return 'Supermercado';
  }
  if (/edesur|edenor|metrogas|aysa|fibertel|personal|movistar|claro|telecom|tuenti|internet|expensas|alquiler|gcba|afip|abl|agip|arba|federacion pat|seguro|servicio/.test(d)) {
    return 'Servicios';
  }
  if (/smart fit|megatlon|sportclub|gym|gimnasio|crossfit|pilates/.test(d)) {
    return 'Gimnasio';
  }
  if (/farmacia|osde|swiss|galeno|medic|salud|clinic|consultorio|hospital|odont|laboratorio/.test(d)) {
    return 'Salud';
  }
  if (/cabify|uber|didi|ypf|shell|axion|sube|peaje|nafta|estacion|transporte|aerolineas|flybondi|jetsmart/.test(d)) {
    return 'Transporte';
  }
  if (/netflix|spotify|youtube|disney|prime\s*video|primevideo|hbo|max\b|paramount|apple\.com|google\s*\*?work|anthropic|claud|openai|chatgpt|microsoft|pedidosya plus|dlocal|ebanx|suscrip/.test(d)) {
    return 'Suscripciones';
  }
  if (/coffee|cafe|starbucks|rappi|pedidosya|restaurant|bar\b|birra|pizza|burger|mcdonald|helado|sushi|cervecer|salida|cine|teatro|entrada/.test(d)) {
    return 'Salidas';
  }
  return 'Otros';
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function detectDelimiter(header: string): string {
  const semicolons = (header.match(/;/g) ?? []).length;
  const tabs = (header.match(/\t/g) ?? []).length;
  const commas = (header.match(/,/g) ?? []).length;
  if (tabs >= semicolons && tabs >= commas && tabs > 0) return '\t';
  if (semicolons >= commas && semicolons > 0) return ';';
  return ',';
}

function ownerMatches(target: string, ownerNameHint?: string | null): boolean {
  if (!ownerNameHint || !ownerNameHint.trim()) return false;
  const targetNorm = normalizeText(target);
  const tokens = normalizeText(ownerNameHint)
    .split(' ')
    .filter((t) => t.length >= 3);
  if (tokens.length === 0) return false;
  const matched = tokens.filter((t) => targetNorm.includes(t));
  return matched.length >= Math.min(2, tokens.length);
}

// ---------------------------------------------------------------------------
// 1. Mercado Pago account_statement (.csv y .xlsx)
// ---------------------------------------------------------------------------

function extractMpMerchant(rawType: string): string {
  const cleaned = rawType
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^pago\s+(?:con\s+qr|en\s+tienda\s+f[ií]sica|de\s+servicio|dlocal|ebanx)\s+/i, '')
    .replace(/^transferencia\s+(?:enviada|recibida)\s+/i, '')
    .replace(/^dinero\s+(?:reservado|retirado)\s+/i, '')
    .trim();
  return (cleaned || rawType.trim()).slice(0, 120);
}

function parseMercadoPagoMatrix(rowsMatrix: string[][], ownerNameHint?: string | null): FileImportResult {
  const summary: Record<string, unknown> = {
    initial_balance: null as number | null,
    credits: null as number | null,
    debits: null as number | null,
    final_balance: null as number | null,
    computed_net: 0,
    row_count: 0,
  };
  const warnings: string[] = [];

  // Buscar fila de resumen INITIAL_BALANCE
  const summaryHeaderIdx = rowsMatrix.findIndex((r) =>
    r.some((c) => normalizeText(c) === 'initial_balance' || normalizeText(c) === 'initial balance'),
  );
  if (summaryHeaderIdx >= 0 && rowsMatrix[summaryHeaderIdx + 1]) {
    const h = rowsMatrix[summaryHeaderIdx]!.map((c) => c.trim().toUpperCase());
    const v = rowsMatrix[summaryHeaderIdx + 1]!;
    const getVal = (key: string) => {
      const idx = h.indexOf(key);
      return idx >= 0 && v[idx] !== undefined ? parseArNumber(v[idx]!) : null;
    };
    summary.initial_balance = getVal('INITIAL_BALANCE');
    summary.credits = getVal('CREDITS');
    summary.debits = getVal('DEBITS');
    summary.final_balance = getVal('FINAL_BALANCE');
  }

  // Buscar cabecera de tabla de movimientos RELEASE_DATE
  const headerIdx = rowsMatrix.findIndex((r) => r.some((c) => c.trim().toUpperCase() === 'RELEASE_DATE'));
  if (headerIdx < 0) {
    throw new Error('El archivo no contiene la cabecera RELEASE_DATE de Mercado Pago account_statement');
  }

  const headers = rowsMatrix[headerIdx]!.map((c) => c.trim().toUpperCase());
  const dateIdx = headers.indexOf('RELEASE_DATE');
  const typeIdx = headers.indexOf('TRANSACTION_TYPE');
  const refIdx = headers.indexOf('REFERENCE_ID');
  const netIdx = headers.indexOf('TRANSACTION_NET_AMOUNT');
  const partialIdx = headers.indexOf('PARTIAL_BALANCE');

  if (dateIdx < 0 || typeIdx < 0 || netIdx < 0) {
    throw new Error('Faltan columnas requeridas (RELEASE_DATE, TRANSACTION_TYPE, TRANSACTION_NET_AMOUNT)');
  }

  const rows: ParsedImportRow[] = [];
  let computedNet = 0;
  let lastPartialBalance: number | null = null;
  const occSeen = new Map<string, number>();

  for (let i = headerIdx + 1; i < rowsMatrix.length; i++) {
    const cols = rowsMatrix[i]!;
    if (!cols.length || cols.every((c) => !c.trim())) continue;
    const occurred_at = parseFlexibleDate(cols[dateIdx] ?? '');
    const rawType = (cols[typeIdx] ?? '').replace(/\s+/g, ' ').trim();
    const rawAmount = parseArNumber(cols[netIdx] ?? '');
    const refId = refIdx >= 0 ? (cols[refIdx] ?? '').trim() : '';
    if (!occurred_at || rawAmount === null) continue;
    if (partialIdx >= 0 && cols[partialIdx]) {
      const pb = parseArNumber(cols[partialIdx]!);
      if (pb !== null) lastPartialBalance = pb;
    }
    if (rawAmount === 0) continue;

    computedNet += rawAmount;
    const normType = normalizeText(rawType);
    let kind: FinanzasTxKind;
    let category: string;
    const merchant = extractMpMerchant(rawType);

    if (/^dinero\s+(reservado|retirado)/.test(normType)) {
      kind = 'transfer';
      category = 'Reservas MP';
    } else if (/^rendimientos\b/.test(normType)) {
      kind = 'income';
      category = 'Rendimientos';
    } else if (/^ingreso de dinero\b/.test(normType)) {
      kind = 'transfer';
      category = 'Fondeo';
    } else if (/^transferencia recibida\b/.test(normType)) {
      if (ownerMatches(rawType, ownerNameHint)) {
        kind = 'transfer';
        category = 'Transferencia propia';
      } else {
        kind = 'income';
        category = 'Ingresos';
      }
    } else if (/^transferencia enviada\b/.test(normType)) {
      if (ownerMatches(rawType, ownerNameHint)) {
        kind = 'transfer';
        category = 'Transferencia propia';
      } else {
        kind = 'expense';
        category = 'Transferencias';
      }
    } else if (/^pago\s+(con qr|en tienda fisica|de servicio|dlocal|ebanx)/.test(normType)) {
      kind = 'expense';
      category = guessMerchantCategory(merchant);
    } else if (rawAmount > 0) {
      kind = 'income';
      category = /reintegro|devolucion/.test(normType) ? 'Reintegro' : 'Ingresos';
    } else {
      kind = 'expense';
      category = guessMerchantCategory(merchant);
    }

    const baseRef = refId
      ? `mp:${refId}`
      : makeSourceRef('csv', ['mp', occurred_at, rawType, round2(Math.abs(rawAmount)), kind]);
    const occ = occSeen.get(baseRef) ?? 0;
    occSeen.set(baseRef, occ + 1);
    const source_ref = occ === 0 ? baseRef : `${baseRef}:${occ}`;

    rows.push({
      occurred_at,
      description: rawType || 'Movimiento Mercado Pago',
      merchant: merchant || null,
      category,
      amount: round2(Math.abs(rawAmount)),
      currency: 'ARS',
      kind,
      installment_number: null,
      installment_total: null,
      source_type: 'csv',
      source_ref,
      direction: rawAmount > 0 ? 'in' : 'out',
    });
  }

  summary.computed_net = round2(computedNet);
  summary.row_count = rows.length;
  summary.last_partial_balance = lastPartialBalance;

  if (typeof summary.final_balance === 'number' && typeof lastPartialBalance === 'number') {
    const diff = round2(summary.final_balance - lastPartialBalance);
    if (Math.abs(diff) > 1) {
      warnings.push(`El último saldo parcial (${lastPartialBalance}) difiere del FINAL_BALANCE (${summary.final_balance}) en ${diff}.`);
    }
  }
  if (!ownerNameHint && rows.some((r) => /^transferencia (enviada|recibida)/i.test(r.description))) {
    warnings.push('Tip: podés indicar tu nombre propio para clasificar transferencias entre tus cuentas como transferencia y no gasto/ingreso.');
  }

  return {
    detected_format: 'mercado-pago',
    kind: 'transactions',
    summary,
    rows,
    positions: [],
    warnings,
  };
}

export function parseMercadoPagoCsv(content: string, ownerNameHint?: string | null): FileImportResult {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error('El CSV de Mercado Pago está vacío o incompleto');
  }
  const delimiter = detectDelimiter(lines[0]!);
  const matrix = lines.map((l) => splitCsvLine(l, delimiter));
  return parseMercadoPagoMatrix(matrix, ownerNameHint);
}

export function parseMercadoPagoXlsx(data: Uint8Array | Buffer, ownerNameHint?: string | null): FileImportResult {
  const matrix = readXlsxSheetRows(data);
  return parseMercadoPagoMatrix(matrix, ownerNameHint);
}

// ---------------------------------------------------------------------------
// 1b. ICBC Movimientos de cuenta bancaria PDF
// ---------------------------------------------------------------------------

function classifyIcbcAccountMovement(description: string, rawAmount: number): {
  kind: FinanzasTxKind;
  category: string;
  merchant: string | null;
} {
  const clean = description.replace(/\s+/g, ' ').trim();
  const norm = normalizeText(clean);

  if (/^acred sueldo\b/.test(norm)) {
    return { kind: 'income', category: 'Sueldo', merchant: clean.slice(0, 80) };
  }
  if (/^liquidacion de intereses\b/.test(norm)) {
    return { kind: 'income', category: 'Rendimientos', merchant: 'ICBC' };
  }
  if (/^trans pag prov\b/.test(norm)) {
    return { kind: 'income', category: 'Ingresos', merchant: clean.slice(0, 80) };
  }
  if (/^pago tarjeta (visa|mastercard)\b/.test(norm)) {
    const brand = /visa/.test(norm) ? 'ICBC Visa' : 'ICBC Mastercard';
    return { kind: 'card_payment', category: 'Pago tarjeta', merchant: brand };
  }
  if (
    /deb prea debin 30703088534\b/.test(norm) ||
    /^transf ctas vinculadas\b/.test(norm) ||
    /^transf\.?\s*e\/bcos-online\b/.test(norm) ||
    /^transferencia push\b/.test(norm) ||
    /^transf\.?\s*a terc\b/.test(norm)
  ) {
    const merchant = /30703088534/.test(norm) ? 'Mercado Pago' : clean.slice(0, 80);
    return { kind: 'transfer', category: 'Transferencia bancaria', merchant };
  }
  if (/^extraccion tarjeta\b/.test(norm)) {
    return { kind: 'expense', category: 'Efectivo', merchant: 'Cajero ICBC' };
  }
  if (/^pago seguro\b/.test(norm)) {
    return { kind: 'expense', category: 'Seguros', merchant: clean.slice(0, 80) };
  }
  if (/^cpa\.?\s+/.test(norm)) {
    const merchant = clean.replace(/^CPA\.?\s+/i, '').trim().slice(0, 80) || clean.slice(0, 80);
    return { kind: 'expense', category: guessMerchantCategory(merchant), merchant };
  }
  if (rawAmount > 0) {
    return { kind: 'income', category: 'Ingresos', merchant: clean.slice(0, 80) };
  }
  return { kind: 'expense', category: guessMerchantCategory(clean), merchant: clean.slice(0, 80) };
}

export function parseIcbcCuentaPdfText(text: string): FileImportResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const summary: Record<string, unknown> = {
    bank: 'ICBC',
    initial_balance: null as number | null,
    final_balance: null as number | null,
    computed_net: 0,
    row_count: 0,
  };
  const warnings: string[] = [];

  type ParsedEntry = {
    occurred_at: string;
    description: string;
    rawAmount: number;
    balance: number;
  };
  const entries: ParsedEntry[] = [];

  const dateLineRe = /^(\d{2}-\d{2}-\d{4})$/;
  const amountsLineRe = /^\$\s*(-?[\d.,]+)\s+\$\s*(-?[\d.,]+)$/;

  for (let i = 0; i < lines.length - 2; i++) {
    const desc = lines[i]!;
    if (/^Movimientos de cuenta$/i.test(desc) || /^Descripci[oó]n\s+Monto\s+Saldo$/i.test(desc)) {
      continue;
    }
    const dateMatch = dateLineRe.exec(lines[i + 1]!);
    if (!dateMatch) continue;
    const amtMatch = amountsLineRe.exec(lines[i + 2]!);
    if (!amtMatch) continue;

    const occurred_at = parseDateToIso(dateMatch[1]!);
    const rawAmount = parseArNumber(amtMatch[1]!);
    const balance = parseArNumber(amtMatch[2]!);
    if (!occurred_at || rawAmount === null || balance === null) continue;

    entries.push({
      occurred_at,
      description: desc.replace(/\s+/g, ' ').trim(),
      rawAmount: round2(rawAmount),
      balance: round2(balance),
    });
    i += 2;
  }

  let computedNet = 0;
  const rows: ParsedImportRow[] = [];
  const occSeen = new Map<string, number>();

  for (const e of entries) {
    if (e.rawAmount === 0) continue;
    computedNet += e.rawAmount;
    const { kind, category, merchant } = classifyIcbcAccountMovement(e.description, e.rawAmount);
    const absAmt = round2(Math.abs(e.rawAmount));
    const digest = createHash('sha256')
      .update(JSON.stringify(['icbc-acc', e.occurred_at, e.description, e.rawAmount, e.balance]))
      .digest('hex');
    const baseRef = `icbc-acc:${digest}`;
    const occ = occSeen.get(baseRef) ?? 0;
    occSeen.set(baseRef, occ + 1);
    const source_ref = occ === 0 ? baseRef : `${baseRef}:${occ}`;

    rows.push({
      occurred_at: e.occurred_at,
      description: e.description,
      merchant,
      category,
      amount: absAmt,
      currency: 'ARS',
      kind,
      installment_number: null,
      installment_total: null,
      source_type: 'csv',
      source_ref,
      direction: e.rawAmount > 0 ? 'in' : 'out',
    });
  }

  summary.computed_net = round2(computedNet);
  summary.row_count = rows.length;

  if (entries.length > 0) {
    const isAscending = entries[0]!.occurred_at < entries[entries.length - 1]!.occurred_at;
    const newest = isAscending ? entries[entries.length - 1]! : entries[0]!;
    const oldest = isAscending ? entries[0]! : entries[entries.length - 1]!;
    summary.final_balance = round2(newest.balance);
    summary.initial_balance = round2(oldest.balance - oldest.rawAmount);
    const diff = round2((summary.initial_balance as number) + (summary.computed_net as number) - (summary.final_balance as number));
    if (Math.abs(diff) > 0.01) {
      warnings.push(
        `Diferencia de conciliación en cuenta ICBC: saldo inicial (${summary.initial_balance}) + neto (${summary.computed_net}) difiere del saldo final (${summary.final_balance}) en ${diff}.`,
      );
    }
  } else {
    warnings.push('No se detectaron movimientos con formato de cuenta bancaria ICBC en el PDF.');
  }

  return {
    detected_format: 'icbc-cuenta-pdf',
    kind: 'transactions',
    summary,
    rows,
    positions: [],
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 2. ICBC Visa Platinum PDF
// ---------------------------------------------------------------------------

function normalizeVisaLine(raw: string): string {
  // Primero quitar duplicado exacto por mitad o por prefijo DD.MM.YY repetido
  const deduped = dedupePdfLine(raw);
  // Buscar segunda ocurrencia exacta de un prefijo DD.MM.YY al pegarse dos copias de la misma línea
  const dateStart = /^(\d{2}\.\d{2}\.\d{2})\s+/.exec(deduped);
  if (dateStart) {
    const secondIdx = deduped.indexOf(dateStart[1]!, 8);
    if (secondIdx > 0) {
      const firstHalf = deduped.slice(0, secondIdx).trim();
      const secondHalf = deduped.slice(secondIdx).trim();
      // Si se repite el mismo patrón (ej. al menos los primeros 15 chars coinciden), quedarnos con la primera copia
      const prefixLen = Math.min(18, firstHalf.length, secondHalf.length);
      if (prefixLen >= 10 && firstHalf.slice(0, prefixLen) === secondHalf.slice(0, prefixLen)) {
        return firstHalf;
      }
      // Manejar caso donde el monto de la primera copia quedó pegado justo antes del DD.MM.YY de la segunda copia
      const firstClean = firstHalf.replace(/(\d{1,3}(?:\.\d{3})*,\d{2}-?)\d{0,2}$/, '$1');
      if (secondHalf.length >= firstClean.length - 4 && secondHalf.includes(dateStart[1]!)) {
        // Extraer desde el segundo DD.MM.YY que suele venir limpio
        return secondHalf;
      }
    }
  }
  return deduped;
}

export function parseIcbcVisaPdfText(text: string): FileImportResult {
  const rawLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const summary: Record<string, unknown> = {
    card_network: 'Visa',
    closing_date: null as string | null,
    due_date: null as string | null,
    last4: null as string | null,
    saldo_actual_ars: null as number | null,
    saldo_actual_usd: null as number | null,
    total_ars: 0,
    total_usd: 0,
    row_count: 0,
  };
  const warnings: string[] = [];

  // Extraer metadatos del encabezado
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    const cardMatch = /\bTARJETA\s+(\d{4})\b/i.exec(line);
    if (cardMatch && !summary.last4) summary.last4 = cardMatch[1]!;

    const saldoMatch = /SALDO ACTUAL\s*\$\s*([\d.,]+-?)\s*U\$[DS]\s*([\d.,]+-?)/i.exec(line);
    if (saldoMatch && summary.saldo_actual_ars === null) {
      summary.saldo_actual_ars = parseArNumber(saldoMatch[1]!);
      summary.saldo_actual_usd = parseArNumber(saldoMatch[2]!);
    }
  }

  // En el encabezado columnar de ICBC Visa, VENCIMIENTO ACTUAL y CIERRE ACTUAL suelen aparecer en la misma posición después de TITULAR
  const dateOnlyLines = rawLines
    .slice(0, 60)
    .filter((l) => /^\d{2}\s+[A-Za-z]{3}\s+\d{2}$/.test(l))
    .map((l) => parseFlexibleDate(l))
    .filter((d): d is string => Boolean(d));
  if (dateOnlyLines.length >= 2) {
    summary.due_date = dateOnlyLines[0]!;
    summary.closing_date = dateOnlyLines[1]!;
    summary.statement_date = dateOnlyLines[1]!;
  }

  const rows: ParsedImportRow[] = [];
  const occSeen = new Map<string, number>();
  let totalArs = 0;
  let totalUsd = 0;

  for (const rawLine of rawLines) {
    const line = normalizeVisaLine(rawLine).replace(/_+/g, ' ').trim();
    if (!/^\d{2}\.\d{2}\.\d{2}\s+/.test(line)) continue;

    // Caso 1: SU PAGO EN PESOS
    const pagoMatch = /^(\d{2}\.\d{2}\.\d{2})\s+(SU PAGO EN PESOS.*?)\s+([\d.,]+-?)(?:\s+([\d.,]+-?))?$/i.exec(line);
    if (pagoMatch) {
      const occurred_at = parseFlexibleDate(pagoMatch[1]!);
      const amount = parseArNumber(pagoMatch[3]!);
      if (occurred_at && amount !== null && amount !== 0) {
        const absAmt = round2(Math.abs(amount));
        const baseRef = makeSourceRef('card_statement', ['icbc-visa', occurred_at, 'SU PAGO EN PESOS', absAmt, 'ARS']);
        const occ = occSeen.get(baseRef) ?? 0;
        occSeen.set(baseRef, occ + 1);
        rows.push({
          occurred_at,
          description: 'SU PAGO EN PESOS',
          merchant: 'ICBC Visa',
          category: 'Tarjetas',
          amount: absAmt,
          currency: 'ARS',
          kind: 'card_payment',
          installment_number: null,
          installment_total: null,
          source_type: 'card_statement',
          source_ref: occ === 0 ? baseRef : `${baseRef}:${occ}`,
        });
      }
      continue;
    }

    // Caso 2: Percepciones e impuestos (IIBB PERCEP-CABA, IVA RG 4240, DB.RG 5617)
    const taxMatch = /^(\d{2}\.\d{2}\.\d{2})\s+((?:IIBB PERCEP|IVA RG|DB\.RG|PERCEP)[\s\S]+?)\s+([\d.,]+-?)(?:\s+([\d.,]+-?))?$/i.exec(line);
    if (taxMatch) {
      const occurred_at = parseFlexibleDate(taxMatch[1]!);
      const desc = taxMatch[2]!.replace(/\s+/g, ' ').trim();
      const arsVal = parseArNumber(taxMatch[3]!);
      if (occurred_at && arsVal !== null && arsVal !== 0) {
        const absAmt = round2(Math.abs(arsVal));
        totalArs += arsVal;
        const baseRef = makeSourceRef('card_statement', ['icbc-visa', occurred_at, desc, absAmt, 'ARS']);
        const occ = occSeen.get(baseRef) ?? 0;
        occSeen.set(baseRef, occ + 1);
        rows.push({
          occurred_at,
          description: desc,
          merchant: desc.slice(0, 80),
          category: 'Impuestos',
          amount: absAmt,
          currency: 'ARS',
          kind: arsVal < 0 ? 'income' : 'expense',
          installment_number: null,
          installment_total: null,
          source_type: 'card_statement',
          source_ref: occ === 0 ? baseRef : `${baseRef}:${occ}`,
        });
      }
      continue;
    }

    // Caso 3: Consumo en USD (trae token USD <usd_orig> <usd_bill>)
    const usdMatch = /^(\d{2}\.\d{2}\.\d{2})\s+(?:\d+\*?\s*)?(.+?)\s*USD\s+([\d.,]+-?)\s+([\d.,]+-?)$/i.exec(line);
    if (usdMatch) {
      const occurred_at = parseFlexibleDate(usdMatch[1]!);
      const desc = usdMatch[2]!.replace(/\s+/g, ' ').trim();
      const usdVal = parseArNumber(usdMatch[4]!);
      if (occurred_at && usdVal !== null && usdVal !== 0) {
        const absAmt = round2(Math.abs(usdVal));
        const isRefund = usdVal < 0;
        totalUsd += usdVal;
        const inst = parseInstallmentTag(desc);
        const baseRef = makeSourceRef('card_statement', ['icbc-visa', occurred_at, desc, absAmt, 'USD']);
        const occ = occSeen.get(baseRef) ?? 0;
        occSeen.set(baseRef, occ + 1);
        rows.push({
          occurred_at,
          description: desc,
          merchant: desc.replace(/\s*\d{1,2}\/\d{1,2}\s*$/, '').trim().slice(0, 80),
          category: isRefund ? 'Reintegro' : guessMerchantCategory(desc),
          amount: absAmt,
          currency: 'USD',
          kind: isRefund ? 'income' : 'expense',
          installment_number: inst?.number ?? null,
          installment_total: inst?.total ?? null,
          source_type: 'card_statement',
          source_ref: occ === 0 ? baseRef : `${baseRef}:${occ}`,
          ...(inst && typeof summary.closing_date === 'string' ? { statement_date: summary.closing_date } : {}),
        });
      }
      continue;
    }

    // Caso 4: Consumo en ARS (puede terminar con '-' si es devolución)
    const arsMatch = /^(\d{2}\.\d{2}\.\d{2})\s+(?:\d+\*?\s*)?(.+?)\s+(\d{1,3}(?:\.\d{3})*,\d{2}-?|\d+,\d{2}-?)$/.exec(line);
    if (arsMatch) {
      const occurred_at = parseFlexibleDate(arsMatch[1]!);
      const desc = arsMatch[2]!.replace(/\s+/g, ' ').trim();
      const arsVal = parseArNumber(arsMatch[3]!);
      if (occurred_at && arsVal !== null && arsVal !== 0) {
        const absAmt = round2(Math.abs(arsVal));
        const isRefund = arsVal < 0;
        totalArs += arsVal;
        const inst = parseInstallmentTag(desc);
        const baseRef = makeSourceRef('card_statement', ['icbc-visa', occurred_at, desc, absAmt, 'ARS', isRefund ? 'refund' : 'exp']);
        const occ = occSeen.get(baseRef) ?? 0;
        occSeen.set(baseRef, occ + 1);
        rows.push({
          occurred_at,
          description: desc,
          merchant: desc.replace(/\s*\d{1,2}\/\d{1,2}\s*$/, '').trim().slice(0, 80),
          category: isRefund ? 'Reintegro' : guessMerchantCategory(desc),
          amount: absAmt,
          currency: 'ARS',
          kind: isRefund ? 'income' : 'expense',
          installment_number: inst?.number ?? null,
          installment_total: inst?.total ?? null,
          source_type: 'card_statement',
          source_ref: occ === 0 ? baseRef : `${baseRef}:${occ}`,
          ...(inst && typeof summary.closing_date === 'string' ? { statement_date: summary.closing_date } : {}),
        });
      }
    }
  }

  summary.total_ars = round2(totalArs);
  summary.total_usd = round2(totalUsd);
  summary.row_count = rows.length;
  if (rows.length === 0) {
    warnings.push('No se detectaron movimientos con formato DD.MM.YY en el PDF de ICBC Visa.');
  }

  return {
    detected_format: 'icbc-visa-pdf',
    kind: 'transactions',
    summary,
    rows,
    positions: [],
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 3. ICBC Mastercard Platinum PDF
// ---------------------------------------------------------------------------

export function parseIcbcMasterPdfText(text: string): FileImportResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const futureInstallments: Array<{ month: string; amount_ars: number }> = [];
  const summary: Record<string, unknown> = {
    card_network: 'Mastercard',
    closing_date: null as string | null,
    due_date: null as string | null,
    saldo_actual_ars: null as number | null,
    saldo_actual_usd: null as number | null,
    future_installments: futureInstallments,
    total_ars: 0,
    total_usd: 0,
    row_count: 0,
  };
  const warnings: string[] = [];

  // Fechas de cierre y vencimiento en cabecera columnar
  const headerDates = lines
    .slice(0, 75)
    .filter((l) => /^\d{2}-[A-Za-z]{3}-\d{2}$/.test(l))
    .map((l) => parseFlexibleDate(l))
    .filter((d): d is string => Boolean(d));
  if (headerDates.length >= 2) {
    summary.closing_date = headerDates[0]!;
    summary.statement_date = headerDates[0]!;
    summary.due_date = headerDates[1]!;
  }

  // Tabla "Cuotas a vencer"
  for (let i = 0; i < lines.length - 1; i++) {
    const m = /^([A-Za-z]+-\d{2})$/.exec(lines[i]!);
    if (m && /^\$\s*[\d.,]+$/.test(lines[i + 1]!)) {
      const val = parseArNumber(lines[i + 1]!);
      if (val !== null) {
        futureInstallments.push({ month: m[1]!, amount_ars: round2(val) });
      }
    }
  }

  const rows: ParsedImportRow[] = [];
  const occSeen = new Map<string, number>();
  let totalArs = 0;
  let totalUsd = 0;
  let inSection: 'none' | 'consolidated' | 'compras' | 'cuotas' = 'none';

  for (const line of lines) {
    if (/RESUMEN CONSOLIDADO/i.test(line)) {
      inSection = 'consolidated';
      continue;
    }
    if (/Compras del Mes/i.test(line)) {
      inSection = 'compras';
      continue;
    }
    if (/Cuotas del Mes/i.test(line)) {
      inSection = 'cuotas';
      continue;
    }
    if (/^TOTAL TITULAR/i.test(line) || /^OPCIONES DE FINANCIACION/i.test(line)) {
      inSection = 'none';
      continue;
    }

    if (inSection === 'consolidated') {
      const saldoMatch = /^SALDO ACTUAL\s+(-?[\d.,]+)(?:\s+(-?[\d.,]+))?$/i.exec(line);
      if (saldoMatch) {
        summary.saldo_actual_ars = parseArNumber(saldoMatch[1]!);
        summary.saldo_actual_usd = saldoMatch[2] ? parseArNumber(saldoMatch[2]) : 0;
        continue;
      }

      const pagoMatch = /^(\d{2}-[A-Za-z]{3}-\d{2})\s+(SU PAGO.*?)\s+(-?[\d.,]+)/i.exec(line);
      if (pagoMatch) {
        const occurred_at = parseFlexibleDate(pagoMatch[1]!);
        const amount = parseArNumber(pagoMatch[3]!);
        if (occurred_at && amount !== null && amount !== 0) {
          const absAmt = round2(Math.abs(amount));
          const baseRef = makeSourceRef('card_statement', ['icbc-master', occurred_at, 'SU PAGO', absAmt, 'ARS']);
          const occ = occSeen.get(baseRef) ?? 0;
          occSeen.set(baseRef, occ + 1);
          rows.push({
            occurred_at,
            description: 'SU PAGO',
            merchant: 'ICBC Mastercard',
            category: 'Tarjetas',
            amount: absAmt,
            currency: 'ARS',
            kind: 'card_payment',
            installment_number: null,
            installment_total: null,
            source_type: 'card_statement',
            source_ref: occ === 0 ? baseRef : `${baseRef}:${occ}`,
          });
        }
        continue;
      }

      const taxMatch = /^((?:PERCEPCION IVA|PERCEP\.?AFIP|PERC IIBB|IIBB|IVA RG)[\s\S]+?)\s+(-?[\d.,]+)$/i.exec(line);
      if (taxMatch) {
        const desc = taxMatch[1]!.replace(/\s+/g, ' ').trim();
        const val = parseArNumber(taxMatch[2]!);
        const taxDate = (summary.closing_date as string | null) ?? new Date().toISOString().slice(0, 10);
        if (val !== null && val !== 0) {
          const absAmt = round2(Math.abs(val));
          totalArs += val;
          const baseRef = makeSourceRef('card_statement', ['icbc-master', taxDate, desc, absAmt, 'ARS']);
          const occ = occSeen.get(baseRef) ?? 0;
          occSeen.set(baseRef, occ + 1);
          rows.push({
            occurred_at: taxDate,
            description: desc,
            merchant: desc.slice(0, 80),
            category: 'Impuestos',
            amount: absAmt,
            currency: 'ARS',
            kind: val < 0 ? 'income' : 'expense',
            installment_number: null,
            installment_total: null,
            source_type: 'card_statement',
            source_ref: occ === 0 ? baseRef : `${baseRef}:${occ}`,
          });
        }
      }
      continue;
    }

    if (inSection === 'compras' || inSection === 'cuotas') {
      const m = /^(\d{2}-[A-Za-z]{3}-\d{2})\s+(.+?)\s+(\d{4,10})\s+(-?[\d.,]+)$/.exec(line);
      if (!m) continue;
      const occurred_at = parseFlexibleDate(m[1]!);
      const rawDesc = m[2]!.replace(/\s+/g, ' ').trim();
      const coupon = m[3]!;
      const val = parseArNumber(m[4]!);
      if (!occurred_at || val === null || val === 0) continue;

      const isUsd = /\bUSD\b|\(USA,USD/i.test(rawDesc);
      const currency = isUsd ? 'USD' : 'ARS';
      if (isUsd) totalUsd += val;
      else totalArs += val;

      const isRefund = val < 0;
      const inst = inSection === 'cuotas' ? parseInstallmentTag(rawDesc) : null;
      const absAmt = round2(Math.abs(val));
      const baseRef = makeSourceRef('card_statement', ['icbc-master', occurred_at, coupon, rawDesc, absAmt, currency]);
      const occ = occSeen.get(baseRef) ?? 0;
      occSeen.set(baseRef, occ + 1);

      rows.push({
        occurred_at,
        description: rawDesc,
        merchant: rawDesc.replace(/\s*\d{1,2}\/\d{1,2}\s*$/, '').replace(/\([^)]*\)/g, '').trim().slice(0, 80),
        category: isRefund ? 'Reintegro' : guessMerchantCategory(rawDesc),
        amount: absAmt,
        currency,
        kind: isRefund ? 'income' : 'expense',
        installment_number: inst?.number ?? null,
        installment_total: inst?.total ?? null,
        source_type: 'card_statement',
        source_ref: occ === 0 ? baseRef : `${baseRef}:${occ}`,
        ...(inst && typeof summary.closing_date === 'string' ? { statement_date: summary.closing_date } : {}),
      });
    }
  }

  summary.total_ars = round2(totalArs);
  summary.total_usd = round2(totalUsd);
  summary.row_count = rows.length;
  if (rows.length === 0) {
    warnings.push('No se detectaron consumos en el PDF de ICBC Mastercard.');
  }

  return {
    detected_format: 'icbc-master-pdf',
    kind: 'transactions',
    summary,
    rows,
    positions: [],
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 4. Balanz Posición Consolidada PDF
// ---------------------------------------------------------------------------

export function parseBalanzPdfText(text: string): FileImportResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const summary: Record<string, unknown> = {
    platform: 'Balanz',
    report_date: null as string | null,
    usd_rate: null as number | null,
    total_reported_ars: null as number | null,
    cash_ars: null as number | null,
    cash_usd: null as number | null,
    cash_cable_usd: null as number | null,
    positions_count: 0,
    total_positions_ars: 0,
  };
  const warnings: string[] = [];
  const positions: CreatePositionInput[] = [];

  for (const line of lines) {
    const dateMatch = /Fecha resumen\s+(\d{2}\/\d{2}\/\d{4})/i.exec(line);
    if (dateMatch && !summary.report_date) summary.report_date = parseFlexibleDate(dateMatch[1]!);

    const mepMatch = /MEP\s*\$\s*([\d.,]+)/i.exec(line);
    if (mepMatch && !summary.usd_rate) summary.usd_rate = parseArNumber(mepMatch[1]!);

    const totalMatch = /^Total\s*\$\s*([\d.,]+)$/i.exec(line);
    if (totalMatch && summary.total_reported_ars === null) {
      summary.total_reported_ars = parseArNumber(totalMatch[1]!);
    }

    const pesosMatch = /^Pesos\s*\$\s*(-?[\d.,]+)$/i.exec(line);
    if (pesosMatch) summary.cash_ars = parseArNumber(pesosMatch[1]!);

    const usdMatch = /^D[oó]lares\s+USD\s+(-?[\d.,]+)$/i.exec(line);
    if (usdMatch) summary.cash_usd = parseArNumber(usdMatch[1]!);

    const cableMatch = /^US Dollar \(Cable\)\s+USD\s+(-?[\d.,]+)$/i.exec(line);
    if (cableMatch) summary.cash_cable_usd = parseArNumber(cableMatch[1]!);
  }

  let currentAssetType: FinanzasAssetType | null = null;
  let totalPosArs = 0;

  for (const line of lines) {
    if (/^Acciones$/i.test(line)) {
      currentAssetType = 'accion';
      continue;
    }
    if (/^Cedears$/i.test(line)) {
      currentAssetType = 'cedear';
      continue;
    }
    if (/^(Bonos|Titulos Publicos|Títulos Públicos|Obligaciones Negociables|Letras)$/i.test(line)) {
      currentAssetType = 'bono';
      continue;
    }
    if (/^(FCI|Fondos Comunes de Inversion|Fondos Comunes de Inversión)$/i.test(line)) {
      currentAssetType = 'fci';
      continue;
    }
    if (/^La información detallada en este resumen/i.test(line) || /^BALANZ CAPITAL/i.test(line)) {
      currentAssetType = null;
      continue;
    }
    if (!currentAssetType || /^Especie\s+Descripci/i.test(line)) continue;

    // Formato: SYMBOL DESCRIPCION CANTIDAD GARANTIA $ PRECIO $ VALOR_ACTUAL
    const m = /^([A-Z0-9._-]{2,15})\s+(.+?)\s+([\d.,]+)\s+([\d.,]+)\s+\$\s*([\d.,]+)\s+\$\s*([\d.,]+)$/i.exec(line);
    if (!m) continue;
    const symbol = m[1]!.toUpperCase();
    const name = m[2]!.replace(/\s+/g, ' ').trim();
    const quantity = parseArNumber(m[3]!);
    const current_price = parseArNumber(m[5]!);
    const marketValue = parseArNumber(m[6]!);
    if (quantity === null || current_price === null || quantity <= 0) continue;

    totalPosArs += marketValue ?? quantity * current_price;
    positions.push({
      platform: 'Balanz',
      symbol,
      name,
      asset_type: currentAssetType,
      quantity,
      avg_cost: current_price,
      current_price,
      currency: 'ARS',
      notes: summary.report_date ? `Importado de Balanz (${summary.report_date})` : 'Importado de Balanz',
    });
  }

  summary.positions_count = positions.length;
  summary.total_positions_ars = round2(totalPosArs);
  if (positions.length === 0) {
    warnings.push('No se detectaron posiciones en el PDF de Balanz.');
  }

  return {
    detected_format: 'balanz-pdf',
    kind: 'positions',
    summary,
    rows: [],
    positions,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 5. Binance Account Statement PDF
// ---------------------------------------------------------------------------

export function parseBinancePdfText(text: string): FileImportResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const summary: Record<string, unknown> = {
    platform: 'Binance',
    report_date: null as string | null,
    total_account_value_usd: null as number | null,
    positions_count: 0,
    total_positions_usd: 0,
    filtered_dust: 0,
  };
  const warnings: string[] = [];
  const positions: CreatePositionInput[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^Report Date:?$/i.test(line) && lines[i + 1]) {
      summary.report_date = parseFlexibleDate(lines[i + 1]!);
    }
    const inlineDate = /^Report Date:\s*(\d{4}\/\d{2}\/\d{2})/i.exec(line);
    if (inlineDate) summary.report_date = parseFlexibleDate(inlineDate[1]!);

    const inlineTotal = /Total Account Value \(Net of Debt\):\s*([\d.,]+)\s*USD/i.exec(line);
    if (inlineTotal && summary.total_account_value_usd === null) {
      summary.total_account_value_usd = parseUsNumber(inlineTotal[1]!);
    }
  }

  // Buscar sección "Asset Allocation" o "Spot Top 10 Holdings"
  let startIdx = lines.findIndex((l) => /Asset Allocation.*Top 10 Assets/i.test(l));
  if (startIdx < 0) startIdx = lines.findIndex((l) => /Spot Top 10 Holdings/i.test(l));

  let totalPosUsd = 0;
  let filteredDust = 0;

  if (startIdx >= 0) {
    for (let i = startIdx + 1; i < lines.length - 1; i++) {
      const line = lines[i]!;
      if (/^Page\s+\d+/i.test(line)) break;
      if (/^Symbol\s+Quantity/i.test(line)) continue;

      // Formato unpdf: línea 1 = SYMBOL, línea 2 = Name QTY BEG_QTY / CHG $PRICE $BEG / $CHG $VALUE $BEG / $CHG
      if (/^[A-Z0-9]{2,12}$/.test(line)) {
        const symbol = line.toUpperCase();
        const detail = lines[i + 1] ?? '';
        const m = /^(.+?)\s+([\d.,]+)\s+[\d.,]+\s*\/\s*-?[\d.,]+\s+\$([\d.,]+)\s+\$[\d.,]+\s*\/\s*\$-?[\d.,]+\s+\$([\d.,]+)/.exec(detail);
        if (!m) continue;
        const name = m[1]!.trim();
        const quantity = parseUsNumber(m[2]!);
        const current_price = parseUsNumber(m[3]!);
        const value_usd = parseUsNumber(m[4]!);
        if (quantity === null || current_price === null || value_usd === null) continue;
        i++;

        if (value_usd < 0.1) {
          filteredDust++;
          continue;
        }
        totalPosUsd += value_usd;
        positions.push({
          platform: 'Binance',
          symbol,
          name,
          asset_type: 'cripto',
          quantity,
          avg_cost: current_price,
          current_price,
          currency: 'USD',
          notes: summary.report_date ? `Importado de Binance (${summary.report_date})` : 'Importado de Binance',
        });
      }
    }
  }

  summary.positions_count = positions.length;
  summary.total_positions_usd = round2(totalPosUsd);
  summary.filtered_dust = filteredDust;
  if (positions.length === 0) {
    warnings.push('No se detectaron tenencias >= USD 0.10 en el PDF de Binance.');
  }

  return {
    detected_format: 'binance-pdf',
    kind: 'positions',
    summary,
    rows: [],
    positions,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Detección automática y dispatcher principal
// ---------------------------------------------------------------------------

export function detectPdfFormat(text: string): DetectedImportFormat {
  if (/BALANZ CAPITAL|Posición consolidada por concertación/i.test(text)) return 'balanz-pdf';
  if (/BINANCE|Proof of Reserves|ACCOUNT STATEMENT[\s\S]{0,600}Total Account Value/i.test(text)) return 'binance-pdf';
  if (
    /Movimientos de cuenta/i.test(text) &&
    /Descripci[oó]n\s+Monto\s+Saldo/i.test(text) &&
    /ACRED SUELDO|DEB PREA DEBIN|TRANSF CTAS VINCULADAS|PAGO TARJETA/i.test(text)
  ) {
    return 'icbc-cuenta-pdf';
  }
  if (/MASTERCARD|Cuotas del Mes|RESUMEN CONSOLIDADO PESOS DOLAR/i.test(text)) return 'icbc-master-pdf';
  if (/VISA PLATINUM|IIBB PERCEP-CABA|DB\.RG 5617/i.test(text)) return 'icbc-visa-pdf';
  throw new Error('No se pudo detectar automáticamente el formato del PDF. Elegí el formato manualmente.');
}

export async function parseFinancialFile(data: Uint8Array | Buffer, options: FileImportOptions): Promise<FileImportResult> {
  const filename = options.filename.toLowerCase();
  const parser = options.parser ?? 'auto';
  const isXlsx = filename.endsWith('.xlsx');
  const isCsv = filename.endsWith('.csv') || filename.endsWith('.txt');
  const isPdf = filename.endsWith('.pdf');

  if (isXlsx || (parser === 'mercado-pago' && !isCsv && !isPdf)) {
    return parseMercadoPagoXlsx(data, options.ownerNameHint);
  }

  if (isCsv) {
    const text = Buffer.from(data).toString('utf8');
    return parseMercadoPagoCsv(text, options.ownerNameHint);
  }

  if (isPdf || parser.endsWith('-pdf')) {
    const text = await extractPdfText(new Uint8Array(data));
    const target: DetectedImportFormat = parser === 'auto' ? detectPdfFormat(text) : parser;
    switch (target) {
      case 'icbc-cuenta-pdf':
        return parseIcbcCuentaPdfText(text);
      case 'icbc-visa-pdf':
        return parseIcbcVisaPdfText(text);
      case 'icbc-master-pdf':
        return parseIcbcMasterPdfText(text);
      case 'balanz-pdf':
        return parseBalanzPdfText(text);
      case 'binance-pdf':
        return parseBinancePdfText(text);
      default:
        throw new Error(`Formato PDF no soportado: ${target}`);
    }
  }

  throw new Error('Formato de archivo no soportado. Subí un .csv, .xlsx o .pdf.');
}
