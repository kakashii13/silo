import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  detectPdfFormat,
  parseArNumber,
  parseBalanzPdfText,
  parseBinancePdfText,
  parseIcbcCuentaPdfText,
  parseIcbcMasterPdfText,
  parseIcbcVisaPdfText,
  parseMercadoPagoCsv,
  parseMercadoPagoXlsx,
} from '../src/finanzas/importers.js';
import { readXlsxSheetRows } from '../src/finanzas/xlsx.js';

/** Construye un ZIP mínimo válido (método DEFLATE) en memoria para testear el lector XLSX. */
function buildMiniZip(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const rawBuf = Buffer.from(f.content, 'utf8');
    const compBuf = deflateRawSync(rawBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(local, compBuf);
    cdParts.push(cd);
    offset += local.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe('parseArNumber', () => {
  it('parsea importes argentinos y negativos al final', () => {
    expect(parseArNumber('12.345,67')).toBe(12345.67);
    expect(parseArNumber('-1.250,00')).toBe(-1250);
    expect(parseArNumber('14.996,20-')).toBe(-14996.2);
    expect(parseArNumber('$ 500,50')).toBe(500.5);
  });
});

describe('Mercado Pago CSV / XLSX importer', () => {
  const sampleCsv = [
    'INITIAL_BALANCE;CREDITS;DEBITS;FINAL_BALANCE',
    '10.000,00;25.500,00;-18.200,00;17.300,00',
    '',
    'RELEASE_DATE;TRANSACTION_TYPE;REFERENCE_ID;TRANSACTION_NET_AMOUNT;PARTIAL_BALANCE',
    '01-11-2026;Rendimientos ;100001;500,00;10.500,00',
    '02-11-2026;Dinero reservado Viaje;100002;-5.000,00;5.500,00',
    '03-11-2026;Dinero retirado Viaje;100003;5.000,00;10.500,00',
    '04-11-2026;Ingreso de dinero;100004;20.000,00;30.500,00',
    '05-11-2026;Transferencia enviada Juan Perez;100005;-4.000,00;26.500,00',
    '06-11-2026;Transferencia enviada Ana Gomez;100006;-3.200,00;23.300,00',
    '07-11-2026;Pago con QR Cafe Central;100007;-3.000,00;20.300,00',
    '08-11-2026;Pago de servicio Edesur;100008;-3.000,00;17.300,00',
  ].join('\n');

  it('clasifica correctamente movimientos MP y respeta ownerNameHint', () => {
    const res = parseMercadoPagoCsv(sampleCsv, 'Juan Perez');
    expect(res.detected_format).toBe('mercado-pago');
    expect(res.kind).toBe('transactions');
    expect(res.summary.initial_balance).toBe(10000);
    expect(res.summary.final_balance).toBe(17300);
    expect(res.summary.computed_net).toBe(7300);
    expect(res.rows).toHaveLength(8);

    const byRef = new Map(res.rows.map((r) => [r.source_ref, r]));
    expect(byRef.get('mp:100001')).toMatchObject({ kind: 'income', category: 'Rendimientos', amount: 500 });
    expect(byRef.get('mp:100002')).toMatchObject({ kind: 'transfer', category: 'Reservas MP', amount: 5000 });
    expect(byRef.get('mp:100003')).toMatchObject({ kind: 'transfer', category: 'Reservas MP', amount: 5000 });
    expect(byRef.get('mp:100004')).toMatchObject({ kind: 'transfer', category: 'Fondeo', amount: 20000 });
    expect(byRef.get('mp:100005')).toMatchObject({ kind: 'transfer', category: 'Transferencia propia', amount: 4000 });
    expect(byRef.get('mp:100006')).toMatchObject({ kind: 'expense', category: 'Transferencias', amount: 3200 });
    expect(byRef.get('mp:100007')).toMatchObject({ kind: 'expense', category: 'Salidas', merchant: 'Cafe Central' });
    expect(byRef.get('mp:100008')).toMatchObject({ kind: 'expense', category: 'Servicios', merchant: 'Edesur' });
  });

  it('lee archivos .xlsx sintéticos con inlineStr y sharedStrings', () => {
    const sharedXml =
      '<?xml version="1.0" encoding="UTF-8"?><sst><si><t>RELEASE_DATE</t></si><si><t>TRANSACTION_TYPE</t></si><si><t>REFERENCE_ID</t></si><si><t>TRANSACTION_NET_AMOUNT</t></si><si><t>PARTIAL_BALANCE</t></si></sst>';
    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>
      <row r="1">
        <c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c>
      </row>
      <row r="2">
        <c r="A2" t="inlineStr"><is><t>10-11-2026</t></is></c>
        <c r="B2" t="inlineStr"><is><t>Pago con QR Supermercado Dia</t></is></c>
        <c r="C2" t="inlineStr"><is><t>999001</t></is></c>
        <c r="D2" t="inlineStr"><is><t>-12.500,00</t></is></c>
        <c r="E2" t="inlineStr"><is><t>5.000,00</t></is></c>
      </row>
    </sheetData></worksheet>`;
    const zip = buildMiniZip([
      { name: 'xl/sharedStrings.xml', content: sharedXml },
      { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
    ]);

    expect(readXlsxSheetRows(zip)).toHaveLength(2);
    const parsed = parseMercadoPagoXlsx(zip);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      source_ref: 'mp:999001',
      kind: 'expense',
      category: 'Supermercado',
      amount: 12500,
    });
  });
});

describe('ICBC Cuenta bancaria PDF importer', () => {
  it('detecta, parsea, concilia saldo y clasifica todos los tipos de movimiento', () => {
    const text = [
      'Movimientos de cuenta',
      'Descripción Monto Saldo',
      'TRANSF CTAS VINCULADAS',
      '20-12-2026',
      '$ -500.000,00 $ 10.250,50',
      'DEB PREA DEBIN 30703088534',
      '19-12-2026',
      '$ -100.000,00 $ 510.250,50',
      'PAGO TARJETA VISA',
      '18-12-2026',
      '$ -200.000,00 $ 610.250,50',
      'PAGO TARJETA MASTERCARD',
      '17-12-2026',
      '$ -150.000,00 $ 810.250,50',
      'EXTRACCION TARJETA 00001234',
      '16-12-2026',
      '$ -50.000,00 $ 960.250,50',
      'Descripción Monto Saldo',
      'PAGO SEGURO ATM 14 0 00000001',
      '15-12-2026',
      '$ -10.000,00 $ 1.010.250,50',
      'CPA. SUPERMERCADO EJEMPLO',
      '14-12-2026',
      '$ -25.000,00 $ 1.020.250,50',
      'CPA. TIENDA RANDOM',
      '13-12-2026',
      '$ -5.000,00 $ 1.045.250,50',
      'TRANSF. E/BCOS-ONLINE',
      '12-12-2026',
      '$ 50.000,00 $ 1.050.250,50',
      'TRANSFERENCIA PUSH',
      '11-12-2026',
      '$ 20.000,00 $ 1.000.250,50',
      'TRANSF. A TERC',
      '10-12-2026',
      '$ 30.000,00 $ 980.250,50',
      'TRANS PAG PROV',
      '09-12-2026',
      '$ 40.000,00 $ 950.250,50',
      'LIQUIDACION DE INTERESES',
      '08-12-2026',
      '$ 250,50 $ 910.250,50',
      'ACRED SUELDO SIST ABIERTO',
      '01-12-2026',
      '$ 900.000,00 $ 910.000,00',
    ].join('\n');

    expect(detectPdfFormat(text)).toBe('icbc-cuenta-pdf');
    const res = parseIcbcCuentaPdfText(text);
    expect(res.detected_format).toBe('icbc-cuenta-pdf');
    expect(res.kind).toBe('transactions');
    expect(res.warnings).toEqual([]);
    expect(res.summary.row_count).toBe(14);
    expect(res.summary.initial_balance).toBe(10000);
    expect(res.summary.final_balance).toBe(10250.5);
    expect(res.summary.computed_net).toBe(250.5);
    expect(
      (res.summary.initial_balance as number) + (res.summary.computed_net as number),
    ).toBeCloseTo(res.summary.final_balance as number, 2);

    const byDesc = (sub: string) => res.rows.find((r) => r.description.includes(sub));
    expect(byDesc('TRANSF CTAS VINCULADAS')).toMatchObject({ kind: 'transfer', category: 'Transferencia bancaria', direction: 'out', amount: 500000, source_type: 'csv' });
    expect(byDesc('DEB PREA DEBIN 30703088534')).toMatchObject({ kind: 'transfer', category: 'Transferencia bancaria', merchant: 'Mercado Pago', direction: 'out', amount: 100000 });
    expect(byDesc('PAGO TARJETA VISA')).toMatchObject({ kind: 'card_payment', category: 'Pago tarjeta', direction: 'out', amount: 200000 });
    expect(byDesc('PAGO TARJETA MASTERCARD')).toMatchObject({ kind: 'card_payment', category: 'Pago tarjeta', direction: 'out', amount: 150000 });
    expect(byDesc('EXTRACCION TARJETA')).toMatchObject({ kind: 'expense', category: 'Efectivo', direction: 'out', amount: 50000 });
    expect(byDesc('PAGO SEGURO')).toMatchObject({ kind: 'expense', category: 'Seguros', direction: 'out', amount: 10000 });
    expect(byDesc('SUPERMERCADO EJEMPLO')).toMatchObject({ kind: 'expense', category: 'Supermercado', direction: 'out', amount: 25000 });
    expect(byDesc('TIENDA RANDOM')).toMatchObject({ kind: 'expense', category: 'Otros', direction: 'out', amount: 5000 });
    expect(byDesc('TRANSF. E/BCOS-ONLINE')).toMatchObject({ kind: 'transfer', category: 'Transferencia bancaria', direction: 'in', amount: 50000 });
    expect(byDesc('TRANSFERENCIA PUSH')).toMatchObject({ kind: 'transfer', category: 'Transferencia bancaria', direction: 'in', amount: 20000 });
    expect(byDesc('TRANSF. A TERC')).toMatchObject({ kind: 'transfer', category: 'Transferencia bancaria', direction: 'in', amount: 30000 });
    expect(byDesc('TRANS PAG PROV')).toMatchObject({ kind: 'income', category: 'Ingresos', direction: 'in', amount: 40000 });
    expect(byDesc('LIQUIDACION DE INTERESES')).toMatchObject({ kind: 'income', category: 'Rendimientos', direction: 'in', amount: 250.5 });
    expect(byDesc('ACRED SUELDO')).toMatchObject({ kind: 'income', category: 'Sueldo', direction: 'in', amount: 900000 });

    for (const r of res.rows) {
      expect(r.source_type).toBe('csv');
      expect(r.source_ref).toMatch(/^icbc-acc:[0-9a-f]{64}(:\d+)?$/);
    }
  });

  it('deduplica movimientos idénticos con sufijo :occ', () => {
    const text = [
      'Movimientos de cuenta',
      'Descripción Monto Saldo',
      'DEB PREA DEBIN 30703088534',
      '10-12-2026',
      '$ -10.000,00 $ 50.000,00',
      'DEB PREA DEBIN 30703088534',
      '10-12-2026',
      '$ -10.000,00 $ 50.000,00',
    ].join('\n');

    const res = parseIcbcCuentaPdfText(text);
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0]!.source_ref).not.toBe(res.rows[1]!.source_ref);
    expect(res.rows[1]!.source_ref).toBe(`${res.rows[0]!.source_ref}:1`);
  });
});

describe('ICBC Visa / Master PDF importers', () => {
  it('parsea ICBC Visa con devolución (-), percepciones, USD y línea duplicada', () => {
    const text = [
      'VISA PLATINUM 1 / 3',
      '01 Dic 26',
      '19 Nov 26',
      '26.10.26 SU PAGO EN PESOS 100.000,00 TC1.200,00 100.000,00- 0,00',
      '02.11.26 123456* CABIFY VIAJE 5.400,00',
      '03.11.26 123456* PERSONAL 10.000,0003.11.26 123456* PERSONAL 10.000,00',
      '04.11.26 123456* SUPERMERCADO COTO 2.500,00-',
      '05.11.26 123456 NETFLIX USD 10,00 10,00',
      'TARJETA 4321 Total Consumos de TITULAR 12.900,00 10,00',
      '19.11.26 IIBB PERCEP-CABA 2,00%( 10.000,00) 200,00 0,00',
      'SALDO ACTUAL $ 13.100,00 U$D 10,00',
    ].join('\n');

    expect(detectPdfFormat(text)).toBe('icbc-visa-pdf');
    const res = parseIcbcVisaPdfText(text);
    expect(res.summary.last4).toBe('4321');
    expect(res.summary.due_date).toBe('2026-12-01');
    expect(res.summary.closing_date).toBe('2026-11-19');
    expect(res.summary.statement_date).toBe('2026-11-19');
    expect(res.summary.saldo_actual_ars).toBe(13100);
    expect(res.summary.saldo_actual_usd).toBe(10);
    expect(res.rows).toHaveLength(6);

    expect(res.rows[0]).toMatchObject({ kind: 'card_payment', amount: 100000 });
    expect(res.rows[1]).toMatchObject({ kind: 'expense', category: 'Transporte', amount: 5400 });
    expect(res.rows[2]).toMatchObject({ kind: 'expense', category: 'Servicios', amount: 10000 });
    expect(res.rows[3]).toMatchObject({ kind: 'income', category: 'Reintegro', amount: 2500 });
    expect(res.rows[4]).toMatchObject({ kind: 'expense', currency: 'USD', category: 'Suscripciones', amount: 10 });
    expect(res.rows[5]).toMatchObject({ kind: 'expense', category: 'Impuestos', amount: 200 });
  });

  it('parsea ICBC Mastercard con compras, cuotas, impuestos y cuotas a vencer', () => {
    const text = [
      'MASTERCARD PLATINUM',
      '26-Nov-26',
      '11-Dic-26',
      'Diciembre-26',
      '$ 50.000,00',
      'Enero-27',
      '$ 25.000,00',
      'RESUMEN CONSOLIDADO PESOS DOLAR',
      '12-Nov-26 SU PAGO -80.000,00 -80.000,00 0,00',
      'PERCEP.AFIP RG 4815 30% 1.500,00',
      'SALDO ACTUAL 76.500,00 5,00',
      'FECHA Compras del Mes',
      '01-Nov-26 CLOUD SERVICE (USA,USD, 5,00) 111222 5,00',
      '05-Nov-26 TIENDA EJEMPLO 111333 25.000,00',
      'FECHA Cuotas del Mes',
      '03-Mar-26 TIENDA CUOTAS 04/12 111444 50.000,00',
      'TOTAL TITULAR 75.000,00 5,00',
    ].join('\n');

    expect(detectPdfFormat(text)).toBe('icbc-master-pdf');
    const res = parseIcbcMasterPdfText(text);
    expect(res.summary.closing_date).toBe('2026-11-26');
    expect(res.summary.statement_date).toBe('2026-11-26');
    expect(res.summary.due_date).toBe('2026-12-11');
    expect(res.summary.saldo_actual_ars).toBe(76500);
    expect(res.summary.future_installments).toEqual([
      { month: 'Diciembre-26', amount_ars: 50000 },
      { month: 'Enero-27', amount_ars: 25000 },
    ]);
    expect(res.rows).toHaveLength(5);
    expect(res.rows.find((r) => r.kind === 'card_payment')?.amount).toBe(80000);
    expect(res.rows.find((r) => r.category === 'Impuestos')?.amount).toBe(1500);
    expect(res.rows.find((r) => r.currency === 'USD')?.amount).toBe(5);
    expect(res.rows.find((r) => r.installment_total === 12)).toMatchObject({
      installment_number: 4,
      installment_total: 12,
      amount: 50000,
      statement_date: '2026-11-26',
    });
  });
});

describe('Balanz and Binance PDF importers', () => {
  it('parsea Balanz con fecha, MEP, liquidez y posiciones', () => {
    const text = [
      'Cuenta TITULAR EJEMPLO Fecha resumen 18/12/2026',
      'Total $ 1.500.000',
      'Pesos $ -500,00',
      'Dólares USD 10,50',
      'US Dollar (Cable) USD 1,25',
      'Tipo de cambio para esa fecha: MEP $ 1.450,00 | US Dollar $ 1.430,00',
      'BALANZ CAPITAL',
      'Posición consolidada por concertación',
      'Acciones',
      'Especie Descripción Cantidad Garantía Precio Valor Actual',
      'YPFD YPF S.A. 10,00 0,00 $ 50.000,00 $ 500.000',
      'Cedears',
      'Especie Descripción Cantidad Garantía Precio Valor Actual',
      'AAPL CEDEAR APPLE INC. 50,00 0,00 $ 20.000,00 $ 1.000.000',
      'La información detallada en este resumen',
    ].join('\n');

    expect(detectPdfFormat(text)).toBe('balanz-pdf');
    const res = parseBalanzPdfText(text);
    expect(res.kind).toBe('positions');
    expect(res.summary.report_date).toBe('2026-12-18');
    expect(res.summary.usd_rate).toBe(1450);
    expect(res.summary.cash_ars).toBe(-500);
    expect(res.summary.cash_usd).toBe(10.5);
    expect(res.positions).toHaveLength(2);
    expect(res.positions[0]).toMatchObject({ platform: 'Balanz', symbol: 'YPFD', asset_type: 'accion', quantity: 10, current_price: 50000, currency: 'ARS' });
    expect(res.positions[1]).toMatchObject({ platform: 'Balanz', symbol: 'AAPL', asset_type: 'cedear', quantity: 50, current_price: 20000, currency: 'ARS' });
  });

  it('parsea Binance y filtra polvo < 0.10 USD', () => {
    const text = [
      'ACCOUNT STATEMENT',
      'Report Date',
      '2026/12/20',
      'Total Account Value (Net of Debt): 1,500.05 USD',
      'Proof of Reserves',
      'Asset Allocation Your Consolidated Top 10 Assets',
      'Symbol Quantity (Beginning Value / Change) Price (Beginning Value / Change) Value (Beginning Value / Change) (USD)',
      'BTC',
      'Bitcoin 0.01 0.01 / 0.00 $100,000.00 $90,000.00 / $10,000.00 $1,000.00 $900.00 / $100.00',
      'ETH',
      'Ethereum 0.25 0.20 / 0.05 $2,000.00 $1,800.00 / $200.00 $500.00 $360.00 / $140.00',
      'DUST',
      'Tiny Token 10.00 10.00 / 0.00 $0.005 $0.005 / $0.00 $0.05 $0.05 / $0.00',
      'Page 2 /25',
    ].join('\n');

    expect(detectPdfFormat(text)).toBe('binance-pdf');
    const res = parseBinancePdfText(text);
    expect(res.kind).toBe('positions');
    expect(res.summary.total_account_value_usd).toBe(1500.05);
    expect(res.summary.filtered_dust).toBe(1);
    expect(res.positions).toHaveLength(2);
    expect(res.positions[0]).toMatchObject({ platform: 'Binance', symbol: 'BTC', asset_type: 'cripto', quantity: 0.01, current_price: 100000, currency: 'USD' });
    expect(res.positions[1]).toMatchObject({ platform: 'Binance', symbol: 'ETH', asset_type: 'cripto', quantity: 0.25, current_price: 2000, currency: 'USD' });
  });
});
