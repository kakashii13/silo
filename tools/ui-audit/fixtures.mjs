// Fixtures locales sintéticos para auditoría responsive y de accesibilidad de Silo.
// Sin datos reales, sin credenciales y sin llamadas a servicios externos.

export const IDS = {
  projWork: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  projPersonal: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  itemNote: '11111111-1111-4111-8111-111111111111',
  itemTask1: '22222222-2222-4222-8222-222222222222',
  itemTask2: '33333333-3333-4333-8333-333333333333',
  itemReview: '44444444-4444-4444-8444-444444444444',
  itemDoc: '55555555-5555-4555-8555-555555555555',
};

const NOW = '2026-12-21T15:00:00.000Z';
const YESTERDAY = '2026-12-20T12:00:00.000Z';
const TOMORROW = '2026-12-22T18:00:00.000Z';
const OLD = '2026-11-28T10:00:00.000Z';

export const PROJECTS = [
  {
    id: IDS.projWork,
    name: 'Infraestructura Demo',
    slug: 'infra-demo',
    scope: 'work',
    aliases: ['infra', 'servidor-demo'],
    description: 'Entorno de prueba sintético para auditar vistas de proyecto y tablas.',
    is_active: true,
    created_at: OLD,
    updated_at: NOW,
    counts: { openTasks: 2, knowledge: 2, totalActive: 4 },
  },
  {
    id: IDS.projPersonal,
    name: 'Viaje de Prueba',
    slug: 'viaje-demo',
    scope: 'personal',
    aliases: ['viaje', 'vacaciones-demo'],
    description: 'Planificación ficticia de traslado y alojamiento.',
    is_active: true,
    created_at: OLD,
    updated_at: NOW,
    counts: { openTasks: 1, knowledge: 1, totalActive: 2 },
  },
];

