// Tipos del cliente (espejo JSON de src/domain.ts: las fechas llegan como string ISO).
export type Scope = 'work' | 'personal';
export type ScopeFilter = Scope | 'all';
export type Kind = 'task' | 'reminder' | 'idea' | 'note' | 'doc';
export type ItemStatus = 'open' | 'done' | 'archived' | 'needs_review';
export type Priority = 'low' | 'normal' | 'high';
export type LinkRelation = 'related' | 'blocks' | 'derived_from' | 'part_of';
export type RelatedReason = 'manual' | 'semantic' | 'shared_person' | 'shared_tag' | 'project';

export type Item = {
  id: string;
  capture_id: string | null;
  scope: Scope;
  kind: Kind;
  status: ItemStatus;
  title: string;
  summary: string | null;
  body_md: string | null;
  project_id: string | null;
  tags: string[];
  people: string[];
  priority: Priority;
  due_at: string | null;
  remind_at: string | null;
  confidence: number | null;
  created_at: string;
  updated_at: string;
};

export type Project = {
  id: string;
  scope: Scope;
  name: string;
  slug: string;
  description: string | null;
  aliases: string[];
  is_active: boolean;
  created_at: string;
  /** Sólo con GET /api/projects?withCounts=true. */
  counts?: ProjectItemCounts;
};

export type ProjectItemCounts = { openTasks: number; knowledge: number; totalActive: number };
export type ProjectsResponse = { projects: Project[]; unassignedCounts?: ProjectItemCounts };

export type ItemSort = 'due' | 'recent' | 'updated' | 'priority' | 'title';
/** Respuesta paginada de GET /api/items. */
export type ItemsPage = { items: Item[]; total: number; hasMore: boolean; nextOffset: number | null };
export type FacetValue = { value: string; count: number };
export type Facets = { tags: FacetValue[]; people: FacetValue[] };

export type Attachment = {
  id: string;
  kind: 'audio' | 'image' | 'pdf' | 'link' | 'file';
  source_url: string | null;
  mime_type: string | null;
  original_filename: string | null;
  has_file: boolean;
  title: string | null;
  created_at: string;
};

export type RelatedItem = {
  item: Item;
  reason: RelatedReason;
  score: number;
  detail: string | null;
  relation?: LinkRelation;
  note?: string | null;
  direction?: 'out' | 'in';
};

export type ItemDetail = {
  item: Item;
  attachments: Attachment[];
  isPrivate: boolean;
  gcalUrl: string | null;
  related: RelatedItem[];
};

export type Stats = { openTasks: number; needsReview: number; doneToday: number; totalActive: number };

export type Overview = {
  timezone: string;
  now: string;
  dayStart: string;
  mutedUntil: string | null;
  stats: Stats;
  dueItems: Item[];
  projects: Project[];
};

export type AuthStatus = { mode: 'off' | 'token' | 'cloudflare' | 'none'; authenticated: boolean; email?: string };

export type GraphEdgeKind = 'manual' | 'semantic' | 'person' | 'tag' | 'project';
export type GraphNode = {
  id: string;
  title: string;
  kind: Kind;
  scope: Scope;
  status: ItemStatus;
  priority: Priority;
  project_id: string | null;
  tags: string[];
  people: string[];
  degree: number;
};
export type GraphEdge = { source: string; target: string; kind: GraphEdgeKind; weight: number; label: string | null; relation?: LinkRelation };
export type KnowledgeGraph = { nodes: GraphNode[]; edges: GraphEdge[]; projects: Array<{ id: string; name: string; scope: Scope }> };

export type SearchResult = { items: Item[]; mode: string; excerpts?: Record<string, string[]> };
export type AskSource = { n: number; id: string; title: string; kind: Kind; scope: Scope; status: ItemStatus; due_at: string | null };
export type CombinedService = 'notes' | 'tasks' | 'gmail' | 'calendar' | 'drive';
export type AskReference = { n: number; service: string; title: string; scope: 'work' | 'personal'; account?: string; url?: string; itemId?: string; date?: string };
export type AskInsight = {
  text: string;
  refs: number[];
  kind: 'fact' | 'inference' | 'proposal' | 'commitment';
  status: 'pending' | 'possibly_resolved' | 'unknown' | 'resolved';
  project?: string;
  projectId?: string;
  scope: 'work' | 'personal';
  priority: Priority;
  key: string;
};
export type AskResult = { answer: string; sources: AskSource[]; references?: AskReference[]; warnings?: string[]; insights?: AskInsight[]; feedbackId?: string };

