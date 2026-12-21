// Tipos de dominio y respuestas API del módulo Compras (paridad funcional completa con Nutrify).
import type { BudgetSettings, MonthlyBudgetSummary, OfferCost, Scenario } from './lib/compare.js';
import type { ParsedTicket, TicketVerification } from './importers/tickets.js';
import type { Fetcher, PriceSource } from './sources/index.js';

export interface ComprasStoreRow {
  code: string;
  name: string;
  shipping: number;
  min_order: number;
  active: boolean;
  position: number;
  kind: string;
  shipping_known: boolean;
}

export interface ComprasPriceRow {
  id: number;
  product_id: number;
  store_code: string;
  price: number;
  pack_value: number | null;
  pack_unit: string | null;
  pack_count: number;
  per_base: number;
  base_unit: string;
  source: 'ticket' | 'manual' | 'online';
  same_brand: boolean;
  ticket_id: number | null;
  observed_at: string;
  note: string | null;
  url: string | null;
  title: string | null;
  external_id: string | null;
  ean: string | null;
  promo_text: string | null;
  fetched_at: string | null;
  age_days?: number | null;
  stale?: boolean;
}

export interface ComprasProduct {
  id: number;
  name: string;
  category: string;
  size_value: number | null;
  size_unit: 'g' | 'ml' | 'u' | null;
  weighted: boolean;
  store_lock: string | null;
  brand_lock: boolean;
  frequency: number;
  last_seen: string | null;
  notes: string | null;
  brand: string | null;
  family: string | null;
  ean: string | null;
  unit_label: 'kg' | 'u';
  stock_qty: number | null;
  stock_target: number | null;
  list_qty: number | null;
  prices: Record<string, ComprasPriceRow>;
  unitPrices: Record<string, number | null>;
  ticket: ComprasPriceRow | null;
}

export interface ComprasQuoteStatusRow {
  status: string;
  detail: string | null;
  checked_at: string;
}

export interface ComprasProductDetail extends ComprasProduct {
  baseQty: number | null;
  baseUnit: 'kg' | 'l' | 'u' | null;
  family_label: string | null;
  variant: string[];
  history: ComprasPriceRow[];
  quoteStatus: Record<string, ComprasQuoteStatusRow>;
}

export interface ComprasListItem {
  id: number;
  product_id: number;
  qty: number;
  checked: boolean;
  note: string | null;
  store_override: string | null;
  product: ComprasProduct;
  assigned: (OfferCost & {
    store: string;
    source?: 'ticket' | 'manual' | 'online';
    observed_at?: string;
    age_days?: number | null;
    stale?: boolean;
    url?: string | null;
    pack_value?: number | null;
    pack_unit?: string | null;
    pack_count?: number;
  }) | null;
  missingPrice: boolean;
  replaces: { id: number; name: string; qty: number | null } | null;
}

export interface ComprasTicketLine {
  id: number;
  ticket_id: number;
  product_id: number | null;
  product_name: string | null;
  category: string | null;
  description: string;
  unit_price: number;
  qty: number;
  amount: number;
}

export interface ComprasTicketSummary {
  id: number;
  store_code: string;
  date: string;
  subtotal: number | null;
  discount: number;
  shipping: number;
  total: number | null;
  lines_total: number;
  verified: boolean;
  source: string;
  imported_at: string;
  lines_count: number;
  diff: number | null;
}

export interface ComprasTicketDetail extends ComprasTicketSummary {
  lines: ComprasTicketLine[];
}

export interface ComprasCategoryCount {
  category: string;
  count: number;
}

export type ComprasSettingsMap = BudgetSettings & Record<string, unknown>;

export interface ComprasOverviewResponse {
  readOnly: boolean;
  settings: ComprasSettingsMap;
  summary: {
    products: number;
    listItems: number;
    tickets: number;
    ticketsTotal: number;
    stores: number;
    staleCount: number;
  };
  stores: ComprasStoreRow[];
  categories: ComprasCategoryCount[];
  list: {
    items: ComprasListItem[];
    staleCount: number;
    missingCount: number;
    comparison: {
      best: Omit<Scenario, 'assignment'> | null;
      baseline: Omit<Scenario, 'assignment'> | null;
      savingVsCoto: number;
      scenarios: Array<Omit<Scenario, 'assignment'>>;
      missing: number[];
    };
    budget: MonthlyBudgetSummary | null;
  };
  catalog: {
    total: number;
    filtered: number;
    items: ComprasProduct[];
  };
  tickets: ComprasTicketSummary[];
}

