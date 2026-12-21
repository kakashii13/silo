import { describe, expect, it } from 'vitest';
import { compareScenarios, costFor, monthlyBudget, type CompareItem, type CompareStore } from '../src/compras/lib/compare.js';
import { assertPriceAllowed, defaultRules, RuleError, storeAllowed } from '../src/compras/lib/rules.js';
import { cents, normalize, toCents, toNumericMoney } from '../src/compras/lib/text.js';
import { normalizePrice, offerPackBase, packLabel, parsePack, parseSize, priceForProductUnit } from '../src/compras/lib/units.js';

describe('compras/lib/text', () => {
  it('rechaza fracciones de centavo al importar', () => {
    expect(() => toNumericMoney(10.001)).toThrow(/centavo/);
  });
  it('normaliza texto sin tildes y redondea dinero en centavos exactos', () => {
    expect(normalize('  Café Molido   500g! ')).toBe('cafe molido 500g');
    expect(toCents(1264661.75)).toBe(126466175);
    expect(cents(0.1 + 0.2)).toBe(0.3);
    expect(toNumericMoney(1234.5)).toBe('1234.50');
    expect(toNumericMoney(null)).toBeNull();
  });
});

describe('compras/lib/units', () => {
  it('parsea tamaños y productos por peso', () => {
    expect(parseSize('Nalga Feteada X KG')).toEqual({ sizeValue: 1000, sizeUnit: 'g', weighted: true });
    expect(parseSize('Avena Tradicional 500 g')).toEqual({ sizeValue: 500, sizeUnit: 'g', weighted: false });
    expect(parseSize('Leche Descremada 1,5 l')).toEqual({ sizeValue: 1500, sizeUnit: 'ml', weighted: false });
  });

  it('normaliza precios a unidad base y calcula equivalencia por paquete', () => {
    const n = normalizePrice(2500, 500, 'g');
    expect(n).toEqual({ perBase: 5000, baseUnit: 'kg' });

    const product = { size_value: 400, size_unit: 'g', weighted: false };
    const offer = { price: 2500, pack_value: 500, pack_unit: 'g', pack_count: 1, per_base: 5000, base_unit: 'kg' };
    expect(priceForProductUnit(product, offer)).toBe(2000);
    expect(offerPackBase(product, offer)).toBe(0.5);
  });

  it('detecta multipacks ambiguos y formatea etiquetas', () => {
    const multi = parsePack('Yogur 6 x 190 Gr');
    expect(multi).toMatchObject({ count: 6, unitValue: 190, unit: 'g', total: 1140, ambiguous: true });
    expect(packLabel(multi)).toBe('6 × 190 g');
  });
});

describe('compras/lib/rules', () => {
  it('infiere tienda fija para carne y marca fija para desodorantes', () => {
    expect(defaultRules('Nalga x kg', 'Carnes')).toEqual({ store_lock: 'COTO', brand_lock: false });
    expect(defaultRules('Pechuga de pollo x kg', 'Carnes')).toEqual({ store_lock: null, brand_lock: false });
    expect(defaultRules('Desodorante Aerosol 150ml', 'Limpieza')).toEqual({ store_lock: null, brand_lock: true });
  });

  it('valida restricciones de tienda y marca', () => {
    const carne = { name: 'Bife de chorizo', store_lock: 'COTO', brand_lock: false };
    expect(storeAllowed(carne, 'COTO')).toBe(true);
    expect(storeAllowed(carne, 'DIA')).toBe(false);
    expect(() => assertPriceAllowed(carne, 'DIA', true)).toThrow(RuleError);

    const deo = { name: 'Desodorante Rexona', store_lock: null, brand_lock: true };
    expect(() => assertPriceAllowed(deo, 'ML', false)).toThrow(RuleError);
    expect(() => assertPriceAllowed(deo, 'ML', true)).not.toThrow();
  });
});

describe('compras/lib/compare', () => {
  const stores: CompareStore[] = [
    { code: 'COTO', name: 'COTO', shipping: 4000, min_order: 0, active: true, shipping_known: true },
    { code: 'DIA', name: 'Día', shipping: 0, min_order: 20000, active: true, shipping_known: false },
  ];

  it('calcula paquetes enteros y mantiene visibles avisos de envío desconocido y mínimo', () => {
    const items: CompareItem[] = [
      {
        id: 1,
        product: { store_lock: null, weighted: false },
        qty: 6, // 6 × 400g = 2.4 kg -> en DIA de 500g necesita 5 paquetes (2.5 kg)
        unitPrices: { COTO: 2000, DIA: 1600 },
        offers: {
          COTO: { packPrice: 2000, packBase: 0.4 },
          DIA: { packPrice: 2000, packBase: 0.5 },
        },
        baseQty: 0.4,
      },
    ];

    expect(costFor(items[0]!, 'DIA')).toEqual({
      unitPrice: 1600,
      packs: 5,
      packPrice: 2000,
      amount: 10000,
      covers: 2.5,
    });

    const cmp = compareScenarios(items, stores);
    expect(cmp.best?.key).toBe('DIA');
    expect(cmp.best?.total).toBe(10000);
    expect(cmp.baseline?.total).toBe(16000);
    expect(cmp.savingVsCoto).toBe(6000);
    expect(cmp.best?.warnings).toEqual([
      'Día: no alcanza el mínimo de compra',
      'Día: envío sin cargar (se tomó $0)',
    ]);
  });

  it('calcula presupuesto mensual con frescos y saldo restante', () => {
    const b = monthlyBudget(
      { budget: 500000, weeks_per_month: 4, chicken_week: 20000, chicken_kg_week: 2, veg_week: 15000, eggs_week: 5000, reserve: 10000 },
      120000,
    );
    expect(b.fresh).toBe(160000);
    expect(b.committed).toBe(290000);
    expect(b.remaining).toBe(210000);
    expect(b.chickenPerKg).toBe(10000);
  });
});