export type QuickDate = 'today18' | 'tom9' | 'mon9' | 'p2h' | 'p1w' | 'none';

export type ItemPatch = Partial<{
  scope: Scope;
  kind: Kind;
  status: ItemStatus;
  title: string;
  summary: string | null;
  body_md: string | null;
  priority: Priority;
  project_id: string | null;
  tags: string[];
  people: string[];
  due_at: string | null;
  remind_at: string | null;
  confirm: boolean;
  quickDate: QuickDate;
  snooze: QuickDate;
}>;

/** Snapshot por ítem que devuelve PATCH /api/items/bulk (sirve para Deshacer). */
export type BulkSnapshot = Pick<Item, 'id' | 'scope' | 'kind' | 'status' | 'priority' | 'project_id' | 'tags'>;
export type BulkPatch = Partial<{
  scope: Scope;
  kind: Kind;
  status: ItemStatus;
  priority: Priority;
  project_id: string | null;
  inherit_project_scope: boolean;
  add_tags: string[];
  remove_tags: string[];
}>;
export type BulkResult = { updated: number; items: Item[]; previous: BulkSnapshot[]; unchanged: number; notFound: string[] };

export type ProjectHealth = {
  id: string;
  slug: string;
  name: string;
  scope: Scope;
  openTasks: number;
  knowledge: number;
  doneThisWeek: number;
  lastActivityAt: string | null;
  inactiveDays: number | null;
};

export type WeeklyReview = {
  period: { since: string; until: string; days: number };
  lastReviewedAt: string | null;
  summary: {
    doneThisWeek: number;
    createdThisWeek: number;
    overdue: number;
    stalled: number;
    needsReview: number;
    unassigned: number;
    totalOpenTasks: number;
  };
  doneItems: Item[];
  overdueItems: Item[];
  stalledItems: Item[];
  needsReviewItems: Item[];
  unassignedItems: Item[];
  projectHealth: ProjectHealth[];
};

export type ComprasStore = {
  code: string;
  name: string;
  shipping: number;
  min_order: number;
  active: boolean;
  position: number;
  kind: string;
  shipping_known: boolean;
};

export type ComprasPrice = {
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
};

export type ComprasProduct = {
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
  prices: Record<string, ComprasPrice>;
  unitPrices: Record<string, number | null>;
  ticket: ComprasPrice | null;
};

export type ComprasAssignedOffer = {
  store: string;
  unitPrice: number;
  packs: number | null;
  packPrice: number | null;
  amount: number;
  covers: number | null;
  source?: 'ticket' | 'manual' | 'online';
  observed_at?: string;
  age_days?: number | null;
  stale?: boolean;
  url?: string | null;
  pack_value?: number | null;
  pack_unit?: string | null;
  pack_count?: number;
};

export type ComprasListItem = {
  id: number;
  product_id: number;
  qty: number;
  checked: boolean;
  note: string | null;
  store_override: string | null;
  product: ComprasProduct;
  assigned: ComprasAssignedOffer | null;
  missingPrice: boolean;
  replaces: { id: number; name: string; qty: number | null } | null;
};

export type ComprasScenario = {
  key: string;
  label: string;
  stores: string[];
  feasible: boolean;
  unavailable: number[];
  byStore: Record<string, number>;
  products: number;
  shipping: number;
  total: number;
  warnings: string[];
};

export type ComprasBudget = {
  budget: number;
  weeks: number;
  weekly: Array<{ key: string; label: string; weekly: number; monthly: number }>;
  fresh: number;
  reserve: number;
  list: number;
  committed: number;
  remaining: number;
  availableForList: number;
  chickenPerKg: number | null;
};

export type ComprasTicketSummary = {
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
};

