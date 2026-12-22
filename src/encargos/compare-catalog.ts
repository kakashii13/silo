import type { Offer } from './types.js';

const DEMO_HOST = 'tiendas-demo.example';

/** Verifica que una URL pertenezca al dominio ficticio seguro de demostración. */
export function isSafeDemoUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === DEMO_HOST;
  } catch {
    return false;
  }
}

type CatalogTemplate = Omit<Offer, 'observedAt'> & { hoursAgo: number };

const CATALOG_TEMPLATES: readonly CatalogTemplate[] = [
  // MacBook Air M3 · 13" · 16 GB · 512 GB (USD)
  {
    title: 'Apple MacBook Air 13" M3 16GB RAM 512GB SSD',
    store: 'Importadora Sur Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '16 GB', disco: '512 GB', pantalla: '13"' },
    price: 1380,
    currency: 'USD',
    shipping: 45,
    installments: null,
    inStock: true,
    url: `https://${DEMO_HOST}/importadora-sur/macbook-air-m3-13-16-512`,
    hoursAgo: 4,
  },
  {
    title: 'MacBook Air M3 13 pulgadas 16 GB / 512 GB',
    store: 'Apple Reseller Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '16 GB', disco: '512 GB', pantalla: '13"' },
    price: 1399,
    currency: 'USD',
    shipping: 0,
    installments: { count: 6, amount: 233.17 },
    inStock: true,
    url: `https://${DEMO_HOST}/apple-reseller/macbook-air-m3-13-16-512`,
    hoursAgo: 2,
  },
  {
    title: 'MacBook Air 13" Chip M3 16GB 512GB',
    store: 'Tienda Norte Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '16 GB', disco: '512 GB', pantalla: '13"' },
    price: 1340,
    currency: 'USD',
    shipping: null,
    installments: null,
    inStock: null,
    url: `https://${DEMO_HOST}/tienda-norte/macbook-air-m3-13-16-512`,
    hoursAgo: 96,
  },
  {
    title: 'MacBook Air M3 13" 16GB 512GB (Agotada)',
    store: 'Outlet Tech Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '16 GB', disco: '512 GB', pantalla: '13"' },
    price: 1290,
    currency: 'USD',
    shipping: 0,
    installments: null,
    inStock: false,
    url: `https://${DEMO_HOST}/outlet-tech/macbook-air-m3-13-16-512`,
    hoursAgo: 10,
  },

  // MacBook Air M3 · 13" · 16 GB · 512 GB (ARS)
  {
    title: 'MacBook Air 13" M3 16GB RAM 512GB SSD',
    store: 'Mercado Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '16 GB', disco: '512 GB', pantalla: '13"' },
    price: 1890000,
    currency: 'ARS',
    shipping: 0,
    installments: { count: 12, amount: 157500 },
    inStock: true,
    url: `https://${DEMO_HOST}/mercado-demo/macbook-air-m3-13-16-512`,
    hoursAgo: 3,
  },
  {
    title: 'Apple MacBook Air M3 13.6" 16GB 512GB',
    store: 'Tienda Norte Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '16 GB', disco: '512 GB', pantalla: '13"' },
    price: 1845000,
    currency: 'ARS',
    shipping: 25000,
    installments: { count: 6, amount: 307500 },
    inStock: true,
    url: `https://${DEMO_HOST}/tienda-norte/macbook-air-m3-13-16-512-ars`,
    hoursAgo: 8,
  },
  {
    title: 'MacBook Air M3 13" 16GB 512GB',
    store: 'Outlet Tech Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '16 GB', disco: '512 GB', pantalla: '13"' },
    price: 1790000,
    currency: 'ARS',
    shipping: null,
    installments: null,
    inStock: null,
    url: `https://${DEMO_HOST}/outlet-tech/macbook-air-m3-13-16-512-ars`,
    hoursAgo: 120,
  },

  // MacBook Air M3 · 13" · 8 GB · 256 GB (USD & ARS)
  {
    title: 'MacBook Air 13" M3 8GB 256GB',
    store: 'Apple Reseller Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '8 GB', disco: '256 GB', pantalla: '13"' },
    price: 1099,
    currency: 'USD',
    shipping: 0,
    installments: { count: 6, amount: 183.17 },
    inStock: true,
    url: `https://${DEMO_HOST}/apple-reseller/macbook-air-m3-13-8-256`,
    hoursAgo: 6,
  },
  {
    title: 'MacBook Air 13" M3 8GB 256GB',
    store: 'Mercado Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '8 GB', disco: '256 GB', pantalla: '13"' },
    price: 1490000,
    currency: 'ARS',
    shipping: 18000,
    installments: { count: 12, amount: 124166.67 },
    inStock: true,
    url: `https://${DEMO_HOST}/mercado-demo/macbook-air-m3-13-8-256`,
    hoursAgo: 72,
  },

  // MacBook Air M3 · 15" · 24 GB · 512 GB (USD & ARS)
  {
    title: 'MacBook Air 15" M3 24GB RAM 512GB SSD',
    store: 'Apple Reseller Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '24 GB', disco: '512 GB', pantalla: '15"' },
    price: 1699,
    currency: 'USD',
    shipping: 0,
    installments: { count: 6, amount: 283.17 },
    inStock: true,
    url: `https://${DEMO_HOST}/apple-reseller/macbook-air-m3-15-24-512`,
    hoursAgo: 5,
  },
  {
    title: 'Apple MacBook Air 15" M3 24GB 512GB',
    store: 'Importadora Sur Demo',
    specs: { modelo: 'MacBook Air', chip: 'M3', ram: '24 GB', disco: '512 GB', pantalla: '15"' },
    price: 2350000,
    currency: 'ARS',
    shipping: 0,
    installments: { count: 12, amount: 195833.33 },
    inStock: true,
    url: `https://${DEMO_HOST}/importadora-sur/macbook-air-m3-15-24-512-ars`,
    hoursAgo: 12,
  },

  // MacBook Pro 14" · M4 · 16 GB · 512 GB (USD & ARS)
  {
    title: 'MacBook Pro 14" M4 16GB RAM 512GB SSD',
    store: 'Apple Reseller Demo',
    specs: { modelo: 'MacBook Pro', chip: 'M4', ram: '16 GB', disco: '512 GB', pantalla: '14"' },
    price: 1599,
    currency: 'USD',
    shipping: 0,
    installments: { count: 6, amount: 266.5 },
    inStock: true,
    url: `https://${DEMO_HOST}/apple-reseller/macbook-pro-m4-14-16-512`,
    hoursAgo: 1,
  },
  {
    title: 'Apple MacBook Pro 14" M4 16GB 512GB',
    store: 'Tienda Norte Demo',
    specs: { modelo: 'MacBook Pro', chip: 'M4', ram: '16 GB', disco: '512 GB', pantalla: '14"' },
    price: 1560,
    currency: 'USD',
    shipping: 35,
    installments: null,
    inStock: null,
    url: `https://${DEMO_HOST}/tienda-norte/macbook-pro-m4-14-16-512`,
    hoursAgo: 20,
  },
  {
    title: 'MacBook Pro 14" M4 16GB 512GB',
    store: 'Mercado Demo',
    specs: { modelo: 'MacBook Pro', chip: 'M4', ram: '16 GB', disco: '512 GB', pantalla: '14"' },
    price: 2290000,
    currency: 'ARS',
    shipping: 0,
    installments: { count: 12, amount: 190833.33 },
    inStock: true,
    url: `https://${DEMO_HOST}/mercado-demo/macbook-pro-m4-14-16-512-ars`,
    hoursAgo: 7,
  },

  // MacBook Pro 14" · M4 Pro · 24 GB · 1 TB (USD & ARS)
  {
    title: 'MacBook Pro 14" M4 Pro 24GB RAM 1TB SSD',
    store: 'Apple Reseller Demo',
    specs: { modelo: 'MacBook Pro', chip: 'M4 Pro', ram: '24 GB', disco: '1 TB', pantalla: '14"' },
    price: 2199,
    currency: 'USD',
    shipping: 0,
    installments: { count: 6, amount: 366.5 },
    inStock: true,
    url: `https://${DEMO_HOST}/apple-reseller/macbook-pro-m4pro-14-24-1tb`,
    hoursAgo: 9,
  },
  {
    title: 'MacBook Pro 14" M4 Pro 24GB 1TB',
    store: 'Importadora Sur Demo',
    specs: { modelo: 'MacBook Pro', chip: 'M4 Pro', ram: '24 GB', disco: '1 TB', pantalla: '14"' },
    price: 2120,
    currency: 'USD',
    shipping: null,
    installments: null,
    inStock: true,
    url: `https://${DEMO_HOST}/importadora-sur/macbook-pro-m4pro-14-24-1tb`,
    hoursAgo: 60,
  },
  {
    title: 'MacBook Pro 14" M4 Pro 24GB 1TB',
    store: 'Mercado Demo',
    specs: { modelo: 'MacBook Pro', chip: 'M4 Pro', ram: '24 GB', disco: '1 TB', pantalla: '14"' },
    price: 3090000,
    currency: 'ARS',
    shipping: 0,
    installments: { count: 12, amount: 257500 },
    inStock: true,
    url: `https://${DEMO_HOST}/mercado-demo/macbook-pro-m4pro-14-24-1tb-ars`,
    hoursAgo: 14,
  },

  // MacBook Pro 16" · M4 Pro · 48 GB · 1 TB (USD)
  {
    title: 'MacBook Pro 16" M4 Pro 48GB RAM 1TB SSD',
    store: 'Apple Reseller Demo',
    specs: { modelo: 'MacBook Pro', chip: 'M4 Pro', ram: '48 GB', disco: '1 TB', pantalla: '16"' },
    price: 2899,
    currency: 'USD',
    shipping: 0,
    installments: { count: 6, amount: 483.17 },
    inStock: true,
    url: `https://${DEMO_HOST}/apple-reseller/macbook-pro-m4pro-16-48-1tb`,
    hoursAgo: 5,
  },
];

/** Genera ofertas ficticias reproducibles fechadas respecto de `now`. */
export function buildDemoMacbookOffers(now: Date): Offer[] {
  const baseMs = now.getTime();
  return CATALOG_TEMPLATES.map(({ hoursAgo, specs, installments, ...rest }) => ({
    ...rest,
    specs: { ...specs },
    installments: installments ? { ...installments } : null,
    observedAt: new Date(baseMs - hoursAgo * 3_600_000).toISOString(),
  }));
}
