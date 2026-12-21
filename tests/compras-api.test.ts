import { describe, expect, it, vi } from 'vitest';
import {
  authorizeComprasIdentity,
  comprasOwnerKey,
  isValidComprasOwnerKey,
  type ComprasAccessConfig,
} from '../src/compras/auth.js';
import { ComprasError } from '../src/compras/errors.js';
import { loadConfig } from '../src/config.js';
import { buildComprasOverview, type ComprasDataset } from '../src/compras/store.js';
import { classifyCandidate } from '../src/compras/lib/match.js';
import { detectFamily, familyLabel } from '../src/compras/lib/taxonomy.js';
import { verifyTicket } from '../src/compras/importers/tickets.js';
import type { Fetcher, PriceSource } from '../src/compras/sources/index.js';
import type {
  ComprasAddPriceInput,
  ComprasAlternativesResponse,
  ComprasCreateProductInput,
  ComprasPriceRow,
  ComprasProductDetail,
  ComprasQuoteCandidate,
  ComprasQuotesResponse,
  ComprasStore,
  ComprasTicketDetail,
  ComprasUpdateProductInput,
} from '../src/compras/types.js';
import type { WebServices } from '../src/http/api.js';
import { createWebAuthenticator, deriveSessionToken, type WebAuthConfig } from '../src/http/auth.js';
import { buildApp } from '../src/http/server.js';
import { silentLogger } from '../src/logger.js';
import { parseHash } from '../web/src/lib/parseHash.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';
import { makeKeyPair, signJwt } from './helpers/jwt.js';

const NOW = new Date('2026-12-15T13:00:00Z');
const TOKEN = 'token-ficticio-para-pruebas-compras-123';
const COOKIE = `silo_session=${deriveSessionToken(TOKEN)}`;
const CSRF = { 'X-Requested-With': 'fetch' };
const TEAM = 'silo-team.cloudflareaccess.com';
const AUD = 'aud-compras-test-12345';
const OWNER_EMAIL = 'propietario@ejemplo.test';
const OTHER_EMAIL = 'otra.persona@ejemplo.test';
const OWNER_KEY = comprasOwnerKey(OWNER_EMAIL);

function makeFictionalDataset(): { dataset: ComprasDataset; ticketsById: Map<number, ComprasTicketDetail> } {
  const dataset: ComprasDataset = {
    settings: { budget: 400000, weeks_per_month: 4, chicken_week: 20000, chicken_kg_week: 2, veg_week: 10000, eggs_week: 5000, reserve: 0 },
    stores: [
      { code: 'COTO', name: 'COTO', shipping: 3500, min_order: 0, active: true, position: 0, kind: 'online', shipping_known: true },
      { code: 'DIA', name: 'Día', shipping: 0, min_order: 0, active: true, position: 1, kind: 'online', shipping_known: false },
    ],
    products: [
      {
        id: 1,
        name: 'Avena Ficticia 500g',
        category: 'Almacén',
        size_value: 500,
        size_unit: 'g',
        weighted: false,
        store_lock: null,
        brand_lock: false,
        frequency: 4,
        last_seen: '2026-12-10',
        notes: null,
        brand: 'marca-demo',
        family: 'avena',
        ean: '0779000000001',
        stock_qty: 1,
        stock_target: 2,
        list_qty: 2,
      },
      {
        id: 2,
        name: 'Nalga Ficticia X KG',
        category: 'Carnes',
        size_value: 1000,
        size_unit: 'g',
        weighted: true,
        store_lock: 'COTO',
        brand_lock: false,
        frequency: 3,
        last_seen: '2026-12-10',
        notes: null,
        brand: null,
        family: 'carne',
        ean: null,
        stock_qty: null,
        stock_target: null,
        list_qty: 1.25,
      },
    ],
    latestPrices: [
      {
        id: 10,
        product_id: 1,
        store_code: 'COTO',
        price: 2500,
        pack_value: 500,
        pack_unit: 'g',
        pack_count: 1,
        per_base: 5000,
        base_unit: 'kg',
        source: 'ticket',
        same_brand: true,
        ticket_id: 100,
        observed_at: '2026-12-10',
        note: null,
        url: null,
        title: null,
        external_id: null,
        ean: '0779000000001',
        promo_text: null,
        fetched_at: null,
      },
      {
        id: 11,
        product_id: 1,
        store_code: 'DIA',
        price: 2100,
        pack_value: 500,
        pack_unit: 'g',
        pack_count: 1,
        per_base: 4200,
        base_unit: 'kg',
        source: 'online',
        same_brand: true,
        ticket_id: null,
        observed_at: '2026-12-12',
        note: null,
        url: 'https://ejemplo.test/avena',
        title: 'Avena 500g',
        external_id: 'sku-1',
        ean: '0779000000001',
        promo_text: null,
        fetched_at: '2026-12-12T10:00:00Z',
      },
      {
        id: 12,
        product_id: 2,
        store_code: 'COTO',
        price: 12000,
        pack_value: 1,
        pack_unit: 'kg',
        pack_count: 1,
        per_base: 12000,
        base_unit: 'kg',
        source: 'ticket',
        same_brand: true,
        ticket_id: 100,
        observed_at: '2026-12-10',
        note: null,
        url: null,
        title: null,
        external_id: null,
        ean: null,
        promo_text: null,
        fetched_at: null,
      },
    ],
    latestTicketPrices: [],
    listRows: [
      { id: 1, product_id: 1, qty: 2, store_override: null, checked: false, note: null, replaces_product_id: null, replaces_qty: null, replaces_name: null },
      { id: 2, product_id: 2, qty: 1.25, store_override: null, checked: false, note: null, replaces_product_id: null, replaces_qty: null, replaces_name: null },
    ],
    tickets: [
      {
        id: 100,
        store_code: 'COTO',
        date: '2026-12-10',
        subtotal: 20000,
        discount: 0,
        shipping: 3500,
        total: 23500,
        lines_total: 20000,
        verified: true,
        source: 'sqlite-test',
        imported_at: '2026-12-10T18:00:00Z',
        lines_count: 2,
        diff: 0,
      },
    ],
  };

  const ticketsById = new Map<number, ComprasTicketDetail>([
    [
      100,
      {
        ...dataset.tickets[0]!,
        lines: [
          { id: 1, ticket_id: 100, product_id: 1, product_name: 'Avena Ficticia 500g', category: 'Almacén', description: 'AVENA FICTICIA 500G', unit_price: 2500, qty: 2, amount: 5000 },
          { id: 2, ticket_id: 100, product_id: 2, product_name: 'Nalga Ficticia X KG', category: 'Carnes', description: 'NALGA FICTICIA X KG', unit_price: 12000, qty: 1.25, amount: 15000 },
        ],
      },
    ],
  ]);

  return { dataset, ticketsById };
}