export type ComprasTicketLine = {
  id: number;
  ticket_id: number;
  product_id: number | null;
  product_name: string | null;
  category: string | null;
  description: string;
  unit_price: number;
  qty: number;
  amount: number;
};

export type ComprasTicketDetail = ComprasTicketSummary & {
  lines: ComprasTicketLine[];
};

export type ComprasOverview = {
  readOnly: boolean;
  settings: Record<string, unknown>;
  summary: {
    products: number;
    listItems: number;
    tickets: number;
    ticketsTotal: number;
    stores: number;
    staleCount: number;
  };
  stores: ComprasStore[];
  categories: Array<{ category: string; count: number }>;
  list: {
    items: ComprasListItem[];
    staleCount: number;
    missingCount: number;
    comparison: {
      best: ComprasScenario | null;
      baseline: ComprasScenario | null;
      savingVsCoto: number;
      scenarios: ComprasScenario[];
      missing: number[];
    };
    budget: ComprasBudget | null;
  };
  catalog: {
    total: number;
    filtered: number;
    items: ComprasProduct[];
  };
  tickets: ComprasTicketSummary[];
};

export type ComprasFamily = { key: string; label: string };

export type ComprasStockItem = {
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
};

export type ComprasQuoteCandidate = {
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
  pack_label: string;
  per_base: number | null;
  base_unit: string | null;
  promo_text: string | null;
  match: string;
  match_label: string;
  reasons: string;
  same_brand: boolean | null;
  same_variant: boolean | null;
  ambiguous: boolean;
  fetched_at: string;
};

export type ComprasStoreQuote = {
  code: string;
  name: string;
  kind: string;
  active: boolean;
  status: string;
  status_label: string;
  detail: string | null;
  checked_at: string | null;
  current: ComprasPrice | null;
  candidates: ComprasQuoteCandidate[];
  exact: ComprasQuoteCandidate[];
};

export type ComprasProductDetail = ComprasProduct & {
  baseQty: number | null;
  baseUnit: 'kg' | 'l' | 'u' | null;
  family_label: string | null;
  variant: string[];
  history: ComprasPrice[];
  quoteStatus: Record<string, { status: string; detail: string | null; checked_at: string }>;
};

export type ComprasQuotesResponse = {
  product: ComprasProductDetail;
  stores: ComprasStoreQuote[];
  cached?: boolean;
  query?: string;
};

export type ComprasAlternativeItem = {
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
};

export type ComprasAlternativesResponse = {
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
};

export type ComprasTicketPreviewItem = {
  ticket: {
    store: string;
    date: string | null;
    subtotal: number | null;
    discount: number;
    shipping: number;
    total: number | null;
    lines: Array<{ category?: string | null; description: string; unit_price: number; qty: number; amount: number }>;
  };
  verification: {
    ok: boolean;
    linesTotal: number;
    diff: number | null;
    totalCheck: number | null;
    lineErrors: Array<{ index: number; description: string; expected: number; amount: number }>;
    count: number;
  };
};

// ---------------------------------------------------------------------------
// Finanzas Personales
// ---------------------------------------------------------------------------

export type FinanzasAccountKind = 'bank' | 'wallet' | 'cash' | 'broker' | 'exchange';
export type FinanzasTxKind = 'expense' | 'income' | 'transfer' | 'card_payment' | 'investment';
export type FinanzasTxStatus = 'confirmed' | 'pending' | 'reconciled';
export type FinanzasPlatform = 'Balanz' | 'Bull Market' | 'Binance' | 'Otro';
export type FinanzasAssetType = 'cedear' | 'bono' | 'fci' | 'accion' | 'cripto' | 'usd' | 'plazo_fijo' | 'otro';

export type FinanzasPartnerSplitConfig = {
  enabled: boolean;
  fee_pct: number;
  share_pct: number;
  fee_label?: string | null;
};

export type FinanzasMpReserveConfig = {
  mode: 'disabled' | 'manual' | 'account';
  amount_ars: number;
  account_id: number | null;
  include_in_available: boolean;
  include_in_net_worth: boolean;
  label?: string | null;
};