export const ITEMS = [
  {
    id: IDS.itemTask1,
    kind: 'task',
    scope: 'work',
    title: 'Revisar respaldo automático del entorno de pruebas con nombre extenso para validar desbordes',
    summary: 'Verificar integridad del snapshot diario y tiempos de restauración en contenedor aislado.',
    body_md: '## Checklist\n\n- [ ] Verificar hash del archivo\n- [x] Confirmar rotación de 7 días\n\n```bash\nnode scripts/verify-backup.mjs --dry-run\n```\n\n| Paso | Estado | Duración |\n|---|---|---|\n| Dump | OK | 12s |\n| Checksum | Pendiente | — |',
    raw_content: null,
    status: 'open',
    priority: 'high',
    due_at: YESTERDAY,
    remind_at: null,
    project_id: IDS.projWork,
    tags: ['infra', 'respaldo', 'en-proceso', 'auditoria-ui', 'responsive-check'],
    people: ['Equipo Demo'],
    confidence: 0.94,
    is_private: false,
    source_kind: 'web',
    created_at: OLD,
    updated_at: NOW,
  },
  {
    id: IDS.itemTask2,
    kind: 'task',
    scope: 'personal',
    title: 'Confirmar reserva ficticia de alojamiento',
    summary: 'Comparar opciones flexibles con cancelación gratuita.',
    body_md: 'Opciones simuladas para probar lectura de ítem.',
    raw_content: null,
    status: 'open',
    priority: 'normal',
    due_at: TOMORROW,
    remind_at: null,
    project_id: IDS.projPersonal,
    tags: ['viaje', 'alojamiento'],
    people: [],
    confidence: 0.91,
    is_private: false,
    source_kind: 'web',
    created_at: YESTERDAY,
    updated_at: NOW,
  },
  {
    id: IDS.itemReview,
    kind: 'task',
    scope: 'personal',
    title: 'Captura ambigua de ejemplo para bandeja de revisión',
    summary: 'Revisar clasificación sugerida por el pipeline.',
    body_md: null,
    raw_content: 'revisar factura demo antes del viernes',
    status: 'needs_review',
    priority: 'normal',
    due_at: TOMORROW,
    remind_at: null,
    project_id: null,
    tags: ['revisar'],
    people: [],
    confidence: 0.52,
    is_private: false,
    source_kind: 'telegram',
    created_at: YESTERDAY,
    updated_at: NOW,
  },
  {
    id: IDS.itemNote,
    kind: 'note',
    scope: 'work',
    title: 'Arquitectura de referencia · Guía técnica de ejemplo',
    summary: 'Documento sintético con encabezados, código y tabla ancha para verificar TOC y overflow en móvil.',
    body_md: '# Introducción\n\nTexto de ejemplo para lectura editorial en Silo.\n\n## Decisiones clave\n\n1. Mantener las rutas compartidas.\n2. Evitar desbordes horizontales en viewports de 360px.\n\n### Tabla comparativa\n\n| Componente | Breakpoint | Estado | Observación técnica extensa |\n|---|---|---|---|\n| Sidebar | 768px | Activo | Colapsa en barra inferior y drawer |\n| TopBar | 360px | Activo | Título truncado y controles compactos |\n\n## Cierre\n\nFin del documento de prueba.',
    raw_content: null,
    status: 'open',
    priority: 'normal',
    due_at: null,
    remind_at: null,
    project_id: IDS.projWork,
    tags: ['arquitectura', 'docs', 'ui'],
    people: ['Ana Demo'],
    confidence: 0.98,
    is_private: false,
    source_kind: 'web',
    created_at: OLD,
    updated_at: NOW,
  },
  {
    id: IDS.itemDoc,
    kind: 'doc',
    scope: 'personal',
    title: 'Lista de verificación de equipaje ficticio',
    summary: 'Notas breves para el viaje de prueba.',
    body_md: '- Documentos\n- Cargador USB-C\n- Adaptador universal',
    raw_content: null,
    status: 'open',
    priority: 'low',
    due_at: null,
    remind_at: null,
    project_id: IDS.projPersonal,
    tags: ['viaje', 'checklist'],
    people: [],
    confidence: 0.95,
    is_private: false,
    source_kind: 'web',
    created_at: OLD,
    updated_at: YESTERDAY,
  },
];

export const ENCARGOS = {
  personal: [
    {
      id: 'enc-1',
      area: 'personal',
      kind: 'compare_prices',
      status: 'waiting',
      title: 'Comparar laptop demo 16 GB / 256 GB',
      note: 'Falta definir moneda tope (USD o ARS) para cerrar la comparación.',
      goal: 'Buscame una laptop demo hasta 2.000.',
      stepsTotal: 3,
      stepsDone: 2,
      createdAt: YESTERDAY,
      updatedAt: NOW,
      revision: 1, constraints: { maxPrice: 2000 }, question: '¿USD o ARS?',
      steps: [
        { key: 's1', title: 'Normalizar especificaciones', status: 'done', detail: '16 GB RAM · 256 GB SSD' },
        { key: 's2', title: 'Consultar tiendas de ejemplo', status: 'done', detail: '2 ofertas encontradas' },
        { key: 's3', title: 'Confirmar moneda con el usuario', status: 'pending', detail: '¿USD o ARS?' },
      ],
      result: null, events: [{ type: 'asked', text: '¿USD o ARS?', at: NOW }],
    },
  ],
  work: [
    {
      id: 'enc-2',
      area: 'work',
      kind: 'compare_prices',
      status: 'running',
      title: 'Relevar proveedor demo para equipamiento',
      note: 'Comparando garantías y plazos de entrega.',
      goal: 'Relevar opciones de equipamiento.',
      stepsTotal: 3,
      stepsDone: 1,
      createdAt: YESTERDAY,
      updatedAt: NOW,
      revision: 1, constraints: { maxPrice: 2500 }, question: null,
      steps: [
        { key: 's1', title: 'Reunir requisitos', status: 'done' },
        { key: 's2', title: 'Consultar catálogo', status: 'running' },
        { key: 's3', title: 'Generar informe', status: 'pending' },
      ],
      events: [], result: null,
    },
  ],
};