function makeFakeComprasStore(expectedOwner: string): ComprasStore {
  const { dataset, ticketsById } = makeFictionalDataset();
  let nextProdId = 3;
  let nextPriceId = 20;
  let nextListId = 3;
  let nextTicketId = 101;
  let nextCandId = 500;
  const candidates = new Map<number, ComprasQuoteCandidate>();

  const assertOwner = (owner: string) => {
    if (owner !== expectedOwner) throw new ComprasError(404, 'No encontrado');
  };

  const productDetail = (id: number): ComprasProductDetail => {
    const p = dataset.products.find((x) => x.id === id);
    if (!p) throw new ComprasError(404, 'Producto inexistente');
    const prices: Record<string, ComprasPriceRow> = {};
    const unitPrices: Record<string, number | null> = {};
    for (const pr of dataset.latestPrices.filter((x) => x.product_id === id)) {
      prices[pr.store_code] = pr;
      unitPrices[pr.store_code] = pr.price;
    }
    return {
      ...p,
      unit_label: p.weighted ? 'kg' : 'u',
      prices,
      unitPrices,
      ticket: null,
      baseQty: p.weighted ? 1 : p.size_value ? p.size_value / 1000 : null,
      baseUnit: p.weighted || p.size_unit === 'g' ? 'kg' : p.size_unit === 'ml' ? 'l' : p.size_unit === 'u' ? 'u' : null,
      family_label: familyLabel(p.family),
      variant: [],
      history: dataset.latestPrices.filter((x) => x.product_id === id),
      quoteStatus: {},
    };
  };

  const buildQuotes = (productId: number): ComprasQuotesResponse => ({
    product: productDetail(productId),
    stores: dataset.stores.map((s) => ({
      code: s.code,
      name: s.name,
      kind: s.kind,
      active: s.active,
      status: 'ok',
      status_label: 'Precio actual',
      detail: null,
      checked_at: NOW.toISOString(),
      current: dataset.latestPrices.find((p) => p.product_id === productId && p.store_code === s.code) ?? null,
      candidates: [...candidates.values()].filter((c) => c.product_id === productId && c.store_code === s.code && c.match !== 'exact'),
      exact: [...candidates.values()].filter((c) => c.product_id === productId && c.store_code === s.code && c.match === 'exact'),
    })),
  });

  const buildAlternatives = (productId: number, qty = 1): ComprasAlternativesResponse => ({
    product: {
      id: productId,
      name: dataset.products.find((p) => p.id === productId)?.name ?? '',
      brand: null,
      family: 'avena',
      family_label: 'Avena',
      variant: [],
      brand_lock: false,
      store_lock: null,
      weighted: false,
    },
    qty,
    need: qty * 0.5,
    base_unit: 'kg',
    in_list: null,
    reference: null,
    items: [...candidates.values()]
      .filter((c) => c.product_id === productId && c.kind === 'alternative')
      .map((c) => ({
        kind: 'online' as const,
        candidate_id: c.id,
        title: c.title,
        brand: c.brand,
        store: c.store_code,
        price: c.price,
        per_base: c.per_base,
        base_unit: c.base_unit,
        source: 'online',
        observed_at: c.fetched_at.slice(0, 10),
        url: c.url,
        pack_label: c.pack_label,
        same_brand: c.same_brand,
        same_variant: c.same_variant,
        available: c.available,
        blocked: null,
        packs: 1,
        cost: c.price,
        covers: 0.5,
      })),
    note: 'nota',
  });

  return {
    async getOverview(owner, filter, now) {
      if (owner !== expectedOwner) {
        return buildComprasOverview(
          { settings: {}, stores: [], products: [], latestPrices: [], latestTicketPrices: [], listRows: [], tickets: [] },
          filter,
          now,
        );
      }
      return buildComprasOverview(dataset, filter, now);
    },
    async getSettings(owner) {
      assertOwner(owner);
      return { settings: dataset.settings, stores: dataset.stores };
    },
    async putSettings(owner, patch) {
      assertOwner(owner);
      dataset.settings = { ...dataset.settings, ...patch };
      return { settings: dataset.settings, stores: dataset.stores };
    },
    async updateStore(owner, code, patch) {
      assertOwner(owner);
      const st = dataset.stores.find((s) => s.code === code);
      if (!st) throw new ComprasError(404, 'Comercio inexistente');
      Object.assign(st, patch);
      return st;
    },
    async getProduct(owner, id) {
      if (owner !== expectedOwner) return null;
      const p = dataset.products.find((x) => x.id === id);
      return p ? productDetail(id) : null;
    },
    async createProduct(owner, input: ComprasCreateProductInput) {
      assertOwner(owner);
      const id = nextProdId++;
      dataset.products.push({
        id,
        name: input.name,
        category: input.category ?? 'Otros',
        size_value: input.size_value ?? null,
        size_unit: input.size_unit ?? null,
        weighted: Boolean(input.weighted),
        store_lock: input.store_lock ?? null,
        brand_lock: Boolean(input.brand_lock),
        frequency: 0,
        last_seen: null,
        notes: input.notes ?? null,
        brand: input.brand ?? null,
        family: input.family ?? detectFamily(input.name),
        ean: input.ean ?? null,
        stock_qty: 0,
        stock_target: 0,
        list_qty: null,
      });
      return productDetail(id);
    },
    async updateProduct(owner, id, input: ComprasUpdateProductInput) {
      assertOwner(owner);
      const p = dataset.products.find((x) => x.id === id);
      if (!p) throw new ComprasError(404, 'Producto inexistente');
      Object.assign(p, input);
      return productDetail(id);
    },
    async setStock(owner, id, input) {
      assertOwner(owner);
      const p = dataset.products.find((x) => x.id === id);
      if (!p) throw new ComprasError(404, 'Producto inexistente');
      if (input.qty !== undefined) p.stock_qty = input.qty;
      if (input.target !== undefined) p.stock_target = input.target;
      return { product_id: id, qty: p.stock_qty ?? 0, target: p.stock_target ?? 0 };
    },
    async getStockView(owner) {
      assertOwner(owner);
      return dataset.products.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        weighted: p.weighted,
        unit_label: p.weighted ? 'kg' : 'u',
        size_value: p.size_value,
        size_unit: p.size_unit,
        store_lock: p.store_lock,
        qty: p.stock_qty ?? 0,
        target: p.stock_target ?? 0,
        missing: Math.max(0, (p.stock_target ?? 0) - (p.stock_qty ?? 0)),
        list_qty: p.list_qty,
        updated_at: null,
      }));
    },
    async addPrice(owner, input: ComprasAddPriceInput) {
      assertOwner(owner);
      const row: ComprasPriceRow = {
        id: nextPriceId++,
        product_id: input.product_id,
        store_code: input.store_code,
        price: input.price,
        pack_value: input.pack_value ?? 500,
        pack_unit: input.pack_unit ?? 'g',
        pack_count: input.pack_count ?? 1,
        per_base: input.price * 2,
        base_unit: 'kg',
        source: 'manual',
        same_brand: input.same_brand ?? true,
        ticket_id: null,
        observed_at: input.observed_at ?? NOW.toISOString().slice(0, 10),
        note: input.note ?? null,
        url: input.url ?? null,
        title: input.title ?? null,
        external_id: null,
        ean: null,
        promo_text: null,
        fetched_at: null,
      };
      dataset.latestPrices.push(row);
      return row;
    },
    async deletePrice(owner, priceId) {
      assertOwner(owner);
      const idx = dataset.latestPrices.findIndex((p) => p.id === priceId);
      if (idx < 0) throw new ComprasError(404, 'Precio inexistente');
      dataset.latestPrices.splice(idx, 1);
      return { deleted: true };
    },
    async addToList(owner, input) {
      assertOwner(owner);
      const id = nextListId++;
      const row = {
        id,
        product_id: input.product_id,
        qty: input.qty ?? 1,
        store_override: input.store_override ?? null,
        checked: false,
        note: input.note ?? null,
        replaces_product_id: null,
        replaces_qty: null,
        replaces_name: null,
      };
      dataset.listRows.push(row);
      return { id, product_id: row.product_id, qty: row.qty };
    },
    async updateListItem(owner, itemId, input) {
      assertOwner(owner);
      const row = dataset.listRows.find((r) => r.id === itemId);
      if (!row) throw new ComprasError(404, 'Ítem inexistente');
      Object.assign(row, input);
      return { id: row.id, product_id: row.product_id, qty: row.qty, checked: row.checked, store_override: row.store_override, note: row.note };
    },
    async removeListItem(owner, itemId) {
      assertOwner(owner);
      const idx = dataset.listRows.findIndex((r) => r.id === itemId);
      if (idx < 0) throw new ComprasError(404, 'Ítem inexistente');
      dataset.listRows.splice(idx, 1);
      return { deleted: true };
    },
    async fillFromStock(owner) {
      assertOwner(owner);
      return { added: 1 };
    },
    async clearList(owner, opts) {
      assertOwner(owner);
      const before = dataset.listRows.length;
      if (opts?.onlyChecked) dataset.listRows = dataset.listRows.filter((r) => !r.checked);
      else dataset.listRows = [];
      return { removed: before - dataset.listRows.length };
    },
    async substituteListItem(owner, itemId, productId) {
      assertOwner(owner);
      const row = dataset.listRows.find((r) => r.id === itemId);
      if (!row) throw new ComprasError(404, 'Ítem inexistente');
      row.replaces_product_id = row.product_id;
      row.replaces_qty = row.qty;
      row.product_id = productId;
      return { id: row.id, product_id: productId, qty: row.qty };
    },
    async revertSubstitution(owner, itemId) {
      assertOwner(owner);
      const row = dataset.listRows.find((r) => r.id === itemId);
      if (!row || !row.replaces_product_id) throw new ComprasError(422, 'No es sustitución');
      row.product_id = row.replaces_product_id;
      row.replaces_product_id = null;
      row.replaces_qty = null;
      return { id: row.id, product_id: row.product_id, qty: row.qty };
    },
    async getTicket(owner, ticketId) {
      if (owner !== expectedOwner) return null;
      return ticketsById.get(ticketId) ?? null;
    },
    async importTicket(owner, parsed, opts) {
      assertOwner(owner);
      const verification = verifyTicket(parsed);
      if (!verification.ok && !opts?.force) throw new ComprasError(422, 'Ticket no cuadra', { verification });
      const id = nextTicketId++;
      const summary = {
        id,
        store_code: parsed.store,
        date: parsed.date ?? '2026-12-15',
        subtotal: parsed.subtotal,
        discount: parsed.discount,
        shipping: parsed.shipping,
        total: parsed.total,
        lines_total: verification.linesTotal,
        verified: verification.ok,
        source: opts?.source ?? 'coto-text',
        imported_at: NOW.toISOString(),
        lines_count: parsed.lines.length,
        diff: verification.diff,
      };
      const detail: ComprasTicketDetail = {
        ...summary,
        lines: parsed.lines.map((l, i) => ({
          id: i + 1,
          ticket_id: id,
          product_id: null,
          product_name: null,
          category: l.category ?? null,
          description: l.description,
          unit_price: l.unit_price,
          qty: l.qty,
          amount: l.amount,
        })),
      };
      dataset.tickets.unshift(summary);
      ticketsById.set(id, detail);
      return { ticket: detail, verification };
    },
    async deleteTicket(owner, ticketId) {
      assertOwner(owner);
      if (!ticketsById.has(ticketId)) throw new ComprasError(404, 'Ticket inexistente');
      ticketsById.delete(ticketId);
      dataset.tickets = dataset.tickets.filter((t) => t.id !== ticketId);
      return { deleted: true };
    },
    async getQuotes(owner, productId) {
      assertOwner(owner);
      return buildQuotes(productId);
    },
    async refreshQuotes(owner, productId, ctx) {
      assertOwner(owner);
      const p = dataset.products.find((x) => x.id === productId);
      if (!p) throw new ComprasError(404, 'Producto inexistente');
      for (const s of ctx.sources) {
        const res = await s.search(p.name, ctx.fetcher ? { fetcher: ctx.fetcher } : {});
        for (const r of res) {
          const k = classifyCandidate(p, r);
          const id = nextCandId++;
          candidates.set(id, {
            id,
            product_id: productId,
            store_code: s.code,
            kind: k.match === 'alternative' ? 'alternative' : 'match',
            external_id: r.external_id,
            ean: r.ean,
            title: r.title,
            brand: r.brand,
            url: r.url,
            price: r.price,
            available: r.available,
            pack_count: r.pack?.count ?? 1,
            pack_value: r.pack?.unitValue ?? null,
            pack_unit: r.pack?.unit ?? null,
            pack_total: r.pack?.total ?? null,
            weighted: Boolean(r.pack?.weighted),
            ambiguous: Boolean(r.pack?.ambiguous),
            per_base: r.price ? r.price * 2 : null,
            base_unit: 'kg',
            promo_text: r.promo ?? null,
            match: k.match,
            match_label: k.match,
            pack_label: '500 g',
            reasons: k.reasons.join('; '),
            same_brand: k.sameBrand,
            same_variant: k.sameVariant,
            fetched_at: NOW.toISOString(),
          });
        }
      }
      return buildQuotes(productId);
    },
    async alternatives(owner, productId, opts) {
      assertOwner(owner);
      return buildAlternatives(productId, opts?.qty);
    },
    async searchAlternatives(owner, productId, ctx) {
      assertOwner(owner);
      const p = dataset.products.find((x) => x.id === productId);
      if (!p) throw new ComprasError(404, 'Producto inexistente');
      for (const s of ctx.sources) {
        const res = await s.search('avena', ctx.fetcher ? { fetcher: ctx.fetcher } : {});
        for (const r of res) {
          const id = nextCandId++;
          candidates.set(id, {
            id,
            product_id: productId,
            store_code: s.code,
            kind: 'alternative',
            external_id: r.external_id,
            ean: r.ean,
            title: r.title,
            brand: r.brand,
            url: r.url,
            price: r.price,
            available: r.available,
            pack_count: 1,
            pack_value: 500,
            pack_unit: 'g',
            pack_total: 500,
            weighted: false,
            ambiguous: false,
            per_base: r.price ? r.price * 2 : null,
            base_unit: 'kg',
            promo_text: null,
            match: 'alternative',
            match_label: 'Alternativa',
            pack_label: '500 g',
            reasons: 'Alternativa',
            same_brand: false,
            same_variant: true,
            fetched_at: NOW.toISOString(),
          });
        }
      }
      return buildAlternatives(productId);
    },
    async confirmCandidate(owner, candId) {
      assertOwner(owner);
      const c = candidates.get(candId);
      if (!c) throw new ComprasError(404, 'Candidato inexistente');
      c.match = 'exact';
      return buildQuotes(c.product_id);
    },
    async rejectCandidate(owner, candId) {
      assertOwner(owner);
      const c = candidates.get(candId);
      if (!c) throw new ComprasError(404, 'Candidato inexistente');
      c.match = 'rejected';
      return buildQuotes(c.product_id);
    },
    async candidateToProduct(owner, candId) {
      assertOwner(owner);
      const c = candidates.get(candId);
      if (!c) throw new ComprasError(404, 'Candidato inexistente');
      const id = nextProdId++;
      dataset.products.push({
        id,
        name: c.title,
        category: 'Almacén',
        size_value: 500,
        size_unit: 'g',
        weighted: false,
        store_lock: null,
        brand_lock: false,
        frequency: 0,
        last_seen: null,
        notes: null,
        brand: c.brand,
        family: 'avena',
        ean: c.ean,
        stock_qty: 0,
        stock_target: 0,
        list_qty: null,
      });
      return productDetail(id);
    },
  };
}

