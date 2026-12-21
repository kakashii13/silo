// Lógica financiera pura: KPIs, balances, cuotas futuras, duplicados, conversión ARS/USD e importadores.
import { createHash, randomUUID } from 'node:crypto';
import type {
  ComprasTicketRow,
  CreateTransactionInput,
  FinanzasAccountWithBalance,
  FinanzasCardSummary,
  FinanzasCategoryBreakdown,
  FinanzasCategoryRule,
  FinanzasDataset,
  FinanzasDebtBreakdown,
  FinanzasDuplicateAlert,
  FinanzasHistoryPoint,
  FinanzasInstallmentProjection,
  FinanzasMpReserveConfig,
  FinanzasOverview,
  FinanzasPartnerSplitConfig,
  FinanzasPendingSummary,
  FinanzasPersonalSummary,
  FinanzasPortfolioBreakdown,
  FinanzasPortfolioSlice,
  FinanzasPositionView,
  FinanzasSettings,
  FinanzasSourceType,
  FinanzasTransaction,
  FinanzasTxKind,
  NormalizedFinanzasSettings,
  ParsedImportRow,
} from './types.js';

export const DEFAULT_PARTNER_SPLIT_CONFIG: FinanzasPartnerSplitConfig = {
  enabled: false,
  fee_pct: 10,
  share_pct: 50,
  fee_label: null,
};

export const DEFAULT_MP_RESERVE_CONFIG: FinanzasMpReserveConfig = {
  mode: 'disabled',
  amount_ars: 0,
  account_id: null,
  include_in_available: false,
  include_in_net_worth: true,
  label: 'Reserva MP Me',
};

export const DEFAULT_FINANZAS_SETTINGS: NormalizedFinanzasSettings = {
  usd_rate: 1200,
  monthly_income_goal: 0,
  savings_goal: 0,
  savings_goal_min: 0,
  savings_goal_max: 0,
  rent_confirmed_only: true,
  partner_split: DEFAULT_PARTNER_SPLIT_CONFIG,
  mp_reserve: DEFAULT_MP_RESERVE_CONFIG,
};

function clampPct(val: unknown, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return round2(Math.min(100, Math.max(0, n)));
}

export function normalizeFinanzasSettings(raw: Partial<FinanzasSettings> | undefined): NormalizedFinanzasSettings {
  const usdRate = Number(raw?.usd_rate);
  const monthlyGoal = Number(raw?.monthly_income_goal);
  const savingsGoal = Number(raw?.savings_goal);
  const savingsMinRaw = raw?.savings_goal_min !== undefined ? Number(raw.savings_goal_min) : DEFAULT_FINANZAS_SETTINGS.savings_goal_min;
  const savingsMaxRaw = raw?.savings_goal_max !== undefined ? Number(raw.savings_goal_max) : DEFAULT_FINANZAS_SETTINGS.savings_goal_max;
  const savings_goal_min = Number.isFinite(savingsMinRaw) && savingsMinRaw >= 0 ? round2(savingsMinRaw) : DEFAULT_FINANZAS_SETTINGS.savings_goal_min;
  const savings_goal_max_base = Number.isFinite(savingsMaxRaw) && savingsMaxRaw >= 0 ? round2(savingsMaxRaw) : DEFAULT_FINANZAS_SETTINGS.savings_goal_max;
  const savings_goal_max = Math.max(savings_goal_min, savings_goal_max_base);

  const rawPartner = raw?.partner_split;
  const partner_split: FinanzasPartnerSplitConfig = {
    enabled: Boolean(rawPartner?.enabled),
    fee_pct: clampPct(rawPartner?.fee_pct, DEFAULT_PARTNER_SPLIT_CONFIG.fee_pct),
    share_pct: clampPct(rawPartner?.share_pct, DEFAULT_PARTNER_SPLIT_CONFIG.share_pct),
    fee_label: typeof rawPartner?.fee_label === 'string' && rawPartner.fee_label.trim() ? rawPartner.fee_label.trim().slice(0, 80) : null,
  };

  const rawMp = raw?.mp_reserve;
  const mpMode = rawMp?.mode === 'manual' || rawMp?.mode === 'account' || rawMp?.mode === 'disabled' ? rawMp.mode : 'disabled';
  const mpAmt = Number(rawMp?.amount_ars);
  const mpAccId = rawMp?.account_id !== null && rawMp?.account_id !== undefined && Number.isInteger(Number(rawMp.account_id)) && Number(rawMp.account_id) > 0
    ? Number(rawMp.account_id)
    : null;
  const mp_reserve: FinanzasMpReserveConfig = {
    mode: mpMode,
    amount_ars: Number.isFinite(mpAmt) && mpAmt >= 0 ? round2(mpAmt) : 0,
    account_id: mpAccId,
    include_in_available: Boolean(rawMp?.include_in_available ?? false),
    include_in_net_worth: rawMp?.include_in_net_worth === undefined ? true : Boolean(rawMp.include_in_net_worth),
    label: typeof rawMp?.label === 'string' && rawMp.label.trim() ? rawMp.label.trim().slice(0, 80) : 'Reserva MP Me',
  };

  return {
    ...(raw ?? {}),
    usd_rate: Number.isFinite(usdRate) && usdRate > 0 ? usdRate : DEFAULT_FINANZAS_SETTINGS.usd_rate,
    monthly_income_goal: Number.isFinite(monthlyGoal) && monthlyGoal >= 0 ? monthlyGoal : 0,
    savings_goal: Number.isFinite(savingsGoal) && savingsGoal >= 0 ? savingsGoal : 0,
    savings_goal_min,
    savings_goal_max,
    rent_confirmed_only: raw?.rent_confirmed_only === undefined ? true : Boolean(raw.rent_confirmed_only),
    partner_split,
    mp_reserve,
  };
}