export const FINANZAS_OVERVIEW = {
  month: '2026-12',
  cutoff_date: '2026-12-21',
  settings: {
    usd_rate: 1200,
    usd_rate_source: 'manual',
    usd_rate_updated_at: NOW,
    default_currency: 'ARS',
    hide_zero_accounts: false,
  },
  kpis: {
    available_ars: 840000,
    available_usd: 1250,
    mp_reserve_ars: 220000,
    income_month_ars: 1500000,
    expense_month_ars: 330000,
    card_spend_month_ars: 185000,
    net_month_ars: 1170000,
    investments_total_ars: 5040000,
    investments_total_usd: 4200,
    gross_worth_ars: 7565000,
    gross_worth_usd: 6304,
    debt_total_ars: 185000,
    debt_total_usd: 154,
    net_worth_ars: 7380000,
    net_worth_usd: 6150,
    installments_next_3m_ars: 90000,
  },
  debt_breakdown: {
    cards_ars: 185000,
    cards_usd: 0,
    loans_ars: 0,
    total_ars: 185000,
    by_card: [{ card_id: 1, name: 'Tarjeta Demo Visa', amount_ars: 185000, amount_usd: 0 }],
  },
  pending_summary: {
    count: 0,
    expense_ars: 0,
    income_ars: 0,
    month_count: 0,
    month_expense_ars: 0,
    month_income_ars: 0,
    future_count: 0,
    future_expense_ars: 0,
    items: [],
  },
  personal_summary: {
    rent_confirmed_month_ars: 0,
    rent_confirmed_count: 0,
    partner_split: {
      enabled: false,
      fee_pct: 0,
      share_pct: 50,
      fee_label: null,
      tx_count: 0,
      gross_received_ars: 0,
      fee_deducted_ars: 0,
      distributable_ars: 0,
      user_share_ars: 0,
      partner_share_ars: 0,
    },
    mp_reserve: {
      mode: 'disabled',
      amount_ars: 0,
      account_id: null,
      include_in_available: false,
      include_in_net_worth: false,
      double_count_prevented: false,
      label: 'Sin reserva',
    },
    savings_target: {
      min_ars: 400000,
      max_ars: 800000,
      current_net_ars: 1170000,
      status: 'above',
      gap_to_min_ars: 0,
      gap_to_max_ars: 0,
    },
  },
  history: [
    { month: '2026-10', income_ars: 1400000, expense_ars: 240000, net_ars: 1160000, card_ars: 120000, investments_ars: 4600000 },
    { month: '2026-11', income_ars: 1450000, expense_ars: 275000, net_ars: 1175000, card_ars: 140000, investments_ars: 4800000 },
    { month: '2026-12', income_ars: 1500000, expense_ars: 330000, net_ars: 1170000, card_ars: 185000, investments_ars: 5040000 },
  ],
  portfolio_breakdown: { by_platform: [], by_type: [], total_ars: 5040000, total_usd: 4200 },
  categories: [
    { category: 'Supermercado', total_ars: 180000, pct: 54.5, count: 6 },
    { category: 'Transporte', total_ars: 65000, pct: 19.7, count: 4 },
    { category: 'Servicios', total_ars: 85000, pct: 25.8, count: 3 },
  ],
  installment_projection: [
    { month: '2027-01', total_ars: 30000, total_usd: 0, count: 1, items: [] },
    { month: '2027-02', total_ars: 30000, total_usd: 0, count: 1, items: [] },
    { month: '2027-03', total_ars: 30000, total_usd: 0, count: 1, items: [] },
  ],
  duplicate_alerts: [],
  accounts: [
    { id: 1, name: 'Banco Demo ARS', kind: 'bank', currency: 'ARS', balance: 620000, platform: 'Banco Demo', updated_at: NOW },
    { id: 2, name: 'Billetera Demo', kind: 'wallet', currency: 'ARS', balance: 220000, platform: 'Billetera', updated_at: NOW },
    { id: 3, name: 'Caja USD Demo', kind: 'bank', currency: 'USD', balance: 1250, platform: 'Banco Demo', updated_at: NOW },
  ],
  cards: [
    {
      id: 1,
      name: 'Tarjeta Demo Visa',
      institution: 'Banco Demo',
      network: 'Visa',
      last4: '1234',
      closing_day: 24,
      due_day: 5,
      limit_ars: 1200000,
      limit_usd: 1000,
      payment_account_id: 1,
      active: true,
      month_spend_ars: 185000,
      month_spend_usd: 0,
      pending_installments_ars: 90000,
    },
  ],
  recent_transactions: [
    { id: 1, occurred_at: '2026-12-20', kind: 'expense', description: 'Supermercado Demo Central', merchant: 'Mercado Demo', category: 'Supermercado', amount: 64500, currency: 'ARS', account_id: 1, account_name: 'Banco Demo ARS', status: 'confirmed' },
    { id: 2, occurred_at: '2026-12-18', kind: 'expense', description: 'Recarga transporte', merchant: null, category: 'Transporte', amount: 18000, currency: 'ARS', account_id: 2, account_name: 'Billetera Demo', status: 'confirmed' },
    { id: 3, occurred_at: '2026-12-05', kind: 'income', description: 'Ingreso mensual demo', merchant: null, category: 'Ingresos', amount: 1500000, currency: 'ARS', account_id: 1, account_name: 'Banco Demo ARS', status: 'reconciled' },
  ],
  recurring_rules: [
    { id: 1, title: 'Internet Fibra Demo', category: 'Servicios', amount: 42000, currency: 'ARS', day_of_month: 10, active: true },
  ],
  positions: [
    { id: 1, symbol: 'SPY', name: 'ETF Demo S&P', asset_type: 'etf', platform: 'Broker Demo', quantity: 5, avg_cost: 510, current_price: 580, currency: 'USD', market_value_usd: 2900, market_value_ars: 3480000, pnl_usd: 350, pnl_pct: 13.7 },
    { id: 2, symbol: 'USDC', name: 'Stablecoin Demo', asset_type: 'crypto', platform: 'Exchange Demo', quantity: 1300, avg_cost: 1, current_price: 1, currency: 'USD', market_value_usd: 1300, market_value_ars: 1560000, pnl_usd: 0, pnl_pct: 0 },
  ],
  budgets: [],
};

