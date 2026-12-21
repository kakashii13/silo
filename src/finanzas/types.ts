export type FinanzasAccountKind = 'bank' | 'wallet' | 'cash' | 'broker' | 'exchange';
export type FinanzasTxKind = 'expense' | 'income' | 'transfer' | 'card_payment' | 'investment';
export type FinanzasTxStatus = 'confirmed' | 'pending' | 'reconciled';
export type FinanzasSourceType = 'manual' | 'csv' | 'card_statement' | 'compras_ticket';
export type FinanzasPlatform = 'Balanz' | 'Bull Market' | 'Binance' | 'Otro';
export type FinanzasAssetType = 'cedear' | 'bono' | 'fci' | 'accion' | 'cripto' | 'usd' | 'plazo_fijo' | 'otro';

export interface FinanzasPartnerSplitConfig {
  enabled: boolean;
  fee_pct: number;
  share_pct: number;
  fee_label?: string | null;
}

export interface FinanzasMpReserveConfig {
  mode: 'disabled' | 'manual' | 'account';
  amount_ars: number;
  account_id: number | null;
  include_in_available: boolean;
  include_in_net_worth: boolean;
  label?: string | null;
}

export interface FinanzasSettings {
  usd_rate: number;
  monthly_income_goal: number;
  savings_goal: number;
  savings_goal_min?: number;
  savings_goal_max?: number;
  rent_confirmed_only?: boolean;
  partner_split?: FinanzasPartnerSplitConfig;
  mp_reserve?: FinanzasMpReserveConfig;
  [key: string]: unknown;
}

export interface NormalizedFinanzasSettings extends FinanzasSettings {
  savings_goal_min: number;
  savings_goal_max: number;
  rent_confirmed_only: boolean;
  partner_split: FinanzasPartnerSplitConfig;
  mp_reserve: FinanzasMpReserveConfig;
}

export interface FinanzasAccount {
  id: number;
  name: string;
  institution: string;
  kind: FinanzasAccountKind;
  currency: string;
  initial_balance: number;
  active: boolean;
  notes: string | null;
  created_at: string;
}

export interface FinanzasAccountWithBalance extends FinanzasAccount {
  balance: number;
  balance_ars: number;
}

export interface FinanzasCard {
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
  created_at: string;
}

export interface FinanzasCardSummary extends FinanzasCard {
  month_spend_ars: number;
  month_spend_usd: number;
  pending_installments_ars: number;
}

export interface FinanzasTransaction {
  id: number;
  kind: FinanzasTxKind;
  occurred_at: string; // YYYY-MM-DD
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
  source_type: FinanzasSourceType;
  source_ref: string | null;
  notes: string | null;
  rent_confirmed?: boolean;
  partner_split_applied?: boolean;
  partner_split_fee_pct?: number | null;
  partner_split_share_pct?: number | null;
  created_at: string;
}

export interface FinanzasRecurringRule {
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
}

export interface FinanzasPosition {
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
}

export interface FinanzasPositionView extends FinanzasPosition {
  market_value: number;
  cost_basis: number;
  pnl: number;
  pnl_pct: number | null;
  market_value_ars: number;
  market_value_usd: number;
}

export interface FinanzasBudget {
  id: number;
  category: string;
  limit_ars: number;
  active: boolean;
}

export interface FinanzasCategoryBreakdown {
  category: string;
  spent_ars: number;
  budget_ars: number | null;
  pct: number | null;
  over_budget: boolean;
}

export interface FinanzasInstallmentProjection {
  month: string; // YYYY-MM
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
}

export interface FinanzasDuplicateAlert {
  tx_a_id: number;
  tx_b_id: number;
  occurred_at_a: string;
  occurred_at_b: string;
  amount: number;
  currency: string;
  description_a: string;
  description_b: string;
  reason: string;
}

export interface FinanzasCategoryRule {
  id: number;
  pattern: string;
  category: string;
  kind: FinanzasTxKind | null;
  priority: number;
  active: boolean;
  created_at: string;
}

export interface CreateCategoryRuleInput {
  pattern: string;
  category: string;
  kind?: FinanzasTxKind | null;
  priority?: number;
  active?: boolean;
}

export type UpdateCategoryRuleInput = Partial<CreateCategoryRuleInput>;

export interface BulkUpdateTransactionsPatch {
  category?: string;
  kind?: FinanzasTxKind;
  status?: FinanzasTxStatus;
}

export interface ProjectInstallmentsResult {
  groups: number;
  created: number;
  skipped: number;
}

export interface FinanzasHistoryPoint {
  month: string;
  income_ars: number;
  expense_ars: number;
  card_spend_ars: number;
  net_ars: number;
}

export interface FinanzasPortfolioSlice {
  key: string;
  label: string;
  usd: number;
  ars: number;
  pct: number;
}

export interface FinanzasPortfolioBreakdown {
  by_platform: FinanzasPortfolioSlice[];
  by_asset_type: FinanzasPortfolioSlice[];
}

