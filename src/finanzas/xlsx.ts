// Lector liviano de archivos .xlsx sin dependencias externas (solo node:zlib).
// Soporta archivos ZIP con data descriptors leyendo el Central Directory (EOCD).
import { inflateRawSync } from 'node:zlib';

const SIG_EOCD = 0x06054b50;
const SIG_CD_FILE = 0x02014b50;
const SIG_LOCAL_FILE = 0x04034b50;

const MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024; // 20 MB guard against zip bombs

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const eocd = findEocdOffset(buf);
  if (eocd < 0) {
    throw new Error('El archivo .xlsx no es un ZIP válido (no se encontró EOCD)');
  }
  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const files = new Map<string, Buffer>();
  let totalOut = 0;

  let p = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CD_FILE) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commLen;

    if (!name.endsWith('.xml')) continue;
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== SIG_LOCAL_FILE) continue;

    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) continue;

    const compressed = buf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = compressed;
    } else if (method === 8) {
      data = inflateRawSync(compressed, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
    } else {
      continue;
    }
    totalOut += data.length;
    if (totalOut > MAX_UNCOMPRESSED_BYTES) {
      throw new Error('El archivo .xlsx descomprimido excede el límite permitido');
    }
    files.set(name, data);
  }
  return files;
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    const inner = m[1]!;
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let tm: RegExpExecArray | null;
    let text = '';
    while ((tm = tRe.exec(inner)) !== null) {
      text += decodeXmlEntities(tm[1]!);
    }
    out.push(text);
  }
  return out;
}

function colRefToIndex(ref: string): number {
  const letters = /^([A-Z]+)/i.exec(ref)?.[1]?.toUpperCase() ?? '';
  if (!letters) return -1;
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseSheetRows(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowXml = rm[1]!;
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rowXml)) !== null) {
      const attrs = cm[1] ?? '';
      const body = cm[2] ?? '';
      const ref = /\br="([^"]+)"/.exec(attrs)?.[1] ?? '';
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? '';
      const colIdx = colRefToIndex(ref);
      const targetIdx = colIdx >= 0 ? colIdx : cells.length;

      let value = '';
      if (type === 'inlineStr') {
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(body)) !== null) {
          value += decodeXmlEntities(tm[1]!);
        }
      } else {
        const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]!) : '';
        if (type === 's') {
          const idx = Number(rawV);
          value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : '';
        } else {
          value = rawV;
        }
      }

      while (cells.length < targetIdx) cells.push('');
      cells[targetIdx] = value.trim();
    }
    if (cells.some((c) => c !== '')) rows.push(cells);
  }
  return rows;
}

/**
 * Extrae las filas de la primera hoja (`xl/worksheets/sheet1.xml`) de un `.xlsx`.
 */
export function readXlsxSheetRows(data: Uint8Array | Buffer): string[][] {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const files = readZipEntries(buf);
  const sheetXml = files.get('xl/worksheets/sheet1.xml')?.toString('utf8');
  if (!sheetXml) {
    throw new Error('No se encontró la hoja xl/worksheets/sheet1.xml en el archivo .xlsx');
  }
  const sharedXml = files.get('xl/sharedStrings.xml')?.toString('utf8');
  const sharedStrings = sharedXml ? parseSharedStrings(sharedXml) : [];
  return parseSheetRows(sheetXml, sharedStrings);
}