export const FINANZAS_INSIGHTS = {
  month: '2026-12',
  usd_rate: 1200,
  savings_rate_pct: 78,
  alerts: [
    { id: 'a1', severity: 'warn', title: 'Suba en Supermercado', detail: '+20% respecto al mes anterior en datos de ejemplo.' },
  ],
  detected_subscriptions: [
    { title: 'Servicio Streaming Demo', amount: 12000, currency: 'ARS', frequency: 'mensual', occurrences: 3 },
  ],
  subscriptions_monthly_ars: 12000,
  subscriptions_monthly_usd: 10,
  subscriptions_annual_ars: 144000,
  subscriptions_annual_usd: 120,
  suggested_rules: [],
  top_merchants: [{ merchant: 'Mercado Demo', total_ars: 180000, count: 6 }],
  consolidated_positions: [],
  portfolio_by_type: [
    { asset_type: 'etf', label: 'ETF', ars: 3480000, usd: 2900, pct: 69 },
    { asset_type: 'crypto', label: 'Stable', ars: 1560000, usd: 1300, pct: 31 },
  ],
};

const COMPRAS_PRODUCTS = [
  {
    id: 1,
    name: 'Café molido demo',
    category: 'Almacén',
    size_value: 500,
    size_unit: 'g',
    weighted: false,
    store_lock: null,
    brand_lock: false,
    frequency: 2,
    last_seen: NOW,
    notes: null,
    brand: 'Marca A',
    family: 'cafe',
    ean: '779000000001',
    unit_label: 'u',
    stock_qty: 1,
    stock_target: 1,
    list_qty: 1,
    prices: {
      norte: { id: 1, product_id: 1, store_code: 'norte', price: 8200, observed_at: NOW, source: 'manual', stale: false },
      sur: { id: 2, product_id: 1, store_code: 'sur', price: 7950, observed_at: NOW, source: 'manual', stale: false },
    },
    unitPrices: { norte: 16400, sur: 15900 },
    ticket: null,
  },
  {
    id: 2,
    name: 'Leche entera demo',
    category: 'Lácteos',
    size_value: 1000,
    size_unit: 'ml',
    weighted: false,
    store_lock: null,
    brand_lock: false,
    frequency: 4,
    last_seen: NOW,
    notes: null,
    brand: 'Marca B',
    family: 'leche',
    ean: '779000000002',
    unit_label: 'u',
    stock_qty: 0,
    stock_target: 2,
    list_qty: 2,
    prices: {
      norte: { id: 3, product_id: 2, store_code: 'norte', price: 1800, observed_at: NOW, source: 'manual', stale: false },
      sur: { id: 4, product_id: 2, store_code: 'sur', price: 1950, observed_at: NOW, source: 'manual', stale: false },
    },
    unitPrices: { norte: 1800, sur: 1950 },
    ticket: null,
  },
  {
    id: 3,
    name: 'Tomates redondos',
    category: 'Verdulería',
    size_value: null,
    size_unit: null,
    weighted: true,
    store_lock: null,
    brand_lock: false,
    frequency: 3,
    last_seen: NOW,
    notes: null,
    brand: null,
    family: 'tomate',
    ean: null,
    unit_label: 'kg',
    stock_qty: 0,
    stock_target: 1,
    list_qty: 1.5,
    prices: {
      norte: { id: 5, product_id: 3, store_code: 'norte', price: 2900, observed_at: NOW, source: 'manual', stale: false },
      sur: { id: 6, product_id: 3, store_code: 'sur', price: 2500, observed_at: NOW, source: 'manual', stale: false },
    },
    unitPrices: { norte: 2900, sur: 2500 },
    ticket: null,
  },
];