function makeMockSources(): { sources: PriceSource[]; fetcher: Fetcher } {
  const fetcher: Fetcher = vi.fn(async () => new Response('[]', { headers: { 'content-type': 'application/json' } }));
  const sources: PriceSource[] = [
    {
      code: 'DIA',
      name: 'Día',
      kind: 'vtex',
      hosts: ['diaonline.supermercadosdia.com.ar'],
      async search(q) {
        return [
          {
            external_id: 'mock-alt-1',
            title: `Avena Tradicional Mock 500g (${q})`,
            brand: 'quaker',
            ean: '0779999999999',
            url: 'https://diaonline.supermercadosdia.com.ar/avena/p',
            price: 1900,
            available: true,
            pack: { count: 1, unitValue: 500, unit: 'g', total: 500, weighted: false, ambiguous: false },
            category: 'Almacén',
          },
        ];
      },
      byEan: null,
    },
  ];
  return { sources, fetcher };
}

function setup(auth: WebAuthConfig, comprasAccess?: ComprasAccessConfig, ownerForStore = OWNER_KEY) {
  const store = new FakeStore();
  const mock = makeMockSources();
  const web: WebServices = {
    auth: createWebAuthenticator(auth),
    store,
    ...(comprasAccess
      ? { compras: { access: comprasAccess, store: makeFakeComprasStore(ownerForStore), sources: mock.sources, fetcher: mock.fetcher } }
      : {}),
    ai: new FakeAi(),
    messenger: new FakeMessenger(),
    logger: silentLogger,
    config: { timezone: 'America/Argentina/Buenos_Aires', confidenceThreshold: 0.75, dataDir: '.' },
    enqueueCapture: vi.fn(async () => 'job-1'),
    now: () => NOW,
  };
  const app = buildApp({ db: async () => true, queue: async () => true }, { startedAt: NOW, version: 'test', web });
  return { app, store };
}