export interface FinanzasDebtBreakdown {
  card_unpaid_month_ars: number;
  future_installments_ars: number;
  overdraft_ars: number;
}

export interface FinanzasPendingSummary {
  count: number;
  month_count: number;
  month_expense_ars: number;
  month_income_ars: number;
  future_count: number;
  future_expense_ars: number;
  items: FinanzasTransaction[];
}

export interface FinanzasPartnerSplitSummary {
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
}

export interface FinanzasMpReserveSummary {
  mode: 'disabled' | 'manual' | 'account';
  amount_ars: number;
  account_id: number | null;
  include_in_available: boolean;
  include_in_net_worth: boolean;
  double_count_prevented: boolean;
  label: string;
}

export interface FinanzasSavingsTargetSummary {
  min_ars: number;
  max_ars: number;
  current_net_ars: number;
  status: 'below' | 'on_target' | 'above';
  gap_to_min_ars: number;
  gap_to_max_ars: number;
}

export interface FinanzasPersonalSummary {
  rent_confirmed_month_ars: number;
  rent_confirmed_count: number;
  partner_split: FinanzasPartnerSplitSummary;
  mp_reserve: FinanzasMpReserveSummary;
  savings_target: FinanzasSavingsTargetSummary;
}

export interface FinanzasOverview {
  month: string;
  cutoff_date: string;
  settings: NormalizedFinanzasSettings;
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
  accounts: FinanzasAccountWithBalance[];
  cards: FinanzasCardSummary[];
  recent_transactions: FinanzasTransaction[];
  recurring_rules: FinanzasRecurringRule[];
  positions: FinanzasPositionView[];
  budgets: FinanzasBudget[];
}

export interface FinanzasTxFilter {
  month?: string;
  from?: string;
  to?: string;
  kind?: FinanzasTxKind;
  status?: FinanzasTxStatus;
  category?: string;
  accountId?: number;
  cardId?: number;
  q?: string;
  limit?: number;
  offset?: number;
  unlimited?: boolean;
}