export type FinanzasSettings = {
  usd_rate: number;
  monthly_income_goal: number;
  savings_goal: number;
  savings_goal_min: number;
  savings_goal_max: number;
  rent_confirmed_only: boolean;
  partner_split: FinanzasPartnerSplitConfig;
  mp_reserve: FinanzasMpReserveConfig;
};

export type FinanzasAccount = {
  id: number;
  name: string;
  institution: string;
  kind: FinanzasAccountKind;
  currency: string;
  initial_balance: number;
  active: boolean;
  notes: string | null;
  balance: number;
  balance_ars: number;
};

export type FinanzasCard = {
  id: number;
  name: string;
  institution: string;
  network: string;
  last4: string | null;
  closing_day: number | null;
  due_day: number | null;
  limit_ars: number | null;
  limit_usd: number | null;
  payment_account_id: number | null;
  active: boolean;
  month_spend_ars: number;
  month_spend_usd: number;
  pending_installments_ars: number;
};

export type FinanzasTransaction = {
  id: number;
  kind: FinanzasTxKind;
  occurred_at: string;
  description: string;
  merchant: string | null;
  category: string;
  amount: number;
  currency: string;
  account_id: number | null;
  transfer_account_id: number | null;
  card_id: number | null;
  installment_number: number | null;
  installment_total: number | null;
  installment_group_id: string | null;
  status: FinanzasTxStatus;
  compras_ticket_id: number | null;
  source_type: string;
  source_ref: string | null;
  notes: string | null;
  rent_confirmed?: boolean;
  partner_split_applied?: boolean;
  partner_split_fee_pct?: number | null;
  partner_split_share_pct?: number | null;
};

export type FinanzasRecurringRule = {
  id: number;
  name: string;
  kind: FinanzasTxKind;
  category: string;
  amount: number;
  currency: string;
  day_of_month: number;
  account_id: number | null;
  card_id: number | null;
  active: boolean;
  notes: string | null;
};

export type FinanzasPosition = {
  id: number;
  platform: FinanzasPlatform;
  symbol: string;
  name: string;
  asset_type: FinanzasAssetType;
  quantity: number;
  avg_cost: number;
  current_price: number;
  currency: string;
  updated_at: string;
  notes: string | null;
  market_value: number;
  cost_basis: number;
  pnl: number;
  pnl_pct: number | null;
  market_value_ars: number;
  market_value_usd: number;
};

export type FinanzasBudget = {
  id: number;
  category: string;
  limit_ars: number;
  active: boolean;
};

export type FinanzasCategoryBreakdown = {
  category: string;
  spent_ars: number;
  budget_ars: number | null;
  pct: number | null;
  over_budget: boolean;
};

export type FinanzasInstallmentProjection = {
  month: string;
  total_ars: number;
  total_usd: number;
  count: number;
  items: Array<{
    id: number;
    card_id: number | null;
    description: string;
    installment_number: number | null;
    installment_total: number | null;
    amount: number;
    currency: string;
    occurred_at: string;
  }>;
};

export type FinanzasDuplicateAlert = {
  tx_a_id: number;
  tx_b_id: number;
  occurred_at_a: string;
  occurred_at_b: string;
  amount: number;
  currency: string;
  description_a: string;
  description_b: string;
  reason: string;
};

export type FinanzasCategoryRule = {
  id: number;
  pattern: string;
  category: string;
  kind: FinanzasTxKind | null;
  priority: number;
  active: boolean;
  created_at: string;
};

export type FinanzasHistoryPoint = {
  month: string;
  income_ars: number;
  expense_ars: number;
  card_spend_ars: number;
  net_ars: number;
};

export type FinanzasPortfolioSlice = {
  key: string;
  label: string;
  usd: number;
  ars: number;
  pct: number;
};

export type FinanzasPortfolioBreakdown = {
  by_platform: FinanzasPortfolioSlice[];
  by_asset_type: FinanzasPortfolioSlice[];
};