describe('/api/compras · autorización, aislamiento y paridad funcional completa', () => {
  it('está apagado por defecto y responde 404 sin caché', async () => {
    const kp = makeKeyPair('k1');
    const { app } = setup({
      mode: 'cloudflare',
      cloudflare: { teamDomain: TEAM, aud: AUD, getKeys: async () => [kp.jwk] },
    });
    const jwt = signJwt(kp.privateKey, 'k1', { iss: `https://${TEAM}`, aud: [AUD], email: OWNER_EMAIL, exp: Math.floor(Date.now() / 1000) + 300 });
    const res = await app.request('/api/compras', { headers: { 'Cf-Access-Jwt-Assertion': jwt } });
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('rechaza sin sesión (401) e identidad none (403)', async () => {
    const kp = makeKeyPair('k1');
    const cf = setup(
      { mode: 'cloudflare', cloudflare: { teamDomain: TEAM, aud: AUD, getKeys: async () => [kp.jwk] } },
      { enabled: true, ownerEmail: OWNER_EMAIL },
    );
    expect((await cf.app.request('/api/compras')).status).toBe(401);

    const noneMode = setup({ mode: 'none' }, { enabled: true, ownerEmail: OWNER_EMAIL });
    const noneRes = await noneMode.app.request('/api/compras');
    expect(noneRes.status).toBe(403);
    expect(noneRes.headers.get('cache-control')).toContain('no-store');
  });

  it('rechaza a otro propietario en Cloudflare Access y habilita solo al propietario configurado (readOnly: false)', async () => {
    const kp = makeKeyPair('k1');
    const { app } = setup(
      { mode: 'cloudflare', cloudflare: { teamDomain: TEAM, aud: AUD, getKeys: async () => [kp.jwk] } },
      { enabled: true, ownerEmail: OWNER_EMAIL },
    );
    const makeHeaders = (email: string) => ({
      'Cf-Access-Jwt-Assertion': signJwt(
        kp.privateKey,
        'k1',
        { iss: `https://${TEAM}`, aud: [AUD], email, exp: Math.floor(Date.now() / 1000) + 300 },
      ),
    });

    const other = await app.request('/api/compras?scope=personal', { headers: makeHeaders(OTHER_EMAIL) });
    expect(other.status).toBe(403);

    const ok = await app.request('/api/compras?scope=personal', { headers: makeHeaders(OWNER_EMAIL) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(ok.headers.get('pragma')).toBe('no-cache');
    const body = (await ok.json()) as {
      readOnly: boolean;
      summary: { products: number; listItems: number; tickets: number; ticketsTotal: number };
      catalog: { items: Array<{ name: string }> };
    };
    expect(body.readOnly).toBe(false);
    expect(body.summary).toMatchObject({ products: 2, listItems: 2, tickets: 1, ticketsTotal: 23500 });
    expect(body.catalog.items.map((p) => p.name)).toEqual(['Avena Ficticia 500g', 'Nalga Ficticia X KG']);

    const workRes = await app.request('/api/compras?scope=work', { headers: makeHeaders(OWNER_EMAIL) });
    expect(workRes.status).toBe(403);
    const workMut = await app.request('/api/compras/list?scope=work', {
      method: 'POST',
      headers: { ...makeHeaders(OWNER_EMAIL), ...CSRF, 'content-type': 'application/json' },
      body: JSON.stringify({ product_id: 1, qty: 1 }),
    });
    expect(workMut.status).toBe(403);
  });

  it('exige CSRF en mutaciones y habilita mutaciones de settings, comercios, productos, stock, precios y lista', async () => {
    const allowed = setup(
      { mode: 'token', token: TOKEN },
      { enabled: true, allowTokenOwner: true, ownerId: 'owner-lab-1' },
      'owner-lab-1',
    );
    const headers = { cookie: COOKIE, ...CSRF, 'content-type': 'application/json' };

    // Sin CSRF -> 403
    const noCsrf = await allowed.app.request('/api/compras/list', {
      method: 'POST',
      headers: { cookie: COOKIE, 'content-type': 'application/json' },
      body: JSON.stringify({ product_id: 1, qty: 1 }),
    });
    expect(noCsrf.status).toBe(403);

    // Settings + stores
    const putCfg = await allowed.app.request('/api/compras/settings', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ budget: 550000 }),
    });
    expect(putCfg.status).toBe(200);
    expect(((await putCfg.json()) as { settings: { budget: number } }).settings.budget).toBe(550000);

    const patchStore = await allowed.app.request('/api/compras/stores/DIA', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ shipping: 1500, shipping_known: true }),
    });
    expect(patchStore.status).toBe(200);

    // Productos + stock
    const createProd = await allowed.app.request('/api/compras/products', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Arroz Integral 1kg', category: 'Almacén' }),
    });
    expect(createProd.status).toBe(201);
    const created = (await createProd.json()) as ComprasProductDetail;

    const patchProd = await allowed.app.request(`/api/compras/products/${created.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ brand: 'gallo' }),
    });
    expect(patchProd.status).toBe(200);

    const putStock = await allowed.app.request(`/api/compras/products/${created.id}/stock`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ qty: 1, target: 3 }),
    });
    expect(putStock.status).toBe(200);
    expect(await putStock.json()).toEqual({ product_id: created.id, qty: 1, target: 3 });

    const stockRes = await allowed.app.request('/api/compras/stock', { headers: { cookie: COOKIE } });
    expect(stockRes.status).toBe(200);

    // Precios manuales
    const addPrice = await allowed.app.request('/api/compras/prices', {
      method: 'POST',
      headers,
      body: JSON.stringify({ product_id: created.id, store_code: 'COTO', price: 2499.5, same_brand: true }),
    });
    expect(addPrice.status).toBe(201);
    const priceRow = (await addPrice.json()) as ComprasPriceRow;

    const delPrice = await allowed.app.request(`/api/compras/prices/${priceRow.id}`, {
      method: 'DELETE',
      headers: { cookie: COOKIE, ...CSRF },
    });
    expect(delPrice.status).toBe(200);

    // Lista: add, patch, from-stock, clear, delete
    const addList = await allowed.app.request('/api/compras/list', {
      method: 'POST',
      headers,
      body: JSON.stringify({ product_id: created.id, qty: 2 }),
    });
    expect(addList.status).toBe(201);
    const listItem = (await addList.json()) as { id: number };

    const patchList = await allowed.app.request(`/api/compras/list/${listItem.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ checked: true, qty: 3 }),
    });
    expect(patchList.status).toBe(200);

    const fromStock = await allowed.app.request('/api/compras/list/from-stock', {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(fromStock.status).toBe(200);

    const clearChecked = await allowed.app.request('/api/compras/list/clear', {
      method: 'POST',
      headers,
      body: JSON.stringify({ onlyChecked: true }),
    });
    expect(clearChecked.status).toBe(200);
    expect(((await clearChecked.json()) as { removed: number }).removed).toBe(1);
  });

  it('previsualiza, importa y borra tickets, y ejecuta cotizaciones/alternativas/candidatos con fetcher mockeado', async () => {
    const allowed = setup(
      { mode: 'token', token: TOKEN },
      { enabled: true, allowTokenOwner: true, ownerId: 'owner-lab-1' },
      'owner-lab-1',
    );
    const headers = { cookie: COOKIE, ...CSRF, 'content-type': 'application/json' };

    const csv = 'Fecha;Rubro;Descripción;Precio unitario;Cantidad;Importe\n15/12/2026;Almacén;AVENA DEMO 500G;2000;2;4000';
    const preview = await allowed.app.request('/api/compras/tickets/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({ format: 'csv', content: csv, declared: { subtotal: 4000, total: 4000 } }),
    });
    expect(preview.status).toBe(200);
    const prevBody = (await preview.json()) as Array<{ verification: { ok: boolean } }>;
    expect(prevBody[0]?.verification.ok).toBe(true);

    const imported = await allowed.app.request('/api/compras/tickets/import', {
      method: 'POST',
      headers,
      body: JSON.stringify({ format: 'csv', content: csv, declared: { subtotal: 4000, total: 4000 } }),
    });
    expect(imported.status).toBe(201);
    const impBody = (await imported.json()) as Array<{ ticket: { id: number } }>;
    const tid = impBody[0]!.ticket.id;

    const delTicket = await allowed.app.request(`/api/compras/tickets/${tid}`, {
      method: 'DELETE',
      headers: { cookie: COOKIE, ...CSRF },
    });
    expect(delTicket.status).toBe(200);

    // Sources & families
    expect((await allowed.app.request('/api/compras/sources', { headers: { cookie: COOKIE } })).status).toBe(200);
    expect((await allowed.app.request('/api/compras/families', { headers: { cookie: COOKIE } })).status).toBe(200);

    // Cotizaciones + confirmación/descarte de candidatos + búsqueda de alternativas + sustitución/revert
    const refreshed = await allowed.app.request('/api/compras/products/1/quotes/refresh', {
      method: 'POST',
      headers,
      body: JSON.stringify({ force: true }),
    });
    expect(refreshed.status).toBe(200);
    const qBody = (await refreshed.json()) as ComprasQuotesResponse;
    const cand = qBody.stores.flatMap((s) => s.candidates)[0];
    expect(cand).toBeDefined();

    const confirmed = await allowed.app.request(`/api/compras/quotes/candidates/${cand!.id}/confirm`, {
      method: 'POST',
      headers: { cookie: COOKIE, ...CSRF },
    });
    expect(confirmed.status).toBe(200);

    const rejected = await allowed.app.request(`/api/compras/quotes/candidates/${cand!.id}/reject`, {
      method: 'POST',
      headers: { cookie: COOKIE, ...CSRF },
    });
    expect(rejected.status).toBe(200);

    const altSearch = await allowed.app.request('/api/compras/products/1/alternatives/search', {
      method: 'POST',
      headers: { cookie: COOKIE, ...CSRF },
    });
    expect(altSearch.status).toBe(200);
    const altBody = (await altSearch.json()) as ComprasAlternativesResponse;
    expect(altBody.items.length).toBeGreaterThan(0);

    const sub = await allowed.app.request('/api/compras/list/1/substitute', {
      method: 'POST',
      headers,
      body: JSON.stringify({ candidate_id: altBody.items[0]!.candidate_id }),
    });
    expect(sub.status).toBe(200);

    const rev = await allowed.app.request('/api/compras/list/1/revert', {
      method: 'POST',
      headers: { cookie: COOKIE, ...CSRF },
    });
    expect(rev.status).toBe(200);
  });

  it('no expone datos de Compras en búsqueda global (/api/search) y el router reconoce #compras', async () => {
    const kp = makeKeyPair('k1');
    const { app } = setup(
      { mode: 'cloudflare', cloudflare: { teamDomain: TEAM, aud: AUD, getKeys: async () => [kp.jwk] } },
      { enabled: true, ownerEmail: OWNER_EMAIL },
    );
    const jwt = signJwt(kp.privateKey, 'k1', { iss: `https://${TEAM}`, aud: [AUD], email: OWNER_EMAIL, exp: Math.floor(Date.now() / 1000) + 300 });
    const search = await app.request('/api/search?q=Avena', { headers: { 'Cf-Access-Jwt-Assertion': jwt } });
    expect(search.status).toBe(200);
    const body = (await search.json()) as { items: unknown[] };
    expect(body.items).toEqual([]);
    expect(parseHash('#compras')).toEqual({ name: 'compras' });
  });

  it('valida COMPRAS_OWNER_KEY y rechaza conflictos o prefijos inválidos', () => {
    const ownerDigest = OWNER_KEY.slice('compras:v1:'.length);
    expect(isValidComprasOwnerKey(OWNER_KEY)).toBe(true);
    expect(isValidComprasOwnerKey(`google:v1:${ownerDigest}`)).toBe(false);
    expect(
      authorizeComprasIdentity(
        { method: 'cloudflare', email: OWNER_EMAIL },
        { enabled: true, ownerKey: OWNER_KEY, ownerEmail: OTHER_EMAIL },
      ),
    ).toMatchObject({ ok: false, status: 403 });

    const baseEnv: NodeJS.ProcessEnv = {
      TELEGRAM_BOT_TOKEN: '123456:token-ficticio-para-test',
      ALLOWED_TELEGRAM_USER_ID: '12345',
      DATABASE_URL: 'postgres://silo:test@localhost:5432/silo',
      LLM_PROVIDER: 'ollama',
      WEB_AUTH_MODE: 'cloudflare',
      CF_ACCESS_TEAM_DOMAIN: TEAM,
      CF_ACCESS_AUD: AUD,
    };
    const valid = loadConfig({ ...baseEnv, COMPRAS_ENABLED: 'true', COMPRAS_OWNER_KEY: OWNER_KEY });
    expect(valid.COMPRAS_ENABLED).toBe(true);
    expect(valid.COMPRAS_OWNER_KEY).toBe(OWNER_KEY);
    expect(() =>
      loadConfig({ ...baseEnv, COMPRAS_ENABLED: 'true', COMPRAS_OWNER_KEY: `google:v1:${ownerDigest}` }),
    ).toThrow(/COMPRAS_OWNER_KEY/);
  });
});