export const COMPRAS_OVERVIEW = {
  readOnly: false,
  settings: {},
  summary: {
    products: 3,
    listItems: 3,
    tickets: 1,
    ticketsTotal: 24500,
    stores: 2,
    staleCount: 0,
  },
  stores: [
    { code: 'norte', name: 'Mercado Norte Demo', priority: 1, active: true, min_order: 0, shipping: 0 },
    { code: 'sur', name: 'Almacén Sur Demo', priority: 2, active: true, min_order: 0, shipping: 0 },
  ],
  categories: [
    { category: 'Almacén', count: 1 },
    { category: 'Lácteos', count: 1 },
    { category: 'Verdulería', count: 1 },
  ],
  list: {
    items: [
      {
        id: 101,
        product_id: 1,
        qty: 1,
        checked: false,
        note: null,
        store_override: null,
        product: COMPRAS_PRODUCTS[0],
        assigned: { store: 'sur', unitPrice: 7950, packs: 1, packPrice: 7950, amount: 7950, covers: 1, source: 'manual', stale: false },
        missingPrice: false,
        replaces: null,
      },
      {
        id: 102,
        product_id: 2,
        qty: 2,
        checked: false,
        note: null,
        store_override: null,
        product: COMPRAS_PRODUCTS[1],
        assigned: { store: 'norte', unitPrice: 1800, packs: 2, packPrice: 1800, amount: 3600, covers: 2, source: 'manual', stale: false },
        missingPrice: false,
        replaces: null,
      },
      {
        id: 103,
        product_id: 3,
        qty: 1.5,
        checked: true,
        note: null,
        store_override: null,
        product: COMPRAS_PRODUCTS[2],
        assigned: { store: 'sur', unitPrice: 2500, packs: null, packPrice: null, amount: 3750, covers: null, source: 'manual', stale: false },
        missingPrice: false,
        replaces: null,
      },
    ],
    staleCount: 0,
    missingCount: 0,
    comparison: {
      best: { key: 'mix', label: 'Mejor combinación', stores: ['sur', 'norte'], feasible: true, unavailable: [], byStore: { sur: 7950, norte: 3600 }, products: 2, shipping: 0, total: 11550, warnings: [] },
      baseline: { key: 'norte', label: 'Mercado Norte Demo', stores: ['norte'], feasible: true, unavailable: [], byStore: { norte: 11800 }, products: 2, shipping: 0, total: 11800, warnings: [] },
      savingVsCoto: 250,
      scenarios: [
        { key: 'mix', label: 'Mejor combinación', stores: ['sur', 'norte'], feasible: true, unavailable: [], byStore: { sur: 7950, norte: 3600 }, products: 2, shipping: 0, total: 11550, warnings: [] },
        { key: 'norte', label: 'Mercado Norte Demo', stores: ['norte'], feasible: true, unavailable: [], byStore: { norte: 11800 }, products: 2, shipping: 0, total: 11800, warnings: [] },
      ],
      missing: [],
    },
    budget: null,
  },
  catalog: {
    total: 3,
    filtered: 3,
    items: COMPRAS_PRODUCTS,
  },
  tickets: [
    { id: 301, store_code: 'norte', date: '2026-12-19', subtotal: 24500, discount: 0, shipping: 0, total: 24500, lines_total: 24500, verified: true, source: 'manual', imported_at: NOW, lines_count: 5, diff: 0 },
  ],
};

