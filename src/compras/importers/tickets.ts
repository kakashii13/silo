// Importación de tickets: texto del resumen de COTO Digital y CSV de compras (portado de nutrify/src/importers/tickets.js).
import { cents, parseMoney, toIsoDate } from '../lib/text.js';

const TOLERANCE = 0.05;

export interface ParsedTicketLine {
  category?: string | null;
  description: string;
  unit_price: number;
  qty: number;
  amount: number;
}

export interface ParsedTicket {
  store: string;
  date: string | null;
  subtotal: number | null;
  discount: number;
  shipping: number;
  total: number | null;
  lines: ParsedTicketLine[];
}

export interface TicketLineError {
  index: number;
  description: string;
  expected: number;
  amount: number;
}

export interface TicketVerification {
  ok: boolean;
  linesTotal: number;
  diff: number | null;
  totalCheck: number | null;
  lineErrors: TicketLineError[];
  count: number;
}

/** Verifica que cada renglón cuadre (precio × cantidad) y que la suma iguale el subtotal declarado. */
export function verifyTicket(ticket: Pick<ParsedTicket, 'lines' | 'subtotal' | 'discount' | 'shipping' | 'total'>): TicketVerification {
  const lineErrors: TicketLineError[] = [];
  ticket.lines.forEach((l, i) => {
    const expected = cents(l.unit_price * l.qty);
    if (Math.abs(expected - l.amount) > 0.02) {
      lineErrors.push({ index: i, description: l.description, expected, amount: l.amount });
    }
  });
  const linesTotal = cents(ticket.lines.reduce((a, l) => a + l.amount, 0));
  const hasDeclared = ticket.subtotal != null && Number.isFinite(ticket.subtotal);
  const diff = hasDeclared ? cents(linesTotal - ticket.subtotal!) : null;
  const totalCheck =
    ticket.total != null && ticket.subtotal != null
      ? cents(ticket.subtotal - (ticket.discount || 0) + (ticket.shipping || 0) - ticket.total)
      : null;
  const ok =
    ticket.lines.length > 0 &&
    hasDeclared &&
    Math.abs(diff!) <= TOLERANCE &&
    lineErrors.length === 0 &&
    (totalCheck == null || Math.abs(totalCheck) <= TOLERANCE);
  return { ok, linesTotal, diff, totalCheck, lineErrors, count: ticket.lines.length };
}

const ITEM_RE = /^\s*(.+?)\s+\$\s?([\d.,]+)\s+([\d.,]+)\s+\$\s?([\d.,]+)\s*$/;
const NOISE_RE = /^(https?:|descripci|\d{1,2}\/\d{1,2}\/\d{2,4},|subtotal|ahorro|costo|total|las ofertas)/i;

function amountAfter(text: string, label: string): number | null {
  const re = new RegExp(`^\\s*${label}\\s*:?\\s*\\$\\s?([\\d.,]+)\\s*$`, 'im');
  const m = text.match(re);
  return m ? parseMoney(m[1]) : null;
}

/**
 * Lee el texto copiado del mail "Tu resumen de compra" de COTO Digital (o de su PDF).
 * Los nombres que continúan en la línea siguiente se unen al renglón.
 */
export function parseCotoText(text: string | null | undefined): ParsedTicket {
  const src = String(text ?? '').replace(/\r/g, '');
  const lines: ParsedTicketLine[] = [];
  let last: ParsedTicketLine | null = null;
  let inItems = false;
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) {
      last = null;
      continue;
    }
    if (/^descripci/i.test(line)) {
      inItems = true;
      last = null;
      continue;
    }
    if (/^subtotal\b/i.test(line)) {
      inItems = false;
      last = null;
      continue;
    }
    const m = line.match(ITEM_RE);
    if (m && !/^(subtotal|total|ahorro|costo)/i.test(m[1]!)) {
      inItems = true;
      last = {
        description: m[1]!.trim(),
        unit_price: parseMoney(m[2]),
        qty: parseMoney(m[3]),
        amount: parseMoney(m[4]),
      };
      lines.push(last);
      continue;
    }
    if (inItems && last && !NOISE_RE.test(line) && !line.includes('$') && line.length < 60) {
      last.description += ' ' + line;
      last = null;
    }
  }
  const dateMatch = src.match(/Fecha de compra:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);
  return {
    store: 'COTO',
    date: dateMatch ? toIsoDate(dateMatch[1]) : null,
    subtotal: amountAfter(src, 'Subtotal'),
    discount: amountAfter(src, 'Ahorro') ?? 0,
    shipping: amountAfter(src, 'Costo del servicio') ?? 0,
    total: amountAfter(src, 'Total'),
    lines,
  };
}

function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** CSV con columnas Fecha;Rubro;Descripción;Precio unitario;Cantidad;Importe. Agrupa por fecha. */
export function parseComprasCsv(text: string | null | undefined): ParsedTicket[] {
  const rows = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => l.trim());
  if (!rows.length) return [];
  const sep = rows[0]!.includes(';') ? ';' : ',';
  const header = splitCsvLine(rows[0]!, sep).map((h) => h.toLowerCase());
  const hasHeader = (header[0] ?? '').startsWith('fecha');
  const byDate = new Map<string, ParsedTicket>();
  for (const row of hasHeader ? rows.slice(1) : rows) {
    const [fecha, rubro, desc, unit, qty, amount] = splitCsvLine(row, sep);
    const date = toIsoDate(fecha);
    if (!date || !desc) throw new Error(`Fila inválida: ${row}`);
    let ticket = byDate.get(date);
    if (!ticket) {
      ticket = { store: 'COTO', date, subtotal: null, discount: 0, shipping: 0, total: null, lines: [] };
      byDate.set(date, ticket);
    }
    ticket.lines.push({
      category: rubro || null,
      description: desc,
      unit_price: parseMoney(unit),
      qty: parseMoney(qty),
      amount: parseMoney(amount),
    });
  }
  return [...byDate.values()];
}