export interface ComprasQueryFilter {
  q?: string;
  category?: string;
  store?: string;
}

export interface ComprasStorePatch {
  name?: string;
  shipping?: number;
  min_order?: number;
  active?: boolean;
  shipping_known?: boolean;
}

export interface ComprasCreateProductInput {
  name: string;
  category?: string;
  size_value?: number | null;
  size_unit?: 'g' | 'ml' | 'u' | null;
  weighted?: boolean;
  store_lock?: string | null;
  brand_lock?: boolean;
  notes?: string | null;
  brand?: string | null;
  family?: string | null;
  ean?: string | null;
}

export interface ComprasUpdateProductInput {
  name?: string;
  category?: string;
  size_value?: number | null;
  size_unit?: 'g' | 'ml' | 'u' | null;
  weighted?: boolean;
  store_lock?: string | null;
  brand_lock?: boolean;
  notes?: string | null;
  brand?: string | null;
  family?: string | null;
  ean?: string | null;
}

export interface ComprasAddPriceInput {
  product_id: number;
  store_code: string;
  price: number;
  pack_value?: number | null;
  pack_unit?: string | null;
  pack_count?: number;
  same_brand?: boolean;
  observed_at?: string;
  note?: string | null;
  url?: string | null;
  title?: string | null;
}

export interface ComprasListAddInput {
  product_id: number;
  qty?: number;
  store_override?: string | null;
  note?: string | null;
}

export interface ComprasListPatchInput {
  qty?: number;
  store_override?: string | null;
  checked?: boolean;
  note?: string | null;
}

export interface ComprasStockItem {
  id: number;
  name: string;
  category: string;
  weighted: boolean;
  unit_label: 'kg' | 'u';
  size_value: number | null;
  size_unit: 'g' | 'ml' | 'u' | null;
  store_lock: string | null;
  qty: number;
  target: number;
  missing: number;
  list_qty: number | null;
  updated_at: string | null;
}

export interface ComprasQuoteCandidate {
  id: number;
  product_id: number;
  store_code: string;
  kind: 'match' | 'alternative';
  external_id: string | null;
  ean: string | null;
  title: string;
  brand: string | null;
  url: string | null;
  price: number | null;
  available: boolean;
  pack_count: number | null;
  pack_value: number | null;
  pack_unit: string | null;
  pack_total: number | null;
  weighted: boolean;
  ambiguous: boolean;
  per_base: number | null;
  base_unit: string | null;
  promo_text: string | null;
  match: string;
  match_label: string;
  pack_label: string;
  reasons: string;
  same_brand: boolean | null;
  same_variant: boolean | null;
  fetched_at: string;
}

export interface ComprasStoreQuoteView {
  code: string;
  name: string;
  kind: string;
  active: boolean;
  status: string;
  status_label: string;
  detail: string | null;
  checked_at: string | null;
  current: ComprasPriceRow | null;
  candidates: ComprasQuoteCandidate[];
  exact: ComprasQuoteCandidate[];
}

export interface ComprasQuotesResponse {
  product: ComprasProductDetail;
  stores: ComprasStoreQuoteView[];
  cached?: boolean;
  query?: string;
}

export interface ComprasAlternativeItem {
  kind: 'catalog' | 'online';
  product_id?: number;
  candidate_id?: number;
  title: string;
  brand: string | null;
  store: string | null;
  price: number | null;
  per_base: number | null;
  base_unit: string | null;
  source: string | null;
  observed_at: string | null;
  stale?: boolean;
  url: string | null;
  pack_label: string;
  same_brand: boolean | null;
  same_variant: boolean | null;
  available: boolean;
  ambiguous?: boolean;
  blocked: string | null;
  packs: number | null;
  cost: number | null;
  covers: number | null;
}