export const WEEKLY_REVIEW = {
  period: { since: '2026-12-14T00:00:00.000Z', until: NOW, days: 7 },
  lastReviewedAt: YESTERDAY,
  summary: { doneThisWeek: 4, createdThisWeek: 5, overdue: 1, stalled: 1, needsReview: 1, unassigned: 1 },
  overdueItems: [ITEMS[0]],
  needsReviewItems: [ITEMS[2]],
  stalledItems: [ITEMS[4]],
  unassignedItems: [ITEMS[2]],
  doneItems: [],
  projectHealth: PROJECTS.map((p) => ({
    id: p.id,
    name: p.name,
    slug: p.slug,
    scope: p.scope,
    openTasks: p.counts.openTasks,
    knowledge: p.counts.knowledge,
    doneThisWeek: 2,
    staleDays: 1,
  })),
};

export const SYSTEM_STATUS = {
  at: NOW,
  uptimeSec: 86420,
  cpuPercent: 4.2,
  rssBytes: 128 * 1024 * 1024,
  disk: { total: 40 * 1024 ** 3, free: 24 * 1024 ** 3 },
  dbBytes: 18 * 1024 * 1024,
  queue: true,
  telegram: true,
  google: [
    { scope: 'personal', services: ['calendar', 'gmail'], calendarWrite: false, gmailWrite: false },
  ],
  backups: { count: 7, latest: YESTERDAY, bytes: 12 * 1024 * 1024, retentionDays: 14 },
  ai: [
    { operation: 'classify', model: 'demo-flash', calls: 12, errors: 0, input: 4200, output: 680, unknown: 0, usd: 0.0042 },
  ],
  aiTasks: {
    today: { tasks: 5, resolved: 5, failed: 0, attempts: 5, retries: 0, usd: 0.0021, unknownCost: 0, p50Ms: 640, p95Ms: 1120 },
    month: { tasks: 42, resolved: 40, failed: 2, attempts: 45, retries: 3, usd: 0.031, unknownCost: 0, p50Ms: 710, p95Ms: 1480 },
    causes: [{ model: 'demo-flash', cause: 'timeout', attempts: 2 }],
    ratings: [{ model: 'demo-flash', up: 8, down: 1 }],
  },
  aiBudget: { limitUsd: 5, spent: 0.031, uncertain: 0, held: 0, refused: false },
  jobs: [{ name: 'daily-backup', state: 'completed', at: YESTERDAY }],
  briefs: [{ kind: 'slot', at: NOW, state: 'sent', attempts: 1 }],
  reminders: { pending: 2, sent: 14, failed: 0 },
};