/**
 * Calcula reparto configurable entre socios:
 * recibido menos `feePct`% (sin asumir destino de ese porcentaje) y el resto repartido según `sharePct`% (default 50%).
 */
export function calculatePartnerSplit(
  grossArs: number,
  feePct: number = DEFAULT_PARTNER_SPLIT_CONFIG.fee_pct,
  sharePct: number = DEFAULT_PARTNER_SPLIT_CONFIG.share_pct,
): {
  gross_received_ars: number;
  fee_deducted_ars: number;
  distributable_ars: number;
  user_share_ars: number;
  partner_share_ars: number;
} {
  const safeGross = Number.isFinite(grossArs) && grossArs > 0 ? round2(grossArs) : 0;
  const safeFee = clampPct(feePct, DEFAULT_PARTNER_SPLIT_CONFIG.fee_pct);
  const safeShare = clampPct(sharePct, DEFAULT_PARTNER_SPLIT_CONFIG.share_pct);
  const fee_deducted_ars = round2(safeGross * (safeFee / 100));
  const distributable_ars = round2(safeGross - fee_deducted_ars);
  const user_share_ars = round2(distributable_ars * (safeShare / 100));
  const partner_share_ars = round2(distributable_ars - user_share_ars);
  return {
    gross_received_ars: safeGross,
    fee_deducted_ars,
    distributable_ars,
    user_share_ars,
    partner_share_ars,
  };
}