export type FinanzasMarketRefreshResponse = {
  usd_rate: number | null;
  ccl_rate: number | null;
  updated: number;
  skipped: number;
  errors: Array<{ target: string; error: string }>;
  positions: Array<{
    id: number;
    symbol: string;
    platform: string;
    old_price: number;
    new_price: number;
    currency: string;
    source: 'binance' | 'yahoo';
  }>;
};

export type FinanzasDebtBreakdown = {
  card_unpaid_month_ars: number;
  future_installments_ars: number;
  overdraft_ars: number;
};

export type FinanzasPendingSummary = {
  count: number;
  month_count: number;
  month_expense_ars: number;
  month_income_ars: number;
  future_count: number;
  future_expense_ars: number;
  items: FinanzasTransaction[];
};

export type FinanzasPersonalSummary = {
  rent_confirmed_month_ars: number;
  rent_confirmed_count: number;
  partner_split: {
    enabled: boolean;
    fee_pct: number;
    share_pct: number;
    fee_label: string | null;
    tx_count: number;
    gross_received_ars: number;
    fee_deducted_ars: number;
    distributable_ars: number;
    user_share_ars: number;
    partner_share_ars: number;
  };
  mp_reserve: {
    mode: 'disabled' | 'manual' | 'account';
    amount_ars: number;
    account_id: number | null;
    include_in_available: boolean;
    include_in_net_worth: boolean;
    double_count_prevented: boolean;
    label: string;
  };
  savings_target: {
    min_ars: number;
    max_ars: number;
    current_net_ars: number;
    status: 'below' | 'on_target' | 'above';
    gap_to_min_ars: number;
    gap_to_max_ars: number;
  };
};

export type FinanzasSyncComprasCandidate = {
  ticket_id: number;
  store_code: string;
  date: string;
  total: number;
  similar_tx_id: number;
  similar_description: string;
  similar_occurred_at: string;
  similar_amount: number;
  reason: string;
};

export type FinanzasSyncComprasResponse = {
  imported: number;
  skipped: number;
  linked?: number;
  needs_confirmation?: number;
  warnings: Array<{
    ticket_id: number;
    date: string;
    total: number;
    similar_tx_id: number;
    similar_description: string;
    reason: string;
  }>;
  candidates?: FinanzasSyncComprasCandidate[];
  transactions: FinanzasTransaction[];
};

export type FinanzasOverview = {
  month: string;
  cutoff_date: string;
  settings: FinanzasSettings;
  kpis: {
    available_ars: number;
    available_usd: number;
    mp_reserve_ars: number;
    income_month_ars: number;
    expense_month_ars: number;
    card_spend_month_ars: number;
    net_month_ars: number;
    investments_total_ars: number;
    investments_total_usd: number;
    gross_worth_ars: number;
    gross_worth_usd: number;
    debt_total_ars: number;
    debt_total_usd: number;
    net_worth_ars: number;
    net_worth_usd: number;
    installments_next_3m_ars: number;
  };
  debt_breakdown: FinanzasDebtBreakdown;
  pending_summary: FinanzasPendingSummary;
  personal_summary: FinanzasPersonalSummary;
  history: FinanzasHistoryPoint[];
  portfolio_breakdown: FinanzasPortfolioBreakdown;
  categories: FinanzasCategoryBreakdown[];
  installment_projection: FinanzasInstallmentProjection[];
  duplicate_alerts: FinanzasDuplicateAlert[];
  accounts: FinanzasAccount[];
  cards: FinanzasCard[];
  recent_transactions: FinanzasTransaction[];
  recurring_rules: FinanzasRecurringRule[];
  positions: FinanzasPosition[];
  budgets: FinanzasBudget[];
};

export type FinanzasImportPreviewItem = {
  occurred_at: string;
  description: string;
  merchant: string | null;
  category: string;
  amount: number;
  currency: string;
  kind: FinanzasTxKind;
  installment_number: number | null;
  installment_total: number | null;
  source_type: string;
  source_ref: string;
  duplicate: boolean;
};

export type FinanzasImportPreviewResponse = {
  format: 'csv' | 'icbc-text';
  total: number;
  duplicates: number;
  items: FinanzasImportPreviewItem[];
};

