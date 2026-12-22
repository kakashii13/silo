import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EncargoResult } from '../src/components/EncargoResult';
import type { CompareResult, RankedOffer } from '../src/lib/encargos.js';

const offer: RankedOffer = {
  title: 'MacBook Air', store: 'Tienda Uno', specs: { ram: '24 GB' }, price: 1500, currency: 'USD', shipping: null, installments: null,
  inStock: null, url: 'https://example.com/a', observedAt: '2026-12-20T12:00:00Z', total: null, warnings: ['Precio viejo'],
};
const result = (patch: Partial<CompareResult> = {}, o: Partial<RankedOffer> = {}): CompareResult => ({
  kind: 'compare_prices', demo: false, summary: 'Resumen', groups: [{ label: 'Air 24 GB', currency: 'USD', offers: [{ ...offer, ...o }] }],
  excluded: [{ title: 'Otra', store: 'Tienda Dos', reason: 'Sin stock' }], warnings: ['Faltan tiendas'], ...patch,
});
const html = (r: CompareResult) => renderToStaticMarkup(<EncargoResult result={r} />);

describe('resultado', () => {
  it('marca la demo en el aviso y en cada oferta, también si falta el dato', () => {
    for (const r of [result({ demo: true }), result({ demo: undefined as unknown as boolean }), result({ demo: true, groups: [] })]) expect(html(r)).toContain('son ficticios');
    expect(html(result({ demo: true }))).toContain('Oferta ficticia');
    expect(html(result())).not.toMatch(/fictici|demostración/i);
  });

  it('muestra lo desconocido como desconocido y todas las advertencias', () => {
    const out = html(result());
    for (const t of ['Total sin confirmar', 'Envío sin informar', 'Stock sin confirmar', 'Cuotas sin informar', 'Precio viejo', 'Faltan tiendas', 'Sin stock']) expect(out).toContain(t);
    expect(html(result({}, { shipping: 0, total: 1500 }))).toContain('Envío gratis');
  });

  it('no enlaza direcciones inseguras ni interpreta HTML ajeno', () => {
    const out = html(result({}, { url: 'javascript:alert(1)', title: '<img src=x>' }));
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('<img');
    expect(out).toContain('Sin enlace válido');
  });
});