/** Devuelve el último día del mes YYYY-MM en formato YYYY-MM-DD (corte histórico). */
export function monthEndIso(month: string): string {
  const parts = /^(\d{4})-(\d{2})$/.exec(month);
  if (!parts) return `${month}-31`;
  const year = Number(parts[1]);
  const mon = Number(parts[2]);
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return `${year}-${String(mon).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

export function isUsdCurrency(currency: string): boolean {
  const c = currency.trim().toUpperCase();
  return c === 'USD' || c === 'USDT' || c === 'USDC' || c === 'DAI' || c === 'U$S' || c === 'US$';
}

export function toArs(amount: number, currency: string, usdRate: number): number {
  if (!Number.isFinite(amount)) return 0;
  return isUsdCurrency(currency) ? round2(amount * usdRate) : round2(amount);
}

export function toUsd(amount: number, currency: string, usdRate: number): number {
  if (!Number.isFinite(amount)) return 0;
  if (isUsdCurrency(currency)) return round2(amount);
  return usdRate > 0 ? round2(amount / usdRate) : 0;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function monthKey(dateStr: string): string {
  return dateStr.slice(0, 7);
}

export function currentMonthIso(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/** Suma `months` meses a una fecha YYYY-MM-DD preservando día (ajustado al fin del mes destino). */
export function addMonthsIso(dateStr: string, months: number): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!parts) return dateStr;
  const year = Number(parts[1]);
  const monthIdx = Number(parts[2]) - 1 + months;
  const day = Number(parts[3]);
  const targetYear = year + Math.floor(monthIdx / 12);
  const targetMonth = ((monthIdx % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDay);
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function addMonthsToMonth(month: string, offset: number): string {
  return addMonthsIso(`${month}-01`, offset).slice(0, 7);
}

/**
 * Si `installment_total > 1` y `generate_installments` es true, genera todas las cuotas
 * desde `installment_number` (default 1) hasta `installment_total` con el mismo `installment_group_id`.
 */
export function expandInstallments(
  input: CreateTransactionInput,
  groupIdFactory: () => string = () => randomUUID(),
): Array<Omit<CreateTransactionInput, 'generate_installments'>> {
  const { generate_installments, ...base } = input;
  const total = base.installment_total ?? null;
  if (!total || total <= 1 || !generate_installments) {
    return [{ ...base, installment_number: base.installment_number ?? (total ? 1 : null), installment_total: total }];
  }
  const start = Math.max(1, base.installment_number ?? 1);
  const groupId = base.installment_group_id || groupIdFactory();
  const out: Array<Omit<CreateTransactionInput, 'generate_installments'>> = [];
  for (let n = start; n <= total; n++) {
    const offset = n - start;
    out.push({
      ...base,
      occurred_at: addMonthsIso(base.occurred_at, offset),
      installment_number: n,
      installment_total: total,
      installment_group_id: groupId,
      status: offset === 0 ? (base.status ?? 'confirmed') : 'pending',
    });
  }
  return out;
}

/** Normaliza descripción quitando sufijos de cuota tipo "09/12". */
export function stripInstallmentTag(text: string): string {
  return text
    .replace(/\b(?:cuota\s*)?\d{1,2}\s*\/\s*\d{1,2}\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Genera un `installment_group_id` determinístico para agrupar y reconciliar cuotas. */
export function makeInstallmentGroupId(opts: {
  cardId?: number | null;
  description: string;
  merchant?: string | null;
  amount: number;
  currency: string;
  installmentTotal: number;
}): string {
  const baseLabel = stripInstallmentTag(opts.merchant || opts.description).toLowerCase();
  const payload = [
    'inst',
    opts.cardId ?? 'nocard',
    baseLabel,
    round2(opts.amount).toFixed(2),
    opts.currency.trim().toUpperCase(),
    opts.installmentTotal,
  ].join('|');
  return `inst:${createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 20)}`;
}

/**
 * Genera las filas futuras pendientes (n = installment_number + 1 .. installment_total)
 * a partir de una fila de cuota importada.
 * Usa `statement_date` (cierre del resumen) como fecha base si está presente,
 * para no confundir la fecha original de compra con el mes de liquidación.
 */
export function buildFutureInstallmentRows(
  row: ParsedImportRow,
  groupId: string,
): Array<ParsedImportRow & { installment_group_id: string; status: 'pending' }> {
  const current = row.installment_number;
  const total = row.installment_total;
  if (!current || !total || total <= 1 || current >= total) return [];

  const baseDate = row.statement_date && /^\d{4}-\d{2}-\d{2}$/.test(row.statement_date)
    ? row.statement_date
    : row.occurred_at;
  const baseDesc = stripInstallmentTag(row.description);
  const padWidth = total >= 10 ? 2 : 1;
  const out: Array<ParsedImportRow & { installment_group_id: string; status: 'pending' }> = [];

  for (let n = current + 1; n <= total; n++) {
    const offset = n - current;
    const tag = `${String(n).padStart(padWidth, '0')}/${String(total).padStart(padWidth, '0')}`;
    out.push({
      ...row,
      occurred_at: addMonthsIso(baseDate, offset),
      description: `${baseDesc} ${tag}`.trim(),
      installment_number: n,
      installment_total: total,
      installment_group_id: groupId,
      status: 'pending',
      source_ref: `${row.source_ref}:future:${n}/${total}`,
    });
  }
  return out;
}

/**
 * Aplica reglas activas de categorización (ordenadas por `priority ASC, id ASC`)
 * haciendo match case-insensitive por substring sobre `description` o `merchant`.
 */
export function applyCategoryRulesToRow<
  T extends { description: string; merchant?: string | null; category: string; kind: FinanzasTxKind },
>(row: T, rules: FinanzasCategoryRule[]): T {
  const activeRules = [...rules]
    .filter((r) => r.active && r.pattern.trim().length > 0)
    .sort((a, b) => a.priority - b.priority || a.id - b.id);
  if (activeRules.length === 0) return row;

  const desc = row.description.toLowerCase();
  const merch = (row.merchant ?? '').toLowerCase();

  for (const rule of activeRules) {
    const pat = rule.pattern.trim().toLowerCase();
    if (desc.includes(pat) || (merch && merch.includes(pat))) {
      return {
        ...row,
        category: rule.category,
        ...(rule.kind ? { kind: rule.kind } : {}),
      };
    }
  }
  return row;
}

const ASSET_TYPE_LABELS: Record<string, string> = {
  cedear: 'CEDEARs',
  accion: 'Acciones',
  cripto: 'Cripto',
  fci: 'FCI',
  bono: 'Bonos',
  usd: 'USD',
  plazo_fijo: 'Plazo fijo',
  otro: 'Otros',
};

export function dateDiffDays(a: string, b: string): number {
  const da = Date.parse(`${a}T00:00:00Z`);
  const db = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(da) || !Number.isFinite(db)) return 999;
  return Math.abs(Math.round((da - db) / 86_400_000));
}

/** Detecta posibles gastos duplicados (mismo monto, moneda y fecha dentro de ±2 días, sin ser cuotas distintas). */
export function findPossibleDuplicates(transactions: FinanzasTransaction[]): FinanzasDuplicateAlert[] {
  const alerts: FinanzasDuplicateAlert[] = [];
  const expenses = transactions.filter((t) => t.kind === 'expense');
  for (let i = 0; i < expenses.length; i++) {
    const a = expenses[i]!;
    for (let j = i + 1; j < expenses.length; j++) {
      const b = expenses[j]!;
      if (a.currency.toUpperCase() !== b.currency.toUpperCase()) continue;
      if (Math.abs(a.amount - b.amount) > 0.01) continue;
      if (a.installment_group_id && a.installment_group_id === b.installment_group_id) continue;
      const days = dateDiffDays(a.occurred_at, b.occurred_at);
      if (days <= 2) {
        alerts.push({
          tx_a_id: a.id,
          tx_b_id: b.id,
          occurred_at_a: a.occurred_at,
          occurred_at_b: b.occurred_at,
          amount: a.amount,
          currency: a.currency,
          description_a: a.description,
          description_b: b.description,
          reason: days === 0 ? 'Mismo monto y fecha' : `Mismo monto con ${days} día(s) de diferencia`,
        });
      }
    }
  }
  return alerts.slice(0, 20);
}

/** Busca un gasto ya existente de monto/fecha similar a un ticket de compras. */
export function findSimilarExpenseForTicket(
  ticket: ComprasTicketRow,
  existingTransactions: FinanzasTransaction[],
): FinanzasTransaction | null {
  const total = ticket.total ?? ticket.lines_total;
  if (!Number.isFinite(total) || total <= 0) return null;
  for (const tx of existingTransactions) {
    if (tx.kind !== 'expense') continue;
    if (tx.compras_ticket_id === ticket.id) continue;
    if (isUsdCurrency(tx.currency)) continue;
    const days = dateDiffDays(tx.occurred_at, ticket.date);
    if (days > 3) continue;
    const diff = Math.abs(tx.amount - total);
    if (diff <= Math.max(50, total * 0.02)) return tx;
  }
  return null;
}

export function buildFinanzasOverview(dataset: FinanzasDataset, monthInput?: string, now: Date = new Date()): FinanzasOverview {
  const settings = normalizeFinanzasSettings(dataset.settings);
  const usdRate = settings.usd_rate;
  const month = monthInput && /^\d{4}-\d{2}$/.test(monthInput) ? monthInput : currentMonthIso(now);
  const cutoff_date = monthEndIso(month);

  // Separación estricta: movimientos efectivos (confirmed/reconciled) vs pendientes (pending),
  // aplicando corte histórico (occurred_at <= cutoff_date) para saldos y métricas del mes seleccionado.
  const isEffective = (tx: FinanzasTransaction) => tx.status !== 'pending';
  const effectiveUpToCutoff = dataset.transactions.filter((tx) => isEffective(tx) && tx.occurred_at <= cutoff_date);
  const pendingAll = dataset.transactions.filter((tx) => tx.status === 'pending');

  // Calcular saldo por cuenta al corte histórico (solo movimientos confirmados/conciliados hasta cutoff_date)
  const balanceDelta = new Map<number, number>();
  for (const tx of effectiveUpToCutoff) {
    if (tx.kind === 'income' && tx.account_id) {
      balanceDelta.set(tx.account_id, (balanceDelta.get(tx.account_id) ?? 0) + tx.amount);
    } else if (tx.kind === 'card_payment' && tx.account_id) {
      balanceDelta.set(tx.account_id, (balanceDelta.get(tx.account_id) ?? 0) - tx.amount);
    } else if ((tx.kind === 'expense' || tx.kind === 'investment') && tx.account_id && !tx.card_id) {
      balanceDelta.set(tx.account_id, (balanceDelta.get(tx.account_id) ?? 0) - tx.amount);
    } else if (tx.kind === 'transfer') {
      if (tx.account_id) balanceDelta.set(tx.account_id, (balanceDelta.get(tx.account_id) ?? 0) - tx.amount);
      if (tx.transfer_account_id) balanceDelta.set(tx.transfer_account_id, (balanceDelta.get(tx.transfer_account_id) ?? 0) + tx.amount);
    }
  }

  const accounts: FinanzasAccountWithBalance[] = dataset.accounts.map((a) => {
    const balance = round2(a.initial_balance + (balanceDelta.get(a.id) ?? 0));
    const balance_ars = toArs(balance, a.currency, usdRate);
    return { ...a, balance, balance_ars };
  });

  const activeAccounts = accounts.filter((a) => a.active);
  const rawAccountsArs = round2(activeAccounts.reduce((acc, a) => acc + a.balance_ars, 0));

  // Reserva MP Me flexible sin doble conteo
  const mpCfg = settings.mp_reserve;
  let mp_reserve_ars = 0;
  let double_count_prevented = false;
  let linkedReserveAccount: FinanzasAccountWithBalance | undefined;
  let available_ars = rawAccountsArs;

  if (mpCfg.mode === 'account' && mpCfg.account_id !== null) {
    linkedReserveAccount = activeAccounts.find((a) => a.id === mpCfg.account_id);
    if (linkedReserveAccount) {
      mp_reserve_ars = round2(linkedReserveAccount.balance_ars);
      double_count_prevented = true;
      // Ya está incluida en rawAccountsArs: solo se descuenta si el usuario elige no contarla en disponible
      if (!mpCfg.include_in_available) {
        available_ars = round2(rawAccountsArs - mp_reserve_ars);
      }
    }
  } else if (mpCfg.mode === 'manual') {
    mp_reserve_ars = round2(mpCfg.amount_ars);
    if (mpCfg.include_in_available) {
      available_ars = round2(rawAccountsArs + mp_reserve_ars);
    }
  }
  const available_usd = usdRate > 0 ? round2(available_ars / usdRate) : 0;

  // Movimientos confirmados/conciliados del mes seleccionado (pendientes separados)
  const monthAllTxs = dataset.transactions.filter((t) => monthKey(t.occurred_at) === month);
  const monthTxs = effectiveUpToCutoff.filter((t) => monthKey(t.occurred_at) === month);
  const monthPendingTxs = pendingAll.filter((t) => monthKey(t.occurred_at) === month);
  const futurePendingTxs = pendingAll.filter((t) => t.occurred_at > cutoff_date);

  const pending_summary: FinanzasPendingSummary = {
    count: pendingAll.length,
    month_count: monthPendingTxs.length,
    month_expense_ars: round2(
      monthPendingTxs.filter((t) => t.kind === 'expense').reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
    ),
    month_income_ars: round2(
      monthPendingTxs.filter((t) => t.kind === 'income').reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
    ),
    future_count: futurePendingTxs.length,
    future_expense_ars: round2(
      futurePendingTxs.filter((t) => t.kind === 'expense').reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
    ),
    items: [...monthPendingTxs, ...pendingAll.filter((t) => monthKey(t.occurred_at) !== month)]
      .sort((a, b) => (a.occurred_at === b.occurred_at ? b.id - a.id : a.occurred_at.localeCompare(b.occurred_at)))
      .slice(0, 50),
  };

  // Ingresos y gastos reales del mes (solo efectivos): EXCLUYE transfer, card_payment y pending
  const income_month_ars = round2(
    monthTxs.filter((t) => t.kind === 'income').reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
  );
  const expense_month_ars = round2(
    monthTxs.filter((t) => t.kind === 'expense').reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
  );
  const card_spend_month_ars = round2(
    monthTxs
      .filter((t) => t.kind === 'expense' && t.card_id !== null)
      .reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
  );
  const card_payments_month_ars = round2(
    monthTxs
      .filter((t) => t.kind === 'card_payment')
      .reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
  );
  const net_month_ars = round2(income_month_ars - expense_month_ars);

  // Desglose por categoría vs presupuestos (solo efectivos)
  const spentByCategory = new Map<string, number>();
  for (const tx of monthTxs) {
    if (tx.kind !== 'expense') continue;
    const cat = tx.category || 'Otros';
    spentByCategory.set(cat, round2((spentByCategory.get(cat) ?? 0) + toArs(tx.amount, tx.currency, usdRate)));
  }
  const budgetByCategory = new Map<string, number>();
  for (const b of dataset.budgets) {
    if (b.active) budgetByCategory.set(b.category, b.limit_ars);
  }
  const allCats = new Set([...spentByCategory.keys(), ...budgetByCategory.keys()]);
  const categories: FinanzasCategoryBreakdown[] = [...allCats]
    .map((category) => {
      const spent_ars = spentByCategory.get(category) ?? 0;
      const budget_ars = budgetByCategory.has(category) ? (budgetByCategory.get(category) ?? null) : null;
      const pct = budget_ars && budget_ars > 0 ? round2((spent_ars / budget_ars) * 100) : null;
      return {
        category,
        spent_ars,
        budget_ars,
        pct,
        over_budget: budget_ars !== null && spent_ars > budget_ars,
      };
    })
    .sort((a, b) => b.spent_ars - a.spent_ars || (b.budget_ars ?? 0) - (a.budget_ars ?? 0));

  // Proyección de cuotas próximos 3 meses (M+1, M+2, M+3) — incluye cuotas pendientes proyectadas
  const projectionMonths = Array.from({ length: 60 }, (_, i) => addMonthsToMonth(month, i + 1));
  const installment_projection: FinanzasInstallmentProjection[] = projectionMonths.map((m) => {
    const items = dataset.transactions
      .filter((t) => t.kind === 'expense' && t.installment_total !== null && t.installment_total > 1 && monthKey(t.occurred_at) === m)
      .map((t) => ({
        id: t.id,
        card_id: t.card_id,
        description: t.description,
        installment_number: t.installment_number,
        installment_total: t.installment_total,
        amount: t.amount,
        currency: t.currency,
        occurred_at: t.occurred_at,
      }));
    const total_ars = round2(items.reduce((acc, i) => acc + toArs(i.amount, i.currency, usdRate), 0));
    const total_usd = round2(items.reduce((acc, i) => acc + toUsd(i.amount, i.currency, usdRate), 0));
    return { month: m, total_ars, total_usd, count: items.length, items };
  });
  const installments_next_3m_ars = round2(installment_projection.slice(0, 3).reduce((acc, p) => acc + p.total_ars, 0));

  // Tarjetas con resumen del mes (solo efectivos) y cuotas futuras pendientes
  const cards: FinanzasCardSummary[] = dataset.cards.map((c) => {
    const cardMonth = monthTxs.filter((t) => t.card_id === c.id && t.kind === 'expense');
    const month_spend_ars = round2(cardMonth.filter((t) => !isUsdCurrency(t.currency)).reduce((acc, t) => acc + t.amount, 0));
    const month_spend_usd = round2(cardMonth.filter((t) => isUsdCurrency(t.currency)).reduce((acc, t) => acc + t.amount, 0));
    const futureInstallments = dataset.transactions.filter(
      (t) =>
        t.card_id === c.id &&
        t.kind === 'expense' &&
        t.installment_total !== null &&
        t.installment_total > 1 &&
        monthKey(t.occurred_at) > month,
    );
    const pending_installments_ars = round2(futureInstallments.reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0));
    return { ...c, month_spend_ars, month_spend_usd, pending_installments_ars };
  });

  // Posiciones de inversión
  const positions: FinanzasPositionView[] = dataset.positions.map((p) => {
    const market_value = round2(p.quantity * p.current_price);
    const cost_basis = round2(p.quantity * p.avg_cost);
    const pnl = round2(market_value - cost_basis);
    const pnl_pct = cost_basis > 0 ? round2((pnl / cost_basis) * 100) : null;
    const market_value_ars = toArs(market_value, p.currency, usdRate);
    const market_value_usd = toUsd(market_value, p.currency, usdRate);
    return { ...p, market_value, cost_basis, pnl, pnl_pct, market_value_ars, market_value_usd };
  });

  const investments_total_ars = round2(positions.reduce((acc, p) => acc + p.market_value_ars, 0));
  const investments_total_usd = usdRate > 0 ? round2(investments_total_ars / usdRate) : 0;

  // Patrimonio bruto vs neto y deuda (identidad contable: net_worth = gross_worth - debt_total)
  const positiveAccountsArs = round2(
    activeAccounts.filter((a) => a.balance_ars > 0).reduce((acc, a) => acc + a.balance_ars, 0),
  );
  const overdraft_ars = round2(
    activeAccounts.filter((a) => a.balance_ars < 0).reduce((acc, a) => acc + Math.abs(a.balance_ars), 0),
  );
  const manualReserveWorthArs = mpCfg.mode === 'manual' && mpCfg.include_in_net_worth ? mp_reserve_ars : 0;
  const excludedAccountReserveWorthArs =
    mpCfg.mode === 'account' && !mpCfg.include_in_net_worth && linkedReserveAccount && linkedReserveAccount.balance_ars > 0
      ? round2(linkedReserveAccount.balance_ars)
      : 0;
  const gross_worth_ars = round2(positiveAccountsArs - excludedAccountReserveWorthArs + manualReserveWorthArs + investments_total_ars);
  const gross_worth_usd = usdRate > 0 ? round2(gross_worth_ars / usdRate) : 0;

  const future_installments_ars = round2(
    dataset.transactions
      .filter((t) => t.kind === 'expense' && t.installment_total !== null && t.installment_total > 1 && monthKey(t.occurred_at) > month)
      .reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
  );
  const card_unpaid_month_ars = round2(Math.max(0, card_spend_month_ars - card_payments_month_ars));
  const debt_breakdown: FinanzasDebtBreakdown = {
    card_unpaid_month_ars,
    future_installments_ars,
    overdraft_ars,
  };
  const debt_total_ars = round2(card_unpaid_month_ars + future_installments_ars + overdraft_ars);
  const debt_total_usd = usdRate > 0 ? round2(debt_total_ars / usdRate) : 0;
  const net_worth_ars = round2(gross_worth_ars - debt_total_ars);
  const net_worth_usd = usdRate > 0 ? round2(net_worth_ars / usdRate) : 0;

  // Ajustes personales del mes (sin reclasificación automática)
  const confirmedRentTxs = monthTxs.filter((t) => t.kind === 'expense' && t.rent_confirmed === true);
  const rent_confirmed_month_ars = round2(
    confirmedRentTxs.reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
  );

  const partnerSplitTxs = monthTxs.filter((t) => t.partner_split_applied === true);
  let psGross = 0;
  let psFee = 0;
  let psDist = 0;
  let psUser = 0;
  let psPartner = 0;
  for (const tx of partnerSplitTxs) {
    const gross = toArs(tx.amount, tx.currency, usdRate);
    const feePct = tx.partner_split_fee_pct ?? settings.partner_split.fee_pct;
    const sharePct = tx.partner_split_share_pct ?? settings.partner_split.share_pct;
    const calc = calculatePartnerSplit(gross, feePct, sharePct);
    psGross = round2(psGross + calc.gross_received_ars);
    psFee = round2(psFee + calc.fee_deducted_ars);
    psDist = round2(psDist + calc.distributable_ars);
    psUser = round2(psUser + calc.user_share_ars);
    psPartner = round2(psPartner + calc.partner_share_ars);
  }

  const minGoal = settings.savings_goal_min;
  const maxGoal = settings.savings_goal_max;
  const savingsStatus: 'below' | 'on_target' | 'above' =
    net_month_ars < minGoal ? 'below' : net_month_ars <= maxGoal ? 'on_target' : 'above';

  const personal_summary: FinanzasPersonalSummary = {
    rent_confirmed_month_ars,
    rent_confirmed_count: confirmedRentTxs.length,
    partner_split: {
      enabled: settings.partner_split.enabled,
      fee_pct: settings.partner_split.fee_pct,
      share_pct: settings.partner_split.share_pct,
      fee_label: settings.partner_split.fee_label ?? null,
      tx_count: partnerSplitTxs.length,
      gross_received_ars: psGross,
      fee_deducted_ars: psFee,
      distributable_ars: psDist,
      user_share_ars: psUser,
      partner_share_ars: psPartner,
    },
    mp_reserve: {
      mode: mpCfg.mode,
      amount_ars: mp_reserve_ars,
      account_id: mpCfg.account_id,
      include_in_available: mpCfg.include_in_available,
      include_in_net_worth: mpCfg.include_in_net_worth,
      double_count_prevented,
      label: mpCfg.label || 'Reserva MP Me',
    },
    savings_target: {
      min_ars: minGoal,
      max_ars: maxGoal,
      current_net_ars: net_month_ars,
      status: savingsStatus,
      gap_to_min_ars: round2(Math.max(0, minGoal - net_month_ars)),
      gap_to_max_ars: round2(Math.max(0, maxGoal - net_month_ars)),
    },
  };

  // Historial de últimos 6 meses terminando en `month` (solo efectivos)
  const history: FinanzasHistoryPoint[] = [];
  for (let offset = -5; offset <= 0; offset++) {
    const m = addMonthsToMonth(month, offset);
    const txs = effectiveUpToCutoff.filter((t) => monthKey(t.occurred_at) === m);
    const income_ars = round2(txs.filter((t) => t.kind === 'income').reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0));
    const expense_ars = round2(txs.filter((t) => t.kind === 'expense').reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0));
    const card_spend_ars = round2(
      txs.filter((t) => t.kind === 'expense' && t.card_id !== null).reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
    );
    history.push({
      month: m,
      income_ars,
      expense_ars,
      card_spend_ars,
      net_ars: round2(income_ars - expense_ars),
    });
  }

  // Composición de inversiones por plataforma y por tipo de activo
  const buildSlices = (keyFn: (p: FinanzasPositionView) => string, labelFn: (k: string) => string): FinanzasPortfolioSlice[] => {
    const accMap = new Map<string, { ars: number; usd: number }>();
    for (const p of positions) {
      const k = keyFn(p);
      const cur = accMap.get(k) ?? { ars: 0, usd: 0 };
      cur.ars = round2(cur.ars + p.market_value_ars);
      cur.usd = round2(cur.usd + p.market_value_usd);
      accMap.set(k, cur);
    }
    const totalArs = round2([...accMap.values()].reduce((acc, v) => acc + v.ars, 0));
    return [...accMap.entries()]
      .map(([key, v]) => ({
        key,
        label: labelFn(key),
        ars: v.ars,
        usd: v.usd,
        pct: totalArs > 0 ? round2((v.ars / totalArs) * 100) : 0,
      }))
      .sort((a, b) => b.ars - a.ars);
  };

  const portfolio_breakdown: FinanzasPortfolioBreakdown = {
    by_platform: buildSlices((p) => p.platform, (k) => k),
    by_asset_type: buildSlices((p) => p.asset_type, (k) => ASSET_TYPE_LABELS[k] ?? k),
  };

  // Alertas de posibles duplicados en el mes (incluye todos los del mes para detectarlos)
  const duplicate_alerts = findPossibleDuplicates(monthAllTxs);

  const recent_transactions = [...effectiveUpToCutoff]
    .sort((a, b) => (a.occurred_at === b.occurred_at ? b.id - a.id : b.occurred_at.localeCompare(a.occurred_at)))
    .slice(0, 50);

  return {
    month,
    cutoff_date,
    settings,
    kpis: {
      available_ars,
      available_usd,
      mp_reserve_ars,
      income_month_ars,
      expense_month_ars,
      card_spend_month_ars,
      net_month_ars,
      investments_total_ars,
      investments_total_usd,
      gross_worth_ars,
      gross_worth_usd,
      debt_total_ars,
      debt_total_usd,
      net_worth_ars,
      net_worth_usd,
      installments_next_3m_ars,
    },
    debt_breakdown,
    pending_summary,
    personal_summary,
    history,
    portfolio_breakdown,
    categories,
    installment_projection,
    duplicate_alerts,
    accounts,
    cards,
    recent_transactions,
    recurring_rules: dataset.recurring_rules,
    positions,
    budgets: dataset.budgets,
  };
}

// ---------------------------------------------------------------------------
// Helpers de parseo e importación idempotente (CSV y texto ICBC)
// ---------------------------------------------------------------------------

export function makeSourceRef(sourceType: FinanzasSourceType, parts: Array<string | number | null | undefined>): string {
  const payload = [sourceType, ...parts.map((p) => String(p ?? '').trim().toLowerCase())].join('|');
  return `${sourceType}:${createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 24)}`;
}

/** Parsea importes en formato argentino (`12.345,67` o `-1234.56` o `$ 1.500,00`). */
export function parseMoney(raw: string): number | null {
  let s = raw.trim().replace(/\s+/g, '').replace(/(ARS|USD|USDT|U\$S|US\$|\$)/gi, '');
  if (!s) return null;
  const neg = s.startsWith('-') || s.startsWith('(');
  s = s.replace(/[()+\-]/g, '');
  if (!s) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      // 12.345,67
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      // 12,345.67
      s = s.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    const decimals = s.length - lastComma - 1;
    s = decimals === 3 ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (lastDot > -1) {
    const decimals = s.length - lastDot - 1;
    if (decimals === 3) s = s.replace(/\./g, '');
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/** Normaliza fecha (`DD/MM/YYYY`, `DD-MM-YY`, `YYYY-MM-DD`) a `YYYY-MM-DD`. */
export function parseDateToIso(raw: string): string | null {
  const s = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/.exec(s);
  if (dmy) {
    const day = dmy[1]!.padStart(2, '0');
    const mon = dmy[2]!.padStart(2, '0');
    let year = dmy[3]!;
    if (year.length === 2) year = Number(year) >= 70 ? `19${year}` : `20${year}`;
    return `${year}-${mon}-${day}`;
  }
  return null;
}

function detectDelimiter(header: string): string {
  const semicolons = (header.match(/;/g) ?? []).length;
  const tabs = (header.match(/\t/g) ?? []).length;
  const commas = (header.match(/,/g) ?? []).length;
  if (tabs >= semicolons && tabs >= commas && tabs > 0) return '\t';
  if (semicolons >= commas && semicolons > 0) return ';';
  return ',';
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function guessCategory(description: string): string {
  const d = description.toLowerCase();
  if (/coto|dia|carrefour|jumbo|disco|vea|supermercado|chango/.test(d)) return 'Supermercado';
  if (/ypf|shell|axion|uber|cabify|sube|peaje|nafta|estacion/.test(d)) return 'Transporte';
  if (/netflix|spotify|youtube|disney|prime|hbo|max|google|apple|openai|claude/.test(d)) return 'Suscripciones';
  if (/edesur|edenor|metrogas|aysa|fibertel|personal|movistar|claro|telecom|internet|expensas|alquiler/.test(d)) return 'Servicios';
  if (/farmacity|farmacia|osde|swiss|galeno|medico|salud/.test(d)) return 'Salud';
  if (/mercado\s*libre|mercadolibre|fravega|garbarino|dexter/.test(d)) return 'Compras';
  if (/rappi|pedidosya|restaurant|cafe|starbucks|bar|pizza|burger|mcdonald/.test(d)) return 'Restaurantes';
  if (/sueldo|haberes|salario|honorarios|transferencia recibida|reintegro/.test(d)) return 'Ingresos';
  return 'Otros';
}

export function parseInstallmentTag(text: string): { number: number; total: number } | null {
  const m = /\b(?:cuota\s*)?(\d{1,2})\s*\/\s*(\d{1,2})\b/i.exec(text);
  if (!m) return null;
  const number = Number(m[1]);
  const total = Number(m[2]);
  if (!Number.isInteger(number) || !Number.isInteger(total) || number < 1 || total < 2 || number > total || total > 60) {
    return null;
  }
  return { number, total };
}

/**
 * Parsea CSV genérico / Mercado Pago / banco argentino.
 * Reconoce columnas comunes por cabecera (`fecha`, `descripcion/concepto/detalle/comercio`, `monto/importe`, `moneda`, `tipo`, `categoria`).
 */
export function parseFinanzasCsv(content: string): ParsedImportRow[] {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const delimiter = detectDelimiter(lines[0]!);
  const headers = splitCsvLine(lines[0]!, delimiter).map((h) =>
    h
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, ''),
  );

  const findCol = (patterns: RegExp[]) => headers.findIndex((h) => patterns.some((re) => re.test(h)));
  const dateIdx = findCol([/fecha/, /date/, /release_date/]);
  const descIdx = findCol([/descrip/, /concepto/, /detalle/, /comercio/, /transaction_type/, /titulo/, /title/]);
  const amountIdx = findCol([/monto/, /importe/, /amount/, /transaction_net_amount/, /total/, /valor/]);
  const currencyIdx = findCol([/moneda/, /currency/]);
  const kindIdx = findCol([/^tipo$/, /kind/, /movimiento/]);
  const catIdx = findCol([/categ/]);
  const refIdx = findCol([/referencia/, /source_id/, /reference_id/, /^id$/]);

  if (dateIdx < 0 || amountIdx < 0) {
    throw new Error('El CSV debe incluir al menos columnas de fecha y monto/importe');
  }

  const out: ParsedImportRow[] = [];
  const occurrenceSeen = new Map<string, number>();

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]!, delimiter);
    const occurred_at = parseDateToIso(cols[dateIdx] ?? '');
    const rawAmount = parseMoney(cols[amountIdx] ?? '');
    if (!occurred_at || rawAmount === null || rawAmount === 0) continue;

    const description = (descIdx >= 0 ? cols[descIdx] : '') || 'Movimiento importado';
    const currencyRaw = (currencyIdx >= 0 ? cols[currencyIdx] : '')?.toUpperCase() || 'ARS';
    const currency = isUsdCurrency(currencyRaw) ? (currencyRaw === 'USDT' ? 'USDT' : 'USD') : 'ARS';

    const rawKind = (kindIdx >= 0 ? cols[kindIdx] : '')?.toLowerCase() || '';
    let kind: FinanzasTxKind;
    if (/transfer/.test(rawKind) || /transferencia entre cuentas/.test(description.toLowerCase())) {
      kind = 'transfer';
    } else if (/pago\s*(de\s*)?tarjeta|card_payment|pago resumen/.test(`${rawKind} ${description.toLowerCase()}`)) {
      kind = 'card_payment';
    } else if (/ingreso|income|credito|acreditacion|cobro/.test(rawKind) || (!rawKind && rawAmount > 0 && /sueldo|ingreso|haberes|reintegro/.test(description.toLowerCase()))) {
      kind = 'income';
    } else if (/gasto|expense|debito|compra/.test(rawKind)) {
      kind = 'expense';
    } else {
      kind = rawAmount > 0 && !/compra|pago|deb/i.test(description) ? 'income' : 'expense';
    }

    const amount = round2(Math.abs(rawAmount));
    const installment = parseInstallmentTag(description);
    const category = (catIdx >= 0 && cols[catIdx] ? cols[catIdx] : '') || guessCategory(description);
    const explicitRef = refIdx >= 0 && cols[refIdx] ? cols[refIdx] : null;
    const baseKey = explicitRef
      ? makeSourceRef('csv', [explicitRef])
      : makeSourceRef('csv', [occurred_at, description, amount, currency, kind]);
    const occ = occurrenceSeen.get(baseKey) ?? 0;
    occurrenceSeen.set(baseKey, occ + 1);
    const source_ref = occ === 0 ? baseKey : `${baseKey}:${occ}`;

    out.push({
      occurred_at,
      description,
      merchant: description.slice(0, 80),
      category,
      amount,
      currency,
      kind,
      installment_number: installment?.number ?? null,
      installment_total: installment?.total ?? null,
      source_type: 'csv',
      source_ref,
    });
  }

  return out;
}

/**
 * Parsea texto pegado de resúmenes ICBC (tarjeta o banco).
 * Ejemplos soportados:
 *   12/12/2026 COTO SUC 123 01/03 45.230,50
 *   15/12/26 NETFLIX USD 12,99
 *   2026-12-10 PAGO RESUMEN -350000.00
 */
export function parseIcbcText(content: string): ParsedImportRow[] {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const out: ParsedImportRow[] = [];
  const occurrenceSeen = new Map<string, number>();

  for (const line of lines) {
    // Saltar encabezados y totales
    if (/^(total|saldo|subtotal|fecha|resumen|detalle|limite|pago minimo)/i.test(line)) continue;
    const match = /^(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})\s+(.+?)\s+(?:(USD|U\$S|US\$|ARS|\$)\s*)?(-?[\d.,]+)\s*$/i.exec(line);
    if (!match) continue;
    const occurred_at = parseDateToIso(match[1]!);
    const rawDesc = match[2]!.trim();
    const curToken = (match[3] ?? '').toUpperCase();
    const rawAmount = parseMoney(match[4]!);
    if (!occurred_at || rawAmount === null || rawAmount === 0) continue;

    const currency = isUsdCurrency(curToken) || /\bUSD\b|\bU\$S\b/i.test(rawDesc) ? 'USD' : 'ARS';
    const cleanDesc = rawDesc.replace(/\b(USD|U\$S|US\$)\b/gi, '').replace(/\s+/g, ' ').trim() || rawDesc;
    const installment = parseInstallmentTag(cleanDesc);
    const isCardPayment = /su pago|pago resumen|pago en pesos|pago tarjeta/i.test(cleanDesc);
    const kind: FinanzasTxKind = isCardPayment ? 'card_payment' : rawAmount < 0 ? 'income' : 'expense';
    const amount = round2(Math.abs(rawAmount));

    const baseKey = makeSourceRef('card_statement', [occurred_at, cleanDesc, amount, currency, kind]);
    const occ = occurrenceSeen.get(baseKey) ?? 0;
    occurrenceSeen.set(baseKey, occ + 1);
    const source_ref = occ === 0 ? baseKey : `${baseKey}:${occ}`;

    out.push({
      occurred_at,
      description: cleanDesc,
      merchant: cleanDesc.replace(/\s*\d{1,2}\s*\/\s*\d{1,2}\s*$/, '').trim().slice(0, 80),
      category: isCardPayment ? 'Tarjetas' : guessCategory(cleanDesc),
      amount,
      currency,
      kind,
      installment_number: installment?.number ?? null,
      installment_total: installment?.total ?? null,
      source_type: 'card_statement',
      source_ref,
    });
  }

  return out;
}