export interface ComprasAlternativesResponse {
  product: {
    id: number;
    name: string;
    brand: string | null;
    family: string | null;
    family_label: string | null;
    variant: string[];
    brand_lock: boolean;
    store_lock: string | null;
    weighted: boolean;
  };
  qty: number;
  need: number | null;
  base_unit: 'kg' | 'l' | 'u' | null;
  in_list: { id: number; qty: number } | null;
  reference: {
    store: string;
    price: number;
    per_base: number;
    source: string;
    observed_at: string;
    packs: number;
    cost: number;
    covers: number;
  } | null;
  items: ComprasAlternativeItem[];
  note: string;
  query?: string;
  errors?: Array<{ store: string; error: string }>;
}

export interface ComprasQuoteContext {
  sources: PriceSource[];
  fetcher?: Fetcher;
  force?: boolean;
  now?: Date;
}

export interface ComprasImportResult {
  ticket: ComprasTicketDetail;
  verification: TicketVerification;
}

export interface ComprasStore {
  getOverview(owner: string, filter?: ComprasQueryFilter, now?: Date): Promise<ComprasOverviewResponse>;
  getSettings(owner: string): Promise<{ settings: ComprasSettingsMap; stores: ComprasStoreRow[] }>;
  putSettings(owner: string, patch: Record<string, unknown>): Promise<{ settings: ComprasSettingsMap; stores: ComprasStoreRow[] }>;
  updateStore(owner: string, code: string, patch: ComprasStorePatch): Promise<ComprasStoreRow>;

  getProduct(owner: string, productId: number, now?: Date): Promise<ComprasProductDetail | null>;
  createProduct(owner: string, input: ComprasCreateProductInput, now?: Date): Promise<ComprasProductDetail>;
  updateProduct(owner: string, productId: number, input: ComprasUpdateProductInput, now?: Date): Promise<ComprasProductDetail>;
  setStock(owner: string, productId: number, input: { qty?: number; target?: number }): Promise<{ product_id: number; qty: number; target: number }>;
  getStockView(owner: string): Promise<ComprasStockItem[]>;

  addPrice(owner: string, input: ComprasAddPriceInput, now?: Date): Promise<ComprasPriceRow>;
  deletePrice(owner: string, priceId: number): Promise<{ deleted: boolean }>;

  addToList(owner: string, input: ComprasListAddInput): Promise<{ id: number; product_id: number; qty: number }>;
  updateListItem(owner: string, itemId: number, input: ComprasListPatchInput): Promise<{ id: number; product_id: number; qty: number; checked: boolean; store_override: string | null; note: string | null }>;
  removeListItem(owner: string, itemId: number): Promise<{ deleted: boolean }>;
  fillFromStock(owner: string): Promise<{ added: number }>;
  clearList(owner: string, opts?: { onlyChecked?: boolean }): Promise<{ removed: number }>;
  substituteListItem(owner: string, itemId: number, productId: number): Promise<{ id: number; product_id: number; qty: number }>;
  revertSubstitution(owner: string, itemId: number): Promise<{ id: number; product_id: number; qty: number }>;

  getTicket(owner: string, ticketId: number): Promise<ComprasTicketDetail | null>;
  importTicket(owner: string, parsed: ParsedTicket, opts?: { source?: string; force?: boolean; now?: Date }): Promise<ComprasImportResult>;
  deleteTicket(owner: string, ticketId: number): Promise<{ deleted: boolean }>;

  getQuotes(owner: string, productId: number, now?: Date): Promise<ComprasQuotesResponse>;
  refreshQuotes(owner: string, productId: number, ctx: ComprasQuoteContext): Promise<ComprasQuotesResponse>;
  alternatives(owner: string, productId: number, opts?: { qty?: number; now?: Date }): Promise<ComprasAlternativesResponse>;
  searchAlternatives(owner: string, productId: number, ctx: ComprasQuoteContext): Promise<ComprasAlternativesResponse>;
  confirmCandidate(owner: string, candId: number, now?: Date): Promise<ComprasQuotesResponse>;
  rejectCandidate(owner: string, candId: number, now?: Date): Promise<ComprasQuotesResponse>;
  candidateToProduct(owner: string, candId: number, now?: Date): Promise<ComprasProductDetail>;
}