export type FinanzasImportParserOption =
  | 'auto'
  | 'mercado-pago'
  | 'icbc-cuenta-pdf'
  | 'icbc-visa-pdf'
  | 'icbc-master-pdf'
  | 'balanz-pdf'
  | 'binance-pdf';

export type FinanzasFileImportPosition = {
  platform: FinanzasPlatform;
  symbol: string;
  name: string;
  asset_type: FinanzasAssetType;
  quantity: number;
  avg_cost?: number;
  current_price?: number;
  currency?: string;
  notes?: string | null;
};

export type FinanzasFileImportPreviewResponse = {
  detected_format: Exclude<FinanzasImportParserOption, 'auto'>;
  kind: 'transactions' | 'positions';
  summary: Record<string, unknown>;
  total: number;
  duplicates: number;
  rows: FinanzasImportPreviewItem[];
  positions: FinanzasFileImportPosition[];
  warnings: string[];
};

export type FinanzasFileImportCommitResponse = {
  detected_format: Exclude<FinanzasImportParserOption, 'auto'>;
  kind: 'transactions' | 'positions';
  summary: Record<string, unknown>;
  warnings: string[];
  inserted?: number;
  skipped?: number;
  reconciled?: number;
  projected?: number;
  updated?: number;
  usd_rate_updated?: number | null;
};

export type FinanzasInsightSeverity = 'info' | 'warn' | 'opportunity';

export type FinanzasInsightAlert = {
  id: string;
  severity: FinanzasInsightSeverity;
  title: string;
  detail: string;
  metric?: string;
  category?: string;
};

export type FinanzasDetectedSubscription = {
  key: string;
  name: string;
  pattern: string;
  category: string;
  monthly_ars: number;
  monthly_usd: number;
  annual_ars: number;
  annual_usd: number;
  months_seen: number;
  last_seen: string;
  currency: string;
  avg_amount: number;
  already_recurring: boolean;
};

export type FinanzasSuggestedRule = {
  key: string;
  pattern: string;
  merchant_sample: string;
  category: string;
  occurrences: number;
  total_ars: number;
  current_category: string;
};

export type FinanzasTopMerchant = {
  name: string;
  category: string;
  ars: number;
  usd: number;
  count: number;
};

export type FinanzasConsolidatedPosition = {
  symbol: string;
  name: string;
  asset_type: FinanzasAssetType;
  platforms: string[];
  total_quantity: number;
  ars: number;
  usd: number;
  pct: number;
};

export type FinanzasInsights = {
  month: string;
  usd_rate: number;
  savings_rate_pct: number | null;
  alerts: FinanzasInsightAlert[];
  detected_subscriptions: FinanzasDetectedSubscription[];
  subscriptions_monthly_ars: number;
  subscriptions_monthly_usd: number;
  subscriptions_annual_ars: number;
  subscriptions_annual_usd: number;
  suggested_rules: FinanzasSuggestedRule[];
  top_merchants: FinanzasTopMerchant[];
  consolidated_positions: FinanzasConsolidatedPosition[];
  portfolio_by_type: Array<{ asset_type: string; label: string; ars: number; usd: number; pct: number }>;
};

export type FinanzasInstallmentSimulation = {
  amount_ars: number;
  amount_usd: number;
  installments: number;
  monthly_ars: number;
  monthly_usd: number;
  available_ars: number;
  avg_income_ars: number;
  avg_net_ars: number;
  income_impact_pct: number | null;
  savings_impact_pct: number | null;
  peak_monthly_installments_ars: number;
  min_projected_net_ars: number;
  min_projected_cash_ars: number;
  projection: Array<{
    month: string;
    existing_ars: number;
    committed_ars: number;
    added_ars: number;
    total_ars: number;
    total_usd: number;
    projected_income_ars: number;
    projected_net_ars: number;
    projected_ending_cash_ars: number;
  }>;
  verdict: 'viable' | 'ajustado' | 'riesgoso';
  explanation: string;
};

export type FinanzasAskResponse = {
  answer: string;
  provider: string;
  isLocal: boolean;
  generatedAt: string;
  privacyNote: string;
  feedbackId?: string;
};