export function createApiHandler(options = { authenticated: true }) {
  return (method, urlStr) => {
    const url = new URL(urlStr, 'http://127.0.0.1');
    const path = url.pathname.replace(/^\/api/, '');
    const scope = url.searchParams.get('scope') || 'all';
    const filterScope = (arr) => (scope === 'all' || !scope ? arr : arr.filter((x) => (x.scope ?? x.area) === scope));

    if (path === '/auth/status') {
      return {
        status: 200,
        body: { authenticated: options.authenticated, mode: 'token', email: options.authenticated ? 'demo@silo.local' : null },
      };
    }

    if (!options.authenticated) {
      return { status: 401, body: { error: 'No autorizado' } };
    }

    if (path === '/overview') {
      const scoped = filterScope(ITEMS);
      const tasks = scoped.filter((i) => i.kind === 'task' || i.kind === 'reminder');
      return {
        status: 200,
        body: {
          now: NOW,
          scope,
          mutedUntil: null,
          stats: {
            openTasks: tasks.filter((t) => t.status === 'open').length,
            doneToday: 1,
            needsReview: scoped.filter((i) => i.status === 'needs_review').length,
            totalActive: scoped.length,
          },
          dueItems: tasks.filter((t) => t.due_at),
          projects: filterScope(PROJECTS),
          unassignedCounts: { openTasks: 1, knowledge: 0, totalActive: 1 },
        },
      };
    }

    if (path === '/projects') {
      return {
        status: 200,
        body: {
          projects: filterScope(PROJECTS),
          unassignedCounts: { openTasks: 1, knowledge: 0, totalActive: 1 },
        },
      };
    }

    if (path === '/items') {
      const view = url.searchParams.get('view') || '';
      const status = url.searchParams.get('status') || '';
      const kinds = (url.searchParams.get('kinds') || '').split(',').filter(Boolean);
      const projectId = url.searchParams.get('projectId') || '';
      let list = filterScope(ITEMS);
      if (view === 'revisar' || status === 'needs_review') list = list.filter((i) => i.status === 'needs_review');
      else if (status === 'done') list = [];
      else if (view === 'tareas') list = list.filter((i) => (i.kind === 'task' || i.kind === 'reminder') && i.status === 'open');
      else if (view === 'biblioteca') list = list.filter((i) => ['note', 'doc', 'idea'].includes(i.kind));
      if (kinds.length) list = list.filter((i) => kinds.includes(i.kind));
      if (projectId === 'none') list = list.filter((i) => !i.project_id);
      else if (projectId) list = list.filter((i) => i.project_id === projectId);
      return { status: 200, body: { items: list, total: list.length, hasMore: false, nextOffset: null } };
    }

    if (path.startsWith('/items/')) {
      const rest = path.slice('/items/'.length);
      if (rest.endsWith('/related')) return { status: 200, body: { related: [] } };
      const item = ITEMS.find((i) => i.id === rest) ?? ITEMS[0];
      return {
        status: 200,
        body: { item, attachments: [], related: [], gcalUrl: null },
      };
    }

    if (path === '/facets') {
      return {
        status: 200,
        body: {
          tags: [
            { value: 'infra', count: 2 },
            { value: 'viaje', count: 2 },
            { value: 'arquitectura', count: 1 },
            { value: 'auditoria-ui', count: 1 },
            { value: 'responsive-check', count: 1 },
          ],
          people: [{ value: 'Equipo Demo', count: 1 }, { value: 'Ana Demo', count: 1 }],
        },
      };
    }

    if (path === '/search') {
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const matched = filterScope(ITEMS).filter((i) => `${i.title} ${i.summary ?? ''}`.toLowerCase().includes(q));
      return { status: 200, body: { items: matched, mode: 'hybrid' } };
    }

    if (path === '/graph') {
      const scoped = filterScope(ITEMS);
      return {
        status: 200,
        body: {
          nodes: scoped.map((i) => ({
            id: i.id,
            title: i.title,
            kind: i.kind,
            scope: i.scope,
            status: i.status,
            projectId: i.project_id,
            degree: 1,
          })),
          edges: scoped.length >= 2 ? [{ source: scoped[0].id, target: scoped[1].id, kind: 'semantic', weight: 0.75 }] : [],
          projects: filterScope(PROJECTS),
        },
      };
    }

    if (path === '/encargos' || path.startsWith('/encargos/')) {
      if (!['personal', 'work'].includes(scope)) return { status: 400, body: { error: 'Ámbito inválido' } };
      if (path === '/encargos') return { status: 200, body: { items: ENCARGOS[scope] } };
      const item = ENCARGOS[scope].find((e) => e.id === path.split('/')[2]);
      return item ? { status: 200, body: { item } } : { status: 404, body: { error: 'No encontrado' } };
    }
    if (path === '/compras/stock') return { status: 200, body: { items: [] } };

    if (path === '/review/weekly') return { status: 200, body: WEEKLY_REVIEW };
    if (path === '/finanzas') return { status: 200, body: FINANZAS_OVERVIEW };
    if (path === '/finanzas/insights') return { status: 200, body: FINANZAS_INSIGHTS };
    if (path === '/compras') return { status: 200, body: COMPRAS_OVERVIEW };
    if (path === '/compras/families') return { status: 200, body: [{ id: 1, name: 'Café' }, { id: 2, name: 'Leche' }] };
    if (path.startsWith('/compras/tickets/')) {
      return {
        status: 200,
        body: {
          ticket: {
            id: 301,
            store_code: 'norte',
            store_name: 'Mercado Norte Demo',
            date: '2026-12-19',
            total: 24500,
            items: [{ name: 'Café molido demo', qty: 1, unit_price: 8200, total: 8200 }],
          },
        },
      };
    }

    if (path === '/system') return { status: 200, body: SYSTEM_STATUS };
    if (path === '/google/status' || path === '/google/accounts') {
      return {
        status: 200,
        body: {
          enabled: true,
          configured: true,
          accounts: [
            { id: 'g-1', email: 'demo@silo.local', scope: 'personal', services: ['calendar', 'gmail'], calendarWrite: false, gmailWrite: false },
          ],
        },
      };
    }
    if (path === '/google/check') {
      return {
        status: 200,
        body: {
          services: [
            { service: 'calendar', ok: true, detail: 'Lectura activa' },
            { service: 'gmail', ok: true, detail: 'Lectura activa' },
          ],
        },
      };
    }
    if (path === '/briefs') {
      return {
        status: 200,
        body: {
          prefs: {
            times: ['08:30', '19:30'],
            channel: 'both',
            area: 'all',
            weekdays: true,
            exclude: true,
            before: true,
          },
          feed: [{ at: NOW, text: 'Resumen matinal de ejemplo sin datos reales.' }],
        },
      };
    }
    if (path === '/workspace') return { status: 200, body: { rows: [], warnings: [] } };
    if (path === '/google/calendar/upcoming') return { status: 200, body: { events: [], accounts: [] } };
    if (path === '/google/gmail/recent') return { status: 200, body: { messages: [], accounts: [] } };
    if (path === '/conversation') return { status: 200, body: { available: true, enabled: false, style: 'normal', turns: [] } };

    if (method === 'POST') return { status: 200, body: { ok: true } };
    return { status: 200, body: {} };
  };
}
