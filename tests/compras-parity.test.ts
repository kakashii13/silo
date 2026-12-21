import { describe, expect, it } from 'vitest';
import { parseComprasCsv, parseCotoText, verifyTicket } from '../src/compras/importers/tickets.js';
import { classifyCandidate } from '../src/compras/lib/match.js';
import { detectBrand, detectFamily, detectVariant, FAMILIES } from '../src/compras/lib/taxonomy.js';
import { assertAllowedUrl, SourceError } from '../src/compras/sources/http.js';
import { parseCoto } from '../src/compras/sources/coto.js';
import { parseVtex } from '../src/compras/sources/vtex.js';

describe('Compras · importers/tickets', () => {
  it('parsea resumen de texto de COTO y verifica totales', () => {
    const sample = `
Fecha de compra: 15/12/2026
Descripción Precio Unit. Cant. Importe
AVENA QUAKER $ 2.500,00 2 $ 5.000,00
Tradicional 500g
Subtotal: $ 5.000,00
Ahorro: $ 500,00
Costo del servicio: $ 1.000,00
Total: $ 5.500,00
`;
    const ticket = parseCotoText(sample);
    expect(ticket.date).toBe('2026-12-15');
    expect(ticket.lines).toHaveLength(1);
    expect(ticket.lines[0]?.description).toBe('AVENA QUAKER Tradicional 500g');
    expect(verifyTicket(ticket).ok).toBe(true);
  });

  it('parsea CSV de compras agrupando por fecha', () => {
    const csv = [
      'Fecha;Rubro;Descripción;Precio unitario;Cantidad;Importe',
      '10/12/2026;Almacén;Avena 500g;2500;2;5000',
      '10/12/2026;Lácteos;Leche 1L;1500;1;1500',
    ].join('\n');
    const tickets = parseComprasCsv(csv);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.lines).toHaveLength(2);
    expect(verifyTicket({ ...tickets[0]!, subtotal: 6500 }).ok).toBe(true);
  });
});

describe('Compras · taxonomy & match', () => {
  it('detecta marca, familia y variante', () => {
    expect(FAMILIES.length).toBeGreaterThan(20);
    expect(detectBrand('Fideos Don Vicente Moños 500g')).toBe('don vicente');
    expect(detectFamily('Fideos Don Vicente Moños 500g')).toBe('fideos');
    expect(detectVariant('Fideos Don Vicente Moños 500g', 'fideos')).toEqual(['monos']);
    expect(detectFamily('Galletitas de avena')).toBeNull();
  });

  it('clasifica coincidencias exactas por EAN y alternativas por familia', () => {
    const prod = {
      name: 'Avena Quaker Tradicional 500g',
      brand: 'quaker',
      family: 'avena',
      ean: '7790001000001',
      size_value: 500,
      size_unit: 'g',
    };
    const exact = classifyCandidate(prod, { title: 'Avena Tradicional 500g', brand: 'Quaker', ean: '7790001000001' });
    expect(exact.match).toBe('exact');

    const alt = classifyCandidate(prod, { title: 'Avena Arrollada Morixe 500g', brand: 'Morixe', ean: '7790002000002' });
    expect(alt.match).toBe('alternative');
  });
});

describe('Compras · sources parsers y SSRF guard', () => {
  it('bloquea hosts no permitidos y http plano', () => {
    expect(() => assertAllowedUrl('http://www.carrefour.com.ar/api', ['www.carrefour.com.ar'])).toThrow(SourceError);
    expect(() => assertAllowedUrl('https://evil.example/api', ['www.carrefour.com.ar'])).toThrow(SourceError);
    expect(assertAllowedUrl('https://www.carrefour.com.ar/api', ['www.carrefour.com.ar']).hostname).toBe('www.carrefour.com.ar');
  });

  it('parsea respuestas VTEX y COTO', () => {
    const vtex = parseVtex(
      [
        {
          productId: '123',
          productName: 'Avena Tradicional 500g',
          brand: 'Quaker',
          linkText: 'avena-500g',
          items: [
            {
              itemId: '456',
              ean: '7790001000001',
              measurementUnit: 'un',
              sellers: [{ sellerDefault: true, commertialOffer: { Price: 2400, AvailableQuantity: 5 } }],
            },
          ],
        },
      ],
      'www.carrefour.com.ar',
    );
    expect(vtex).toHaveLength(1);
    expect(vtex[0]).toMatchObject({ external_id: '123', price: 2400, available: true, ean: '7790001000001' });

    const coto = parseCoto({
      records: [
        {
          attributes: {
            'product.displayName': ['Avena 500g'],
            'sku.activePrice': ['2350'],
            'sku.repositoryId': ['sku-9'],
            'product.eanPrincipal': ['7790001000001'],
          },
          detailsAction: { recordState: '/avena-500g/_/A-1?format=json' },
        },
      ],
    });
    expect(coto).toHaveLength(1);
    expect(coto[0]).toMatchObject({ external_id: 'sku-9', price: 2350, available: true });
  });
});
