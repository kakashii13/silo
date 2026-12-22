import { describe, expect, it } from 'vitest';
import { createCompareExecutor } from '../src/encargos/compare.js';
import { isSafeDemoUrl } from '../src/encargos/compare-catalog.js';
import { verifyCompareResult } from '../src/encargos/compare-ranker.js';
import {
  createArgentinaMacbookSource,
  extractJsonLdBlocks,
  extractMacbookSpecs,
  isSafeRealUrl,
  type FetchFn,
} from '../src/encargos/compare-sources.js';
import type { CompareResult, StepContext } from '../src/encargos/types.js';

const FIXED_NOW = new Date('2026-12-22T00:35:00.000Z');

const MAXIM_COLLECTION_HTML = `
<html><body>
  <a href="/ar/producto/macbook-air-13-m5">MacBook Air 13 M5</a>
  <a href="/ar/producto/funda-speck-smartshell-para-macbook-air-15-m2-m3-clear">Funda</a>
</body></html>
`;

const MAXIM_PRODUCT_HTML = `
<html><head>
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Product",
  "name": "MacBook Air 13\\" M5",
  "url": "https://maximstore.com/ar/producto/macbook-air-13-m5",
  "offers": [
    {
      "@type": "Offer",
      "name": "MacBook Air 13\\" M5 / Azul Cielo - 16GB - 512GB",
      "sku": "601285",
      "url": "https://maximstore.com/ar/producto/macbook-air-13-m5",
      "price": 4100000,
      "priceCurrency": "ARS",
      "availability": "https://schema.org/InStock"
    },
    {
      "@type": "Offer",
      "name": "MacBook Air 13\\" M5 / Gris Espacial - 16GB - 256GB",
      "sku": "601286",
      "url": "https://maximstore.com/ar/producto/macbook-air-13-m5",
      "price": 3500000,
      "priceCurrency": "ARS",
      "availability": "https://schema.org/OutOfStock"
    }
  ]
}
</script>
</head><body></body></html>
`;

const ONECLICK_COLLECTION_HTML = `
<html><head>
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "ItemList",
  "itemListElement": [
    {
      "@type": "ListItem",
      "position": 1,
      "name": "MacBook Pro 14 M5 16GB 512GB - Negro Espacial",
      "url": "https://oneclickstore.com/producto/mbp-14-m5-16-512"
    },
    {
      "@type": "ListItem",
      "position": 2,
      "name": "Funda Tucano MacBook Pro 14",
      "url": "https://oneclickstore.com/producto/funda-tucano-mbp-14"
    }
  ]
}
</script>
</head><body></body></html>
`;

const ONECLICK_PRODUCT_HTML = `
<html><head>
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Product",
  "name": "MacBook Pro 14 M5 16GB 512GB - Negro Espacial",
  "url": "https://oneclickstore.com/producto/mbp-14-m5-16-512",
  "offers": {
    "@type": "Offer",
    "url": "https://oneclickstore.com/producto/mbp-14-m5-16-512",
    "priceCurrency": "ARS",
    "availability": "https://schema.org/InStock",
    "price": 4749999
  }
}
</script>
</head><body></body></html>
`;

const MACSTATION_SITEMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://www.macstation.com.ar/shop/mdhh4le-a-macbook-air-13-m5-10-cpu-8-gpu-16gb-512gb-azul-cielo-101970</loc></url>
  <url><loc>https://www.macstation.com.ar/shop/funda-macbook-air-13-101999</loc></url>