export interface FinanzasTxPage {
  transactions: FinanzasTransaction[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface CreateAccountInput {
  name: string;
  institution: string;
  kind: FinanzasAccountKind;
  currency?: string;
  initial_balance?: number;
  active?: boolean;
  notes?: string | null;
}

export type UpdateAccountInput = Partial<CreateAccountInput>;

export interface CreateCardInput {
  name: string;
  institution: string;
  network?: string;
  last4?: string | null;
  closing_day?: number | null;
  due_day?: number | null;
  limit_ars?: number | null;
  limit_usd?: number | null;
  payment_account_id?: number | null;
  active?: boolean;
}

export type UpdateCardInput = Partial<CreateCardInput>;

export interface CreateTransactionInput {
  kind: FinanzasTxKind;
  occurred_at: string;
  description: string;
  merchant?: string | null;
  category?: string;
  amount: number;
  currency?: string;
  account_id?: number | null;
  transfer_account_id?: number | null;
  card_id?: number | null;
  installment_number?: number | null;
  installment_total?: number | null;
  installment_group_id?: string | null;
  generate_installments?: boolean;
  status?: FinanzasTxStatus;
  compras_ticket_id?: number | null;
  source_type?: FinanzasSourceType;
  source_ref?: string | null;
  notes?: string | null;
  rent_confirmed?: boolean;
  partner_split_applied?: boolean;
  partner_split_fee_pct?: number | null;
  partner_split_share_pct?: number | null;
}

export type UpdateTransactionInput = Partial<Omit<CreateTransactionInput, 'generate_installments'>>;

export interface CreateRecurringInput {
  name: string;
  kind?: FinanzasTxKind;
  category?: string;
  amount: number;
  currency?: string;
  day_of_month: number;
  account_id?: number | null;
  card_id?: number | null;
  active?: boolean;
  notes?: string | null;
}

export type UpdateRecurringInput = Partial<CreateRecurringInput>;

export interface CreatePositionInput {
  platform: FinanzasPlatform;
  symbol: string;
  name: string;
  asset_type: FinanzasAssetType;
  quantity: number;
  avg_cost?: number;
  current_price?: number;
  currency?: string;
  notes?: string | null;
}

export type UpdatePositionInput = Partial<CreatePositionInput>;

export interface UpsertBudgetInput {
  category: string;
  limit_ars: number;
  active?: boolean;
}

export interface ParsedImportRow {
  occurred_at: string;
  description: string;
  merchant: string | null;
  category: string;
  amount: number;
  currency: string;
  kind: FinanzasTxKind;
  installment_number: number | null;
  installment_total: number | null;
  source_type: FinanzasSourceType;
  source_ref: string;
  direction?: 'in' | 'out';
  statement_date?: string | null;
}

export interface ImportPreviewItem extends ParsedImportRow {
  duplicate: boolean;
}

export interface ImportCommitResult {
  inserted: number;
  skipped: number;
  reconciled?: number;
  projected?: number;
  transactions: FinanzasTransaction[];
}

export interface SyncComprasCandidate {
  ticket_id: number;
  store_code: string;
  date: string;
  total: number;
  similar_tx_id: number;
  similar_description: string;
  similar_occurred_at: string;
  similar_amount: number;
  reason: string;
}

export interface SyncComprasResult {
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
  candidates?: SyncComprasCandidate[];
  transactions: FinanzasTransaction[];
}

export interface SyncComprasOptions {
  account_id?: number | null;
  card_id?: number | null;
  tickets?: ComprasTicketRow[];
  confirm_links?: Array<{ ticket_id: number; transaction_id: number }>;
  force_import_ticket_ids?: number[];
}

export interface FinanzasDataset {
  settings: Partial<FinanzasSettings>;
  accounts: FinanzasAccount[];
  cards: FinanzasCard[];
  transactions: FinanzasTransaction[];
  recurring_rules: FinanzasRecurringRule[];
  positions: FinanzasPosition[];
  budgets: FinanzasBudget[];
}

export interface ComprasTicketRow {
  id: number;
  store_code: string;
  date: string;
  total: number | null;
  lines_total: number;
}

export interface FinanzasStore {
  getOverview(owner: string, month?: string): Promise<FinanzasOverview>;
  getSettings(owner: string): Promise<FinanzasSettings>;
  putSettings(owner: string, patch: Partial<FinanzasSettings>): Promise<FinanzasSettings>;

  listAccounts(owner: string): Promise<FinanzasAccount[]>;
  createAccount(owner: string, input: CreateAccountInput): Promise<FinanzasAccount>;
  updateAccount(owner: string, id: number, patch: UpdateAccountInput): Promise<FinanzasAccount>;
  deleteAccount(owner: string, id: number): Promise<{ deleted: boolean }>;
  seedDefaults(owner: string): Promise<{ createdAccounts: FinanzasAccount[]; createdCards: FinanzasCard[]; alreadyInitialized: boolean }>;

  listCards(owner: string): Promise<FinanzasCard[]>;
  createCard(owner: string, input: CreateCardInput): Promise<FinanzasCard>;
  updateCard(owner: string, id: number, patch: UpdateCardInput): Promise<FinanzasCard>;
  deleteCard(owner: string, id: number): Promise<{ deleted: boolean }>;

  listTransactions(owner: string, filter?: FinanzasTxFilter): Promise<FinanzasTransaction[]>;
  listTransactionsPage?(owner: string, filter?: FinanzasTxFilter): Promise<FinanzasTxPage>;
  createTransaction(owner: string, input: CreateTransactionInput): Promise<{ transaction: FinanzasTransaction; created: FinanzasTransaction[] }>;
  updateTransaction(owner: string, id: number, patch: UpdateTransactionInput): Promise<FinanzasTransaction>;
  deleteTransaction(owner: string, id: number): Promise<{ deleted: boolean }>;

  previewImport(owner: string, rows: ParsedImportRow[]): Promise<ImportPreviewItem[]>;
  commitImport(
    owner: string,
    rows: ParsedImportRow[],
    defaults?: { account_id?: number | null; card_id?: number | null },
  ): Promise<ImportCommitResult>;

  syncComprasTickets(owner: string, opts?: SyncComprasOptions): Promise<SyncComprasResult>;
  linkComprasTicket?(owner: string, transactionId: number, ticketId: number): Promise<FinanzasTransaction>;

  createRecurring(owner: string, input: CreateRecurringInput): Promise<FinanzasRecurringRule>;
  updateRecurring(owner: string, id: number, patch: UpdateRecurringInput): Promise<FinanzasRecurringRule>;
  deleteRecurring(owner: string, id: number): Promise<{ deleted: boolean }>;

  createPosition(owner: string, input: CreatePositionInput): Promise<FinanzasPosition>;
  listPositions(owner: string): Promise<FinanzasPosition[]>;
  updatePosition(owner: string, id: number, patch: UpdatePositionInput): Promise<FinanzasPosition>;
  upsertPositions(owner: string, positions: CreatePositionInput[]): Promise<{ inserted: number; updated: number; positions: FinanzasPosition[] }>;
  deletePosition(owner: string, id: number): Promise<{ deleted: boolean }>;

  upsertBudget(owner: string, input: UpsertBudgetInput): Promise<FinanzasBudget>;
  deleteBudget(owner: string, id: number): Promise<{ deleted: boolean }>;

  projectInstallments(owner: string): Promise<ProjectInstallmentsResult>;
  bulkUpdateTransactions(owner: string, ids: number[], patch: BulkUpdateTransactionsPatch): Promise<{ updated: number }>;

  listRules(owner: string): Promise<FinanzasCategoryRule[]>;
  createRule(owner: string, input: CreateCategoryRuleInput): Promise<FinanzasCategoryRule>;
  updateRule(owner: string, id: number, patch: UpdateCategoryRuleInput): Promise<FinanzasCategoryRule>;
  deleteRule(owner: string, id: number): Promise<{ deleted: boolean }>;
  applyRulesToExisting(owner: string, opts?: { onlyUncategorized?: boolean }): Promise<{ updated: number; checked: number }>;
}