</urlset>
`;

const MACSTATION_PRODUCT_HTML = `
<html><head>
<script type="application/ld+json">
[
  {
    "@context": "https://schema.org",
    "@type": "Product",
    "name": "MacBook Air 13\\" (M5) - 10 CPU, 8 GPU, 16GB, 512GB - Azul cielo",
    "url": "https://www.macstation.com.ar/shop/mdhh4le-a-macbook-air-13-m5-10-cpu-8-gpu-16gb-512gb-azul-cielo-101970",
    "offers": {
      "@type": "Offer",
      "price": 3959990,
      "priceCurrency": "ARS",
      "availability": "https://schema.org/InStock"
    }
  },
  {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": []
  }
]
</script>
</head><body></body></html>
`;

function makeFixtureFetch(overrides: Record<string, { status: number; body: string }> = {}): FetchFn {
  const routes: Record<string, { status: number; body: string }> = {
    'https://maximstore.com/ar/coleccion/macbook-air': { status: 200, body: MAXIM_COLLECTION_HTML },
    'https://maximstore.com/ar/coleccion/macbook-pro': { status: 200, body: '<html></html>' },
    'https://maximstore.com/ar/producto/macbook-air-13-m5': { status: 200, body: MAXIM_PRODUCT_HTML },
    'https://oneclickstore.com/mac/macbook-air': { status: 200, body: '<html></html>' },
    'https://oneclickstore.com/mac/macbook-pro': { status: 200, body: ONECLICK_COLLECTION_HTML },
    'https://oneclickstore.com/producto/mbp-14-m5-16-512': { status: 200, body: ONECLICK_PRODUCT_HTML },
    'https://www.macstation.com.ar/sitemap.xml': { status: 200, body: MACSTATION_SITEMAP_XML },
    'https://www.macstation.com.ar/shop/mdhh4le-a-macbook-air-13-m5-10-cpu-8-gpu-16gb-512gb-azul-cielo-101970': {
      status: 200,
      body: MACSTATION_PRODUCT_HTML,
    },
    ...overrides,
  };

  return async (input, init) => {
    expect(init?.redirect).toBe('error');
    const url = typeof input === 'string' ? input : input.toString();
    const hit = routes[url];
    if (!hit) {
      return new Response('Not found', { status: 404 });
    }
    return new Response(hit.body, { status: hit.status });
  };
}

async function runExecutor(
  executor: ReturnType<typeof createCompareExecutor>,
  overrides: Partial<StepContext> = {},
): Promise<CompareResult> {
  const outputs: Record<string, unknown> = {};
  const baseCtx: StepContext = {
    goal: 'Buscame una MacBook y compará precios en ARS',
    constraints: { currency: 'ARS' },
    answers: [],
    outputs: {},
    now: FIXED_NOW,
    signal: new AbortController().signal,
    ...overrides,
  };

  for (const step of executor.steps) {
    const outcome = await step.run({ ...baseCtx, outputs: { ...outputs } });
    if (outcome.type !== 'ok') {
      throw new Error(`Paso detenido en ${step.key}: ${outcome.type}`);
    }
    outputs[step.key] = outcome.output;
  }

  return executor.finish({ ...baseCtx, outputs: { ...outputs } });
}

describe('encargos/compare-sources (adaptador real Argentina)', () => {
  it('valida URLs reales permitidas y rechaza hosts demo o inseguros', () => {
    expect(isSafeRealUrl('https://maximstore.com/ar/producto/macbook-air-13-m5')).toBe(true);
    expect(isSafeRealUrl('https://oneclickstore.com/producto/mbp-14-m5-16-512')).toBe(true);
    expect(isSafeRealUrl('https://www.macstation.com.ar/shop/test')).toBe(true);

    expect(isSafeRealUrl('http://maximstore.com/ar/producto/macbook-air-13-m5')).toBe(false);
    expect(isSafeRealUrl('https://tiendas-demo.example/foo')).toBe(false);
    expect(isSafeRealUrl('https://user:pass@maximstore.com/ar/producto/macbook-air-13-m5')).toBe(false);
    expect(isSafeRealUrl('https://maximstore.com:8443/macbook')).toBe(false);
    expect(isSafeRealUrl('https://evil.example/macbook')).toBe(false);
  });

  it('extrae specs de MacBook y descarta accesorios', () => {
    expect(extractMacbookSpecs('MacBook Air 13" M5 / Azul Cielo - 16GB - 512GB')).toEqual({
      modelo: 'MacBook Air',
      chip: 'M5',
      pantalla: '13"',
      ram: '16 GB',
      disco: '512 GB',
    });
    expect(extractMacbookSpecs('MacBook Pro 16 M5 Pro 18CPU 20GPU 24GB 1TB - Negro Espacial')).toEqual({
      modelo: 'MacBook Pro',
      chip: 'M5 Pro',
      pantalla: '16"',
      ram: '24 GB',
      disco: '1 TB',
    });
    expect(extractMacbookSpecs('Funda Speck SmartShell para MacBook Air 15')).toBeNull();
    expect(extractMacbookSpecs('iPad Pro M4 13"')).toBeNull();
  });

  it('extrae bloques JSON-LD ignorando scripts malformados', () => {
    const blocks = extractJsonLdBlocks(`
      <script type="application/ld+json">{ invalid json </script>
      <script type="application/ld+json">{"@type":"Product","name":"Ok"}</script>
    `);
    expect(blocks).toEqual([{ '@type': 'Product', name: 'Ok' }]);
  });

  it('recolecta, agrupa variantes equivalentes entre tiendas y marca demo: false', async () => {
    const source = createArgentinaMacbookSource({ fetch: makeFixtureFetch() });
    const executor = createCompareExecutor({ source });
    const result = await runExecutor(executor);

    expect(result.demo).toBe(false);
    expect(result.summary).toMatch(/^Real:/);
    expect(result.warnings.some((w) => w.includes('Modo demo'))).toBe(false);

    // MacBook Air 13" M5 16GB 512GB aparece en MacStation (3.959.990) y Maxim Store (4.100.000)
    const airGroup = result.groups.find((g) => g.label.includes('MacBook Air') && g.label.includes('M5'));
    expect(airGroup).toBeDefined();
    expect(airGroup?.currency).toBe('ARS');
    expect(airGroup?.offers.map((o) => o.store)).toEqual(['MacStation', 'Maxim Store']);
    expect(airGroup?.offers.map((o) => o.price)).toEqual([3_959_990, 4_100_000]);

    for (const group of result.groups) {
      for (const offer of group.offers) {
        expect(offer.currency).toBe('ARS');
        expect(offer.shipping).toBeNull();
        expect(offer.total).toBeNull();
        expect(offer.observedAt).toBe(FIXED_NOW.toISOString());
        expect(isSafeRealUrl(offer.url)).toBe(true);
        expect(isSafeDemoUrl(offer.url)).toBe(false);
      }
    }

    // La variante OutOfStock de Maxim Store debe quedar excluida
    expect(result.excluded).toEqual(
      expect.arrayContaining([expect.objectContaining({ store: 'Maxim Store', reason: 'Sin stock' })]),
    );
  });

  it('tolera fallo parcial de una tienda sin caer en datos demo', async () => {
    const source = createArgentinaMacbookSource({
      fetch: makeFixtureFetch({
        'https://www.macstation.com.ar/sitemap.xml': { status: 503, body: 'Service Unavailable' },
      }),
    });
    const executor = createCompareExecutor({ source });
    const result = await runExecutor(executor);

    expect(result.demo).toBe(false);
    expect(result.groups.length).toBeGreaterThan(0);
    expect(result.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining('No se pudo consultar MacStation (HTTP 503)')]),
    );
  });

  it('falla si todas las tiendas fallan en lugar de devolver ofertas demo', async () => {
    const failingFetch: FetchFn = async () => new Response('down', { status: 503 });
    const source = createArgentinaMacbookSource({ fetch: failingFetch });
    const executor = createCompareExecutor({ source });

    await expect(runExecutor(executor)).rejects.toThrow(/No se pudo obtener ninguna oferta real/);
  });

  it('verifyCompareResult rechaza mezcla entre demo y real o fechas inválidas', async () => {
    const source = createArgentinaMacbookSource({ fetch: makeFixtureFetch() });
    const executor = createCompareExecutor({ source });
    const realResult = await runExecutor(executor);

    expect(() => verifyCompareResult(realResult)).not.toThrow();

    // Real result con URL demo debe fallar
    const taintedUrl: CompareResult = {
      ...realResult,
      groups: realResult.groups.map((g, gi) =>
        gi === 0
          ? {
              ...g,
              offers: g.offers.map((o, oi) => (oi === 0 ? { ...o, url: 'https://tiendas-demo.example/fake' } : o)),
            }
          : g,
      ),
    };
    expect(() => verifyCompareResult(taintedUrl)).toThrow(/URL fuera de fuentes reales permitidas/);

    // Real result marcado como demo: true debe fallar por tener URLs reales
    expect(() => verifyCompareResult({ ...realResult, demo: true })).toThrow(/URL fuera del dominio demo seguro/);

    // Fecha inválida debe fallar
    const badDate: CompareResult = {
      ...realResult,
      groups: realResult.groups.map((g, gi) =>
        gi === 0
          ? {
              ...g,
              offers: g.offers.map((o, oi) => (oi === 0 ? { ...o, observedAt: 'not-a-date' } : o)),
            }
          : g,
      ),
    };
    expect(() => verifyCompareResult(badDate)).toThrow(/Fecha de observación inválida/);
  });
});
