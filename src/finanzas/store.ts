// Implementación PostgreSQL de FinanzasStore sobre el esquema aislado finanzas.*.
// Todas las consultas filtran estrictamente por owner.
import type { Pool } from '../db/pool.js';
import { FinanzasError } from './errors.js';
import {
  applyCategoryRulesToRow,
  buildFinanzasOverview,
  buildFutureInstallmentRows,
  expandInstallments,
  findSimilarExpenseForTicket,
  makeInstallmentGroupId,
  makeSourceRef,
  monthKey,
  normalizeFinanzasSettings,
} from './logic.js';
import type {
  BulkUpdateTransactionsPatch,
  ComprasTicketRow,
  CreateAccountInput,
  CreateCardInput,
  CreateCategoryRuleInput,
  CreatePositionInput,
  CreateRecurringInput,
  CreateTransactionInput,
  FinanzasAccount,
  FinanzasBudget,
  FinanzasCard,
  FinanzasCategoryRule,
  FinanzasDataset,
  FinanzasOverview,
  FinanzasPosition,
  FinanzasRecurringRule,
  FinanzasSettings,
  FinanzasStore,
  FinanzasTransaction,
  FinanzasTxFilter,
  FinanzasTxPage,
  ImportCommitResult,
  ImportPreviewItem,
  ParsedImportRow,
  ProjectInstallmentsResult,
  SyncComprasCandidate,
  SyncComprasOptions,
  SyncComprasResult,
  UpdateAccountInput,
  UpdateCardInput,
  UpdateCategoryRuleInput,
  UpdatePositionInput,
  UpdateRecurringInput,
  UpdateTransactionInput,
  UpsertBudgetInput,
} from './types.js';

function num(v: unknown, fallback = 0): number {
  if (v === null || v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function nullableNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function dateStr(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v ?? '').slice(0, 10);
}

function isoStr(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return String(v ?? '');
}

function mapAccount(r: Record<string, unknown>): FinanzasAccount {
  return {
    id: num(r.id),
    name: String(r.name),
    institution: String(r.institution),
    kind: r.kind as FinanzasAccount['kind'],
    currency: String(r.currency),
    initial_balance: num(r.initial_balance),
    active: Boolean(r.active),
    notes: r.notes === null || r.notes === undefined ? null : String(r.notes),
    created_at: isoStr(r.created_at),
  };
}

function mapCard(r: Record<string, unknown>): FinanzasCard {
  return {
    id: num(r.id),
    name: String(r.name),
    institution: String(r.institution),
    network: String(r.network),
    last4: r.last4 === null || r.last4 === undefined ? null : String(r.last4),
    closing_day: nullableNum(r.closing_day),
    due_day: nullableNum(r.due_day),
    limit_ars: nullableNum(r.limit_ars),
    limit_usd: nullableNum(r.limit_usd),
    payment_account_id: nullableNum(r.payment_account_id),
    active: Boolean(r.active),
    created_at: isoStr(r.created_at),
  };
}

function mapTransaction(r: Record<string, unknown>): FinanzasTransaction {
  return {
    id: num(r.id),
    kind: r.kind as FinanzasTransaction['kind'],
    occurred_at: dateStr(r.occurred_at),
    description: String(r.description),
    merchant: r.merchant === null || r.merchant === undefined ? null : String(r.merchant),
    category: String(r.category),
    amount: num(r.amount),
    currency: String(r.currency),
    account_id: nullableNum(r.account_id),
    transfer_account_id: nullableNum(r.transfer_account_id),
    card_id: nullableNum(r.card_id),
    installment_number: nullableNum(r.installment_number),
    installment_total: nullableNum(r.installment_total),
    installment_group_id: r.installment_group_id === null || r.installment_group_id === undefined ? null : String(r.installment_group_id),
    status: r.status as FinanzasTransaction['status'],
    compras_ticket_id: nullableNum(r.compras_ticket_id),
    source_type: r.source_type as FinanzasTransaction['source_type'],
    source_ref: r.source_ref === null || r.source_ref === undefined ? null : String(r.source_ref),
    notes: r.notes === null || r.notes === undefined ? null : String(r.notes),
    rent_confirmed: Boolean(r.rent_confirmed ?? false),
    partner_split_applied: Boolean(r.partner_split_applied ?? false),
    partner_split_fee_pct: nullableNum(r.partner_split_fee_pct),
    partner_split_share_pct: nullableNum(r.partner_split_share_pct),
    created_at: isoStr(r.created_at),
  };
}

function mapRecurring(r: Record<string, unknown>): FinanzasRecurringRule {
  return {
    id: num(r.id),
    name: String(r.name),
    kind: r.kind as FinanzasRecurringRule['kind'],
    category: String(r.category),
    amount: num(r.amount),
    currency: String(r.currency),
    day_of_month: num(r.day_of_month),
    account_id: nullableNum(r.account_id),
    card_id: nullableNum(r.card_id),
    active: Boolean(r.active),
    notes: r.notes === null || r.notes === undefined ? null : String(r.notes),
  };
}

function mapPosition(r: Record<string, unknown>): FinanzasPosition {
  return {
    id: num(r.id),
    platform: r.platform as FinanzasPosition['platform'],
    symbol: String(r.symbol),
    name: String(r.name),
    asset_type: r.asset_type as FinanzasPosition['asset_type'],
    quantity: num(r.quantity),
    avg_cost: num(r.avg_cost),
    current_price: num(r.current_price),
    currency: String(r.currency),
    updated_at: isoStr(r.updated_at),
    notes: r.notes === null || r.notes === undefined ? null : String(r.notes),
  };
}

function mapBudget(r: Record<string, unknown>): FinanzasBudget {
  return {
    id: num(r.id),
    category: String(r.category),
    limit_ars: num(r.limit_ars),
    active: Boolean(r.active),
  };
}

function mapCategoryRule(r: Record<string, unknown>): FinanzasCategoryRule {
  return {
    id: num(r.id),
    pattern: String(r.pattern),
    category: String(r.category),
    kind: r.kind === null || r.kind === undefined ? null : (r.kind as FinanzasCategoryRule['kind']),
    priority: num(r.priority, 100),
    active: Boolean(r.active),
    created_at: isoStr(r.created_at),
  };
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === '23505';
}

function isPgFkViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === '23503';
}

export class PgFinanzasStore implements FinanzasStore {
  constructor(private readonly pool: Pool) {}

  private async loadDataset(owner: string): Promise<FinanzasDataset> {
    const [settingsRes, accountsRes, cardsRes, txRes, recRes, posRes, budRes] = await Promise.all([
      this.pool.query('SELECT key, value FROM finanzas.settings WHERE owner = $1', [owner]),
      this.pool.query('SELECT * FROM finanzas.accounts WHERE owner = $1 ORDER BY active DESC, kind, id', [owner]),
      this.pool.query('SELECT * FROM finanzas.cards WHERE owner = $1 ORDER BY active DESC, id', [owner]),
      this.pool.query('SELECT * FROM finanzas.transactions WHERE owner = $1 ORDER BY occurred_at DESC, id DESC', [owner]),
      this.pool.query('SELECT * FROM finanzas.recurring_rules WHERE owner = $1 ORDER BY active DESC, day_of_month, id', [owner]),
      this.pool.query('SELECT * FROM finanzas.positions WHERE owner = $1 ORDER BY platform, symbol, id', [owner]),
      this.pool.query('SELECT * FROM finanzas.budgets WHERE owner = $1 ORDER BY category, id', [owner]),
    ]);

    const settings: Record<string, unknown> = {};
    for (const row of settingsRes.rows) settings[String(row.key)] = row.value;

    return {
      settings: settings as Partial<FinanzasSettings>,
      accounts: accountsRes.rows.map(mapAccount),
      cards: cardsRes.rows.map(mapCard),
      transactions: txRes.rows.map(mapTransaction),
      recurring_rules: recRes.rows.map(mapRecurring),
      positions: posRes.rows.map(mapPosition),
      budgets: budRes.rows.map(mapBudget),
    };
  }

  async getOverview(owner: string, month?: string): Promise<FinanzasOverview> {
    const dataset = await this.loadDataset(owner);
    return buildFinanzasOverview(dataset, month);
  }

  async getSettings(owner: string): Promise<FinanzasSettings> {
    const res = await this.pool.query('SELECT key, value FROM finanzas.settings WHERE owner = $1', [owner]);
    const raw: Record<string, unknown> = {};
    for (const row of res.rows) raw[String(row.key)] = row.value;
    return normalizeFinanzasSettings(raw as Partial<FinanzasSettings>);
  }

  async putSettings(owner: string, patch: Partial<FinanzasSettings>): Promise<FinanzasSettings> {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    for (const [key, value] of entries) {
      await this.pool.query(
        `INSERT INTO finanzas.settings (owner, key, value, updated_at)
         VALUES ($1, $2, $3::jsonb, now())
         ON CONFLICT (owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [owner, key, JSON.stringify(value)],
      );
    }
    return this.getSettings(owner);
  }

  async listAccounts(owner: string): Promise<FinanzasAccount[]> {
    const res = await this.pool.query('SELECT * FROM finanzas.accounts WHERE owner = $1 ORDER BY active DESC, kind, id', [owner]);
    return res.rows.map(mapAccount);
  }

  async createAccount(owner: string, input: CreateAccountInput): Promise<FinanzasAccount> {
    const res = await this.pool.query(
      `INSERT INTO finanzas.accounts (owner, name, institution, kind, currency, initial_balance, active, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        owner,
        input.name,
        input.institution,
        input.kind,
        (input.currency ?? 'ARS').toUpperCase(),
        input.initial_balance ?? 0,
        input.active ?? true,
        input.notes ?? null,
      ],
    );
    return mapAccount(res.rows[0]!);
  }

  async updateAccount(owner: string, id: number, patch: UpdateAccountInput): Promise<FinanzasAccount> {
    const fields: string[] = [];
    const values: unknown[] = [owner, id];
    const add = (col: string, val: unknown) => {
      values.push(val);
      fields.push(`${col} = $${values.length}`);
    };
    if (patch.name !== undefined) add('name', patch.name);
    if (patch.institution !== undefined) add('institution', patch.institution);
    if (patch.kind !== undefined) add('kind', patch.kind);
    if (patch.currency !== undefined) add('currency', patch.currency.toUpperCase());
    if (patch.initial_balance !== undefined) add('initial_balance', patch.initial_balance);
    if (patch.active !== undefined) add('active', patch.active);
    if (patch.notes !== undefined) add('notes', patch.notes);
    if (!fields.length) {
      const existing = await this.pool.query('SELECT * FROM finanzas.accounts WHERE owner = $1 AND id = $2', [owner, id]);
      if (!existing.rows[0]) throw new FinanzasError(404, 'Cuenta no encontrada');
      return mapAccount(existing.rows[0]);
    }
    const res = await this.pool.query(
      `UPDATE finanzas.accounts SET ${fields.join(', ')} WHERE owner = $1 AND id = $2 RETURNING *`,
      values,
    );
    if (!res.rows[0]) throw new FinanzasError(404, 'Cuenta no encontrada');
    return mapAccount(res.rows[0]);
  }

  async deleteAccount(owner: string, id: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM finanzas.accounts WHERE owner = $1 AND id = $2', [owner, id]);
    if ((res.rowCount ?? 0) === 0) throw new FinanzasError(404, 'Cuenta no encontrada');
    return { deleted: true };
  }

  async seedDefaults(owner: string): Promise<{ createdAccounts: FinanzasAccount[]; createdCards: FinanzasCard[]; alreadyInitialized: boolean }> {
    const existing = await this.pool.query('SELECT COUNT(*)::int AS cnt FROM finanzas.accounts WHERE owner = $1', [owner]);
    if (num(existing.rows[0]?.cnt) > 0) {
      return { createdAccounts: [], createdCards: [], alreadyInitialized: true };
    }
    const defs: CreateAccountInput[] = [
      { name: 'ICBC Caja de Ahorro ARS', institution: 'ICBC', kind: 'bank', currency: 'ARS', initial_balance: 0 },
      { name: 'Mercado Pago', institution: 'Mercado Pago', kind: 'wallet', currency: 'ARS', initial_balance: 0 },
      { name: 'Balanz', institution: 'Balanz', kind: 'broker', currency: 'ARS', initial_balance: 0 },
      { name: 'Bull Market', institution: 'Bull Market', kind: 'broker', currency: 'ARS', initial_balance: 0 },
      { name: 'Binance', institution: 'Binance', kind: 'exchange', currency: 'USDT', initial_balance: 0 },
    ];
    const createdAccounts: FinanzasAccount[] = [];
    for (const def of defs) createdAccounts.push(await this.createAccount(owner, def));
    const icbc = createdAccounts.find((a) => a.institution === 'ICBC');
    const createdCards: FinanzasCard[] = [
      await this.createCard(owner, {
        name: 'Visa ICBC',
        institution: 'ICBC',
        network: 'Visa',
        payment_account_id: icbc?.id ?? null,
      }),
    ];
    return { createdAccounts, createdCards, alreadyInitialized: false };
  }

  async listCards(owner: string): Promise<FinanzasCard[]> {
    const res = await this.pool.query('SELECT * FROM finanzas.cards WHERE owner = $1 ORDER BY active DESC, id', [owner]);
    return res.rows.map(mapCard);
  }

  async createCard(owner: string, input: CreateCardInput): Promise<FinanzasCard> {
    try {
      const res = await this.pool.query(
        `INSERT INTO finanzas.cards (owner, name, institution, network, last4, closing_day, due_day, limit_ars, limit_usd, payment_account_id, active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING *`,
        [
          owner,
          input.name,
          input.institution,
          input.network ?? 'Visa',
          input.last4 ?? null,
          input.closing_day ?? null,
          input.due_day ?? null,
          input.limit_ars ?? null,
          input.limit_usd ?? null,
          input.payment_account_id ?? null,
          input.active ?? true,
        ],
      );
      return mapCard(res.rows[0]!);
    } catch (err) {
      if (isPgFkViolation(err)) throw new FinanzasError(400, 'La cuenta de pago indicada no existe');
      throw err;
    }
  }

  async updateCard(owner: string, id: number, patch: UpdateCardInput): Promise<FinanzasCard> {
    const fields: string[] = [];
    const values: unknown[] = [owner, id];
    const add = (col: string, val: unknown) => {
      values.push(val);
      fields.push(`${col} = $${values.length}`);
    };
    if (patch.name !== undefined) add('name', patch.name);
    if (patch.institution !== undefined) add('institution', patch.institution);
    if (patch.network !== undefined) add('network', patch.network);
    if (patch.last4 !== undefined) add('last4', patch.last4);
    if (patch.closing_day !== undefined) add('closing_day', patch.closing_day);
    if (patch.due_day !== undefined) add('due_day', patch.due_day);
    if (patch.limit_ars !== undefined) add('limit_ars', patch.limit_ars);
    if (patch.limit_usd !== undefined) add('limit_usd', patch.limit_usd);
    if (patch.payment_account_id !== undefined) add('payment_account_id', patch.payment_account_id);
    if (patch.active !== undefined) add('active', patch.active);
    if (!fields.length) {
      const existing = await this.pool.query('SELECT * FROM finanzas.cards WHERE owner = $1 AND id = $2', [owner, id]);
      if (!existing.rows[0]) throw new FinanzasError(404, 'Tarjeta no encontrada');
      return mapCard(existing.rows[0]);
    }
    try {
      const res = await this.pool.query(
        `UPDATE finanzas.cards SET ${fields.join(', ')} WHERE owner = $1 AND id = $2 RETURNING *`,
        values,
      );
      if (!res.rows[0]) throw new FinanzasError(404, 'Tarjeta no encontrada');
      return mapCard(res.rows[0]);
    } catch (err) {
      if (isPgFkViolation(err)) throw new FinanzasError(400, 'La cuenta de pago indicada no existe');
      throw err;
    }
  }

  async deleteCard(owner: string, id: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM finanzas.cards WHERE owner = $1 AND id = $2', [owner, id]);
    if ((res.rowCount ?? 0) === 0) throw new FinanzasError(404, 'Tarjeta no encontrada');
    return { deleted: true };
  }

  private buildTxWhere(owner: string, filter: FinanzasTxFilter = {}): { conds: string[]; values: unknown[] } {
    const conds: string[] = ['owner = $1'];
    const values: unknown[] = [owner];
    if (filter.month && /^\d{4}-\d{2}$/.test(filter.month)) {
      values.push(`${filter.month}-01`);
      conds.push(`occurred_at >= $${values.length}::date AND occurred_at < ($${values.length}::date + INTERVAL '1 month')`);
    }
    if (filter.from && /^\d{4}-\d{2}-\d{2}$/.test(filter.from)) {
      values.push(filter.from);
      conds.push(`occurred_at >= $${values.length}::date`);
    }
    if (filter.to && /^\d{4}-\d{2}-\d{2}$/.test(filter.to)) {
      values.push(filter.to);
      conds.push(`occurred_at <= $${values.length}::date`);
    }
    if (filter.kind) {
      values.push(filter.kind);
      conds.push(`kind = $${values.length}`);
    }
    if (filter.status) {
      values.push(filter.status);
      conds.push(`status = $${values.length}`);
    }
    if (filter.category) {
      values.push(filter.category);
      conds.push(`category = $${values.length}`);
    }
    if (filter.accountId) {
      values.push(filter.accountId);
      conds.push(`(account_id = $${values.length} OR transfer_account_id = $${values.length})`);
    }
    if (filter.cardId) {
      values.push(filter.cardId);
      conds.push(`card_id = $${values.length}`);
    }
    if (filter.q) {
      values.push(`%${filter.q.trim()}%`);
      conds.push(`(description ILIKE $${values.length} OR COALESCE(merchant, '') ILIKE $${values.length} OR category ILIKE $${values.length})`);
    }
    return { conds, values };
  }

  async listTransactions(owner: string, filter: FinanzasTxFilter = {}): Promise<FinanzasTransaction[]> {
    const { conds, values } = this.buildTxWhere(owner, filter);
    if (filter.unlimited) {
      const res = await this.pool.query(
        `SELECT * FROM finanzas.transactions WHERE ${conds.join(' AND ')} ORDER BY occurred_at DESC, id DESC`,
        values,
      );
      return res.rows.map(mapTransaction);
    }
    const limit = Math.min(500, Math.max(1, filter.limit ?? 200));
    const offset = Math.max(0, filter.offset ?? 0);
    values.push(limit, offset);
    const res = await this.pool.query(
      `SELECT * FROM finanzas.transactions WHERE ${conds.join(' AND ')} ORDER BY occurred_at DESC, id DESC LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return res.rows.map(mapTransaction);
  }

  async listTransactionsPage(owner: string, filter: FinanzasTxFilter = {}): Promise<FinanzasTxPage> {
    const { conds, values } = this.buildTxWhere(owner, filter);
    const whereSql = conds.join(' AND ');
    const countRes = await this.pool.query(
      `SELECT COUNT(*)::int AS total FROM finanzas.transactions WHERE ${whereSql}`,
      values,
    );
    const total = num(countRes.rows[0]?.total);
    if (filter.unlimited) {
      const res = await this.pool.query(
        `SELECT * FROM finanzas.transactions WHERE ${whereSql} ORDER BY occurred_at DESC, id DESC`,
        values,
      );
      const transactions = res.rows.map(mapTransaction);
      return { transactions, total, limit: total, offset: 0, has_more: false };
    }
    const limit = Math.min(500, Math.max(1, filter.limit ?? 200));
    const offset = Math.max(0, filter.offset ?? 0);
    const pageValues = [...values, limit, offset];
    const res = await this.pool.query(
      `SELECT * FROM finanzas.transactions WHERE ${whereSql} ORDER BY occurred_at DESC, id DESC LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
      pageValues,
    );
    const transactions = res.rows.map(mapTransaction);
    return {
      transactions,
      total,
      limit,
      offset,
      has_more: offset + transactions.length < total,
    };
  }

  async createTransaction(
    owner: string,
    input: CreateTransactionInput,
  ): Promise<{ transaction: FinanzasTransaction; created: FinanzasTransaction[] }> {
    const items = expandInstallments(input);
    const created: FinanzasTransaction[] = [];
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of items) {
        const res = await client.query(
          `INSERT INTO finanzas.transactions (
            owner, kind, occurred_at, description, merchant, category, amount, currency,
            account_id, transfer_account_id, card_id,
            installment_number, installment_total, installment_group_id,
            status, compras_ticket_id, source_type, source_ref, notes,
            rent_confirmed, partner_split_applied, partner_split_fee_pct, partner_split_share_pct
          ) VALUES (
            $1, $2, $3::date, $4, $5, $6, $7, $8,
            $9, $10, $11,
            $12, $13, $14,
            $15, $16, $17, $18, $19,
            $20, $21, $22, $23
          ) RETURNING *`,
          [
            owner,
            item.kind,
            item.occurred_at,
            item.description,
            item.merchant ?? null,
            item.category ?? 'Otros',
            item.amount,
            (item.currency ?? 'ARS').toUpperCase(),
            item.account_id ?? null,
            item.transfer_account_id ?? null,
            item.card_id ?? null,
            item.installment_number ?? null,
            item.installment_total ?? null,
            item.installment_group_id ?? null,
            item.status ?? 'confirmed',
            item.compras_ticket_id ?? null,
            item.source_type ?? 'manual',
            item.source_ref ?? null,
            item.notes ?? null,
            item.rent_confirmed ?? false,
            item.partner_split_applied ?? false,
            item.partner_split_fee_pct ?? null,
            item.partner_split_share_pct ?? null,
          ],
        );
        created.push(mapTransaction(res.rows[0]!));
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (isPgUniqueViolation(err)) throw new FinanzasError(409, 'Ya existe un movimiento con la misma referencia de origen');
      if (isPgFkViolation(err)) throw new FinanzasError(400, 'La cuenta o tarjeta indicada no existe');
      throw err;
    } finally {
      client.release();
    }
    return { transaction: created[0]!, created };
  }

  async updateTransaction(owner: string, id: number, patch: UpdateTransactionInput): Promise<FinanzasTransaction> {
    const fields: string[] = [];
    const values: unknown[] = [owner, id];
    const add = (col: string, val: unknown, cast = '') => {
      values.push(val);
      fields.push(`${col} = $${values.length}${cast}`);
    };
    if (patch.kind !== undefined) add('kind', patch.kind);
    if (patch.occurred_at !== undefined) add('occurred_at', patch.occurred_at, '::date');
    if (patch.description !== undefined) add('description', patch.description);
    if (patch.merchant !== undefined) add('merchant', patch.merchant);
    if (patch.category !== undefined) add('category', patch.category);
    if (patch.amount !== undefined) add('amount', patch.amount);
    if (patch.currency !== undefined) add('currency', patch.currency.toUpperCase());
    if (patch.account_id !== undefined) add('account_id', patch.account_id);
    if (patch.transfer_account_id !== undefined) add('transfer_account_id', patch.transfer_account_id);
    if (patch.card_id !== undefined) add('card_id', patch.card_id);
    if (patch.installment_number !== undefined) add('installment_number', patch.installment_number);
    if (patch.installment_total !== undefined) add('installment_total', patch.installment_total);
    if (patch.installment_group_id !== undefined) add('installment_group_id', patch.installment_group_id);
    if (patch.status !== undefined) add('status', patch.status);
    if (patch.compras_ticket_id !== undefined) add('compras_ticket_id', patch.compras_ticket_id);
    if (patch.notes !== undefined) add('notes', patch.notes);
    if (patch.rent_confirmed !== undefined) add('rent_confirmed', patch.rent_confirmed);
    if (patch.partner_split_applied !== undefined) add('partner_split_applied', patch.partner_split_applied);
    if (patch.partner_split_fee_pct !== undefined) add('partner_split_fee_pct', patch.partner_split_fee_pct);
    if (patch.partner_split_share_pct !== undefined) add('partner_split_share_pct', patch.partner_split_share_pct);
    if (!fields.length) {
      const existing = await this.pool.query('SELECT * FROM finanzas.transactions WHERE owner = $1 AND id = $2', [owner, id]);
      if (!existing.rows[0]) throw new FinanzasError(404, 'Movimiento no encontrado');
      return mapTransaction(existing.rows[0]);
    }
    try {
      const res = await this.pool.query(
        `UPDATE finanzas.transactions SET ${fields.join(', ')} WHERE owner = $1 AND id = $2 RETURNING *`,
        values,
      );
      if (!res.rows[0]) throw new FinanzasError(404, 'Movimiento no encontrado');
      return mapTransaction(res.rows[0]);
    } catch (err) {
      if (isPgUniqueViolation(err)) throw new FinanzasError(409, 'Ese ticket de Compras ya está vinculado a otro movimiento');
      if (isPgFkViolation(err)) throw new FinanzasError(400, 'La cuenta o tarjeta indicada no existe');
      throw err;
    }
  }

  async deleteTransaction(owner: string, id: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM finanzas.transactions WHERE owner = $1 AND id = $2', [owner, id]);
    if ((res.rowCount ?? 0) === 0) throw new FinanzasError(404, 'Movimiento no encontrado');
    return { deleted: true };
  }

  async previewImport(owner: string, rows: ParsedImportRow[]): Promise<ImportPreviewItem[]> {
    if (!rows.length) return [];
    const rules = await this.listRules(owner);
    const categorized = rows.map((r) => applyCategoryRulesToRow(r, rules));
    const refs = categorized.map((r) => r.source_ref);
    const res = await this.pool.query(
      `SELECT source_type, source_ref FROM finanzas.transactions
       WHERE owner = $1 AND source_ref = ANY($2::text[])`,
      [owner, refs],
    );
    const existing = new Set(res.rows.map((r) => `${r.source_type}|${r.source_ref}`));
    return categorized.map((r) => ({ ...r, duplicate: existing.has(`${r.source_type}|${r.source_ref}`) }));
  }

  async commitImport(
    owner: string,
    rows: ParsedImportRow[],
    defaults: { account_id?: number | null; card_id?: number | null } = {},
  ): Promise<ImportCommitResult> {
    if (!rows.length) {
      return { inserted: 0, skipped: 0, reconciled: 0, projected: 0, transactions: [] };
    }
    let inserted = 0;
    let skipped = 0;
    let reconciled = 0;
    let projected = 0;
    const transactions: FinanzasTransaction[] = [];

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const rulesRes = await client.query(
        'SELECT * FROM finanzas.category_rules WHERE owner = $1 ORDER BY priority ASC, id ASC',
        [owner],
      );
      const rules = rulesRes.rows.map(mapCategoryRule);

      for (const rawRow of rows) {
        const row = applyCategoryRulesToRow(rawRow, rules);
        const isIncomingTransfer = row.kind === 'transfer' && row.direction === 'in' && defaults.account_id != null;
        const accountId = isIncomingTransfer ? null : (defaults.account_id ?? null);
        const transferAccountId = isIncomingTransfer ? (defaults.account_id ?? null) : null;
        const cardId = defaults.card_id ?? null;

        const isInstallment =
          row.installment_number !== null &&
          row.installment_total !== null &&
          row.installment_total > 1;
        const groupId = isInstallment
          ? makeInstallmentGroupId({
              cardId,
              description: row.description,
              merchant: row.merchant,
              amount: row.amount,
              currency: row.currency,
              installmentTotal: row.installment_total!,
            })
          : null;

        let savedTx: FinanzasTransaction | null = null;

        // Si llega cuota confirmada para una cuota futura previamente proyectada (pending), reconciliar en vez de duplicar.
        if (isInstallment && row.kind === 'expense') {
          const settleMonth = monthKey(row.statement_date && /^\d{4}-\d{2}-\d{2}$/.test(row.statement_date) ? row.statement_date : row.occurred_at);
          const pendingMatch = await client.query(
            `SELECT id FROM finanzas.transactions
             WHERE owner = $1
               AND status = 'pending'
               AND kind = 'expense'
               AND installment_number = $2
               AND installment_total = $3
               AND ((card_id IS NULL AND $4::bigint IS NULL) OR card_id = $4::bigint)
               AND UPPER(currency) = $5
               AND ABS(amount - $6) <= 0.01
               AND to_char(occurred_at, 'YYYY-MM') = $7
             ORDER BY id ASC
             LIMIT 1`,
            [owner, row.installment_number, row.installment_total, cardId, row.currency.toUpperCase(), row.amount, settleMonth],
          );
          if (pendingMatch.rows[0]) {
            const upd = await client.query(
              `UPDATE finanzas.transactions
               SET status = 'confirmed',
                   occurred_at = $3::date,
                   description = $4,
                   merchant = $5,
                   category = $6,
                   installment_group_id = COALESCE(installment_group_id, $7),
                   source_type = $8,
                   source_ref = $9
               WHERE owner = $1 AND id = $2
               RETURNING *`,
              [
                owner,
                pendingMatch.rows[0].id,
                row.occurred_at,
                row.description,
                row.merchant,
                row.category,
                groupId,
                row.source_type,
                row.source_ref,
              ],
            );
            if (upd.rows[0]) {
              savedTx = mapTransaction(upd.rows[0]);
              reconciled++;
              inserted++;
              transactions.push(savedTx);
            }
          }
        }

        if (!savedTx) {
          const res = await client.query(
            `INSERT INTO finanzas.transactions (
              owner, kind, occurred_at, description, merchant, category, amount, currency,
              account_id, transfer_account_id, card_id, installment_number, installment_total, installment_group_id,
              status, source_type, source_ref
            ) VALUES (
              $1, $2, $3::date, $4, $5, $6, $7, $8,
              $9, $10, $11, $12, $13, $14,
              'confirmed', $15, $16
            )
            ON CONFLICT (owner, source_type, source_ref) WHERE source_ref IS NOT NULL DO NOTHING
            RETURNING *`,
            [
              owner,
              row.kind,
              row.occurred_at,
              row.description,
              row.merchant,
              row.category,
              row.amount,
              row.currency.toUpperCase(),
              accountId,
              transferAccountId,
              cardId,
              row.installment_number,
              row.installment_total,
              groupId,
              row.source_type,
              row.source_ref,
            ],
          );
          if (res.rows[0]) {
            savedTx = mapTransaction(res.rows[0]);
            inserted++;
            transactions.push(savedTx);
          } else {
            skipped++;
          }
        }

        // Si es una cuota con cuotas restantes (installment_number < installment_total), proyectar las futuras.
        if (savedTx && isInstallment && groupId && row.kind === 'expense' && row.installment_number! < row.installment_total!) {
          const futures = buildFutureInstallmentRows(row, groupId);
          for (const f of futures) {
            const fres = await client.query(
              `INSERT INTO finanzas.transactions (
                owner, kind, occurred_at, description, merchant, category, amount, currency,
                account_id, transfer_account_id, card_id, installment_number, installment_total, installment_group_id,
                status, source_type, source_ref
              ) VALUES (
                $1, $2, $3::date, $4, $5, $6, $7, $8,
                NULL, NULL, $9, $10, $11, $12,
                'pending', $13, $14
              )
              ON CONFLICT (owner, source_type, source_ref) WHERE source_ref IS NOT NULL DO NOTHING`,
              [
                owner,
                f.kind,
                f.occurred_at,
                f.description,
                f.merchant,
                f.category,
                f.amount,
                f.currency.toUpperCase(),
                cardId,
                f.installment_number,
                f.installment_total,
                f.installment_group_id,
                f.source_type,
                f.source_ref,
              ],
            );
            if ((fres.rowCount ?? 0) > 0) projected++;
          }
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (isPgFkViolation(err)) throw new FinanzasError(400, 'La cuenta o tarjeta indicada no existe');
      if (isPgUniqueViolation(err)) throw new FinanzasError(409, 'Conflicto de referencia única durante la importación');
      throw err;
    } finally {
      client.release();
    }
    return { inserted, skipped, reconciled, projected, transactions };
  }

  async linkComprasTicket(owner: string, transactionId: number, ticketId: number): Promise<FinanzasTransaction> {
    const existingLink = await this.pool.query(
      'SELECT id FROM finanzas.transactions WHERE owner = $1 AND compras_ticket_id = $2 AND id <> $3 LIMIT 1',
      [owner, ticketId, transactionId],
    );
    if (existingLink.rows[0]) {
      throw new FinanzasError(409, `El ticket #${ticketId} ya está vinculado a otro movimiento`);
    }
    const res = await this.pool.query(
      `UPDATE finanzas.transactions
       SET compras_ticket_id = $3,
           status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE 'reconciled' END,
           notes = CASE
             WHEN notes IS NULL OR notes = '' THEN $4
             WHEN position($4 in notes) > 0 THEN notes
             ELSE notes || ' · ' || $4
           END
       WHERE owner = $1 AND id = $2 AND kind = 'expense' AND compras_ticket_id IS NULL AND EXISTS (SELECT 1 FROM compras.tickets WHERE owner = $1 AND id = $3)
       RETURNING *`,
      [owner, transactionId, ticketId, `Vinculado a ticket Compras #${ticketId}`],
    );
    if (!res.rows[0]) throw new FinanzasError(404, 'Movimiento no encontrado');
    return mapTransaction(res.rows[0]);
  }

  async syncComprasTickets(
    owner: string,
    opts: SyncComprasOptions = {},
  ): Promise<SyncComprasResult> {
    let tickets: ComprasTicketRow[];
    if (opts.tickets !== undefined) {
      tickets = opts.tickets;
    } else {
      try {
        const ticketsRes = await this.pool.query(
          `SELECT id, store_code, date, total, lines_total
           FROM compras.tickets
           WHERE owner = $1
           ORDER BY date DESC, id DESC`,
          [owner],
        );
        tickets = ticketsRes.rows.map((r) => ({
          id: num(r.id),
          store_code: String(r.store_code),
          date: dateStr(r.date),
          total: nullableNum(r.total),
          lines_total: num(r.lines_total),
        }));
      } catch {
        return { imported: 0, skipped: 0, linked: 0, needs_confirmation: 0, warnings: [], candidates: [], transactions: [] };
      }
    }

    const forceSet = new Set(opts.force_import_ticket_ids ?? []);
    let imported = 0;
    let skipped = 0;
    let linked = 0;
    let needs_confirmation = 0;
    const warnings: SyncComprasResult['warnings'] = [];
    const candidates: SyncComprasCandidate[] = [];
    const transactions: FinanzasTransaction[] = [];

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Confirmar vínculos explícitos ticket <-> gasto existente (sin duplicar)
      if (opts.confirm_links && opts.confirm_links.length > 0) {
        for (const pair of opts.confirm_links) {
          const dupCheck = await client.query(
            'SELECT id FROM finanzas.transactions WHERE owner = $1 AND compras_ticket_id = $2 AND id <> $3 LIMIT 1',
            [owner, pair.ticket_id, pair.transaction_id],
          );
          if (dupCheck.rows[0]) continue;
          const upd = await client.query(
            `UPDATE finanzas.transactions
             SET compras_ticket_id = $3,
                 status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE 'reconciled' END,
                 notes = CASE
                   WHEN notes IS NULL OR notes = '' THEN $4
                   WHEN position($4 in notes) > 0 THEN notes
                   ELSE notes || ' · ' || $4
                 END
             WHERE owner = $1 AND id = $2 AND kind = 'expense' AND compras_ticket_id IS NULL AND EXISTS (SELECT 1 FROM compras.tickets WHERE owner = $1 AND id = $3)
             RETURNING *`,
            [owner, pair.transaction_id, pair.ticket_id, `Vinculado a ticket Compras #${pair.ticket_id}`],
          );
          if (upd.rows[0]) {
            linked++;
            transactions.push(mapTransaction(upd.rows[0]));
          }
        }
      }

      const existingRes = await client.query('SELECT * FROM finanzas.transactions WHERE owner = $1', [owner]);
      const existing = existingRes.rows.map(mapTransaction);
      const linkedTicketIds = new Set(existing.map((t) => t.compras_ticket_id).filter((id): id is number => id !== null));

      for (const t of tickets) {
        if (linkedTicketIds.has(t.id)) {
          skipped++;
          continue;
        }
        const total = t.total ?? t.lines_total;
        if (total <= 0) {
          skipped++;
          continue;
        }
        const similar = findSimilarExpenseForTicket(t, existing);
        if (similar && !forceSet.has(t.id)) {
          // NO duplicar el gasto: devolver candidato para vincular confirmando.
          const reason = `Coincide con "${similar.description}" (${similar.occurred_at}, $${similar.amount}). Confirmá para vincular sin duplicar.`;
          warnings.push({
            ticket_id: t.id,
            date: t.date,
            total,
            similar_tx_id: similar.id,
            similar_description: similar.description,
            reason,
          });
          candidates.push({
            ticket_id: t.id,
            store_code: t.store_code,
            date: t.date,
            total,
            similar_tx_id: similar.id,
            similar_description: similar.description,
            similar_occurred_at: similar.occurred_at,
            similar_amount: similar.amount,
            reason,
          });
          needs_confirmation++;
          skipped++;
          continue;
        }
        const sourceRef = makeSourceRef('compras_ticket', [t.id]);
        const res = await client.query(
          `INSERT INTO finanzas.transactions (
            owner, kind, occurred_at, description, merchant, category, amount, currency,
            account_id, card_id, status, compras_ticket_id, source_type, source_ref, notes
          ) VALUES (
            $1, 'expense', $2::date, $3, $4, 'Supermercado', $5, 'ARS',
            $6, $7, 'confirmed', $8, 'compras_ticket', $9, NULL
          )
          ON CONFLICT (owner, source_type, source_ref) WHERE source_ref IS NOT NULL DO NOTHING
          RETURNING *`,
          [
            owner,
            t.date,
            `Compra ${t.store_code} (ticket #${t.id})`,
            t.store_code,
            total,
            opts.account_id ?? null,
            opts.card_id ?? null,
            t.id,
            sourceRef,
          ],
        );
        if (res.rows[0]) {
          const mapped = mapTransaction(res.rows[0]);
          imported++;
          transactions.push(mapped);
          existing.push(mapped);
          linkedTicketIds.add(t.id);
        } else {
          skipped++;
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    return { imported, skipped, linked, needs_confirmation, warnings, candidates, transactions };
  }

  async createRecurring(owner: string, input: CreateRecurringInput): Promise<FinanzasRecurringRule> {
    const res = await this.pool.query(
      `INSERT INTO finanzas.recurring_rules (owner, name, kind, category, amount, currency, day_of_month, account_id, card_id, active, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        owner,
        input.name,
        input.kind ?? 'expense',
        input.category ?? 'Servicios',
        input.amount,
        (input.currency ?? 'ARS').toUpperCase(),
        input.day_of_month,
        input.account_id ?? null,
        input.card_id ?? null,
        input.active ?? true,
        input.notes ?? null,
      ],
    );
    return mapRecurring(res.rows[0]!);
  }

  async updateRecurring(owner: string, id: number, patch: UpdateRecurringInput): Promise<FinanzasRecurringRule> {
    const fields: string[] = [];
    const values: unknown[] = [owner, id];
    const add = (col: string, val: unknown) => {
      values.push(val);
      fields.push(`${col} = $${values.length}`);
    };
    if (patch.name !== undefined) add('name', patch.name);
    if (patch.kind !== undefined) add('kind', patch.kind);
    if (patch.category !== undefined) add('category', patch.category);
    if (patch.amount !== undefined) add('amount', patch.amount);
    if (patch.currency !== undefined) add('currency', patch.currency.toUpperCase());
    if (patch.day_of_month !== undefined) add('day_of_month', patch.day_of_month);
    if (patch.account_id !== undefined) add('account_id', patch.account_id);
    if (patch.card_id !== undefined) add('card_id', patch.card_id);
    if (patch.active !== undefined) add('active', patch.active);
    if (patch.notes !== undefined) add('notes', patch.notes);
    if (!fields.length) {
      const existing = await this.pool.query('SELECT * FROM finanzas.recurring_rules WHERE owner = $1 AND id = $2', [owner, id]);
      if (!existing.rows[0]) throw new FinanzasError(404, 'Regla recurrente no encontrada');
      return mapRecurring(existing.rows[0]);
    }
    const res = await this.pool.query(
      `UPDATE finanzas.recurring_rules SET ${fields.join(', ')} WHERE owner = $1 AND id = $2 RETURNING *`,
      values,
    );
    if (!res.rows[0]) throw new FinanzasError(404, 'Regla recurrente no encontrada');
    return mapRecurring(res.rows[0]);
  }

  async deleteRecurring(owner: string, id: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM finanzas.recurring_rules WHERE owner = $1 AND id = $2', [owner, id]);
    if ((res.rowCount ?? 0) === 0) throw new FinanzasError(404, 'Regla recurrente no encontrada');
    return { deleted: true };
  }

  async listPositions(owner: string): Promise<FinanzasPosition[]> {
    const res = await this.pool.query('SELECT * FROM finanzas.positions WHERE owner = $1 ORDER BY platform, symbol, id', [owner]);
    return res.rows.map(mapPosition);
  }

  async createPosition(owner: string, input: CreatePositionInput): Promise<FinanzasPosition> {
    const res = await this.pool.query(
      `INSERT INTO finanzas.positions (owner, platform, symbol, name, asset_type, quantity, avg_cost, current_price, currency, notes, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
       RETURNING *`,
      [
        owner,
        input.platform,
        input.symbol.toUpperCase(),
        input.name,
        input.asset_type,
        input.quantity,
        input.avg_cost ?? 0,
        input.current_price ?? input.avg_cost ?? 0,
        (input.currency ?? 'ARS').toUpperCase(),
        input.notes ?? null,
      ],
    );
    return mapPosition(res.rows[0]!);
  }

  async updatePosition(owner: string, id: number, patch: UpdatePositionInput): Promise<FinanzasPosition> {
    const fields: string[] = ['updated_at = now()'];
    const values: unknown[] = [owner, id];
    const add = (col: string, val: unknown) => {
      values.push(val);
      fields.push(`${col} = $${values.length}`);
    };
    if (patch.platform !== undefined) add('platform', patch.platform);
    if (patch.symbol !== undefined) add('symbol', patch.symbol.toUpperCase());
    if (patch.name !== undefined) add('name', patch.name);
    if (patch.asset_type !== undefined) add('asset_type', patch.asset_type);
    if (patch.quantity !== undefined) add('quantity', patch.quantity);
    if (patch.avg_cost !== undefined) add('avg_cost', patch.avg_cost);
    if (patch.current_price !== undefined) add('current_price', patch.current_price);
    if (patch.currency !== undefined) add('currency', patch.currency.toUpperCase());
    if (patch.notes !== undefined) add('notes', patch.notes);
    const res = await this.pool.query(
      `UPDATE finanzas.positions SET ${fields.join(', ')} WHERE owner = $1 AND id = $2 RETURNING *`,
      values,
    );
    if (!res.rows[0]) throw new FinanzasError(404, 'Posición no encontrada');
    return mapPosition(res.rows[0]);
  }

  async upsertPositions(
    owner: string,
    positions: CreatePositionInput[],
  ): Promise<{ inserted: number; updated: number; positions: FinanzasPosition[] }> {
    if (!positions.length) return { inserted: 0, updated: 0, positions: [] };
    let inserted = 0;
    let updated = 0;
    const saved: FinanzasPosition[] = [];
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const pos of positions) {
        const symbol = pos.symbol.trim().toUpperCase();
        const currency = (pos.currency ?? 'ARS').trim().toUpperCase();
        const currentPrice = pos.current_price ?? pos.avg_cost ?? 0;
        const avgCost = pos.avg_cost ?? currentPrice;
        const existing = await client.query(
          `SELECT id FROM finanzas.positions
           WHERE owner = $1 AND platform = $2 AND UPPER(symbol) = $3
           LIMIT 1`,
          [owner, pos.platform, symbol],
        );
        if (existing.rows[0]) {
          const res = await client.query(
            `UPDATE finanzas.positions
             SET quantity = $3,
                 current_price = $4,
                 name = $5,
                 asset_type = $6,
                 currency = $7,
                 notes = $8,
                 updated_at = now()
             WHERE owner = $1 AND id = $2
             RETURNING *`,
            [
              owner,
              existing.rows[0].id,
              pos.quantity,
              currentPrice,
              pos.name,
              pos.asset_type,
              currency,
              pos.notes ?? null,
            ],
          );
          saved.push(mapPosition(res.rows[0]!));
          updated++;
        } else {
          const res = await client.query(
            `INSERT INTO finanzas.positions (owner, platform, symbol, name, asset_type, quantity, avg_cost, current_price, currency, notes, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
             RETURNING *`,
            [
              owner,
              pos.platform,
              symbol,
              pos.name,
              pos.asset_type,
              pos.quantity,
              avgCost,
              currentPrice,
              currency,
              pos.notes ?? null,
            ],
          );
          saved.push(mapPosition(res.rows[0]!));
          inserted++;
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    return { inserted, updated, positions: saved };
  }

  async deletePosition(owner: string, id: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM finanzas.positions WHERE owner = $1 AND id = $2', [owner, id]);
    if ((res.rowCount ?? 0) === 0) throw new FinanzasError(404, 'Posición no encontrada');
    return { deleted: true };
  }

  async upsertBudget(owner: string, input: UpsertBudgetInput): Promise<FinanzasBudget> {
    const res = await this.pool.query(
      `INSERT INTO finanzas.budgets (owner, category, limit_ars, active)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (owner, category) DO UPDATE
       SET limit_ars = EXCLUDED.limit_ars, active = EXCLUDED.active
       RETURNING *`,
      [owner, input.category.trim(), input.limit_ars, input.active ?? true],
    );
    return mapBudget(res.rows[0]!);
  }

  async deleteBudget(owner: string, id: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM finanzas.budgets WHERE owner = $1 AND id = $2', [owner, id]);
    if ((res.rowCount ?? 0) === 0) throw new FinanzasError(404, 'Presupuesto no encontrado');
    return { deleted: true };
  }

  async projectInstallments(owner: string): Promise<ProjectInstallmentsResult> {
    const res = await this.pool.query(
      `SELECT * FROM finanzas.transactions
       WHERE owner = $1
         AND kind = 'expense'
         AND installment_number IS NOT NULL
         AND installment_total IS NOT NULL
         AND installment_total > 1
       ORDER BY installment_number DESC, occurred_at DESC, id DESC`,
      [owner],
    );
    const txs = res.rows.map(mapTransaction);
    const groupsMap = new Map<string, FinanzasTransaction[]>();
    for (const tx of txs) {
      const gid =
        tx.installment_group_id ||
        makeInstallmentGroupId({
          cardId: tx.card_id,
          description: tx.description,
          merchant: tx.merchant,
          amount: tx.amount,
          currency: tx.currency,
          installmentTotal: tx.installment_total!,
        });
      const list = groupsMap.get(gid) ?? [];
      list.push(tx);
      groupsMap.set(gid, list);
    }

    let created = 0;
    let skipped = 0;
    for (const [gid, list] of groupsMap.entries()) {
      const existingNumbers = new Set(list.map((t) => t.installment_number!));
      // Tomamos la cuota más avanzada como base
      const latest = list.sort((a, b) => (b.installment_number ?? 0) - (a.installment_number ?? 0))[0]!;
      const total = latest.installment_total!;
      const baseRef = latest.source_ref ? latest.source_ref.replace(/:future:\d+\/\d+$/, '') : makeSourceRef(latest.source_type, [gid]);
      const futures = buildFutureInstallmentRows(
        {
          occurred_at: latest.occurred_at,
          description: latest.description,
          merchant: latest.merchant,
          category: latest.category,
          amount: latest.amount,
          currency: latest.currency,
          kind: latest.kind,
          installment_number: latest.installment_number,
          installment_total: total,
          source_type: latest.source_type,
          source_ref: baseRef,
        },
        gid,
      );
      for (const f of futures) {
        if (existingNumbers.has(f.installment_number!)) {
          skipped++;
          continue;
        }
        const ins = await this.pool.query(
          `INSERT INTO finanzas.transactions (
            owner, kind, occurred_at, description, merchant, category, amount, currency,
            account_id, transfer_account_id, card_id, installment_number, installment_total, installment_group_id,
            status, source_type, source_ref
          ) VALUES (
            $1, $2, $3::date, $4, $5, $6, $7, $8,
            NULL, NULL, $9, $10, $11, $12,
            'pending', $13, $14
          )
          ON CONFLICT (owner, source_type, source_ref) WHERE source_ref IS NOT NULL DO NOTHING`,
          [
            owner,
            f.kind,
            f.occurred_at,
            f.description,
            f.merchant,
            f.category,
            f.amount,
            f.currency.toUpperCase(),
            latest.card_id,
            f.installment_number,
            f.installment_total,
            gid,
            f.source_type,
            f.source_ref,
          ],
        );
        if ((ins.rowCount ?? 0) > 0) created++;
        else skipped++;
      }
    }
    return { groups: groupsMap.size, created, skipped };
  }

  async bulkUpdateTransactions(
    owner: string,
    ids: number[],
    patch: BulkUpdateTransactionsPatch,
  ): Promise<{ updated: number }> {
    const cleanIds = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
    if (!cleanIds.length) return { updated: 0 };
    const fields: string[] = [];
    const values: unknown[] = [owner, cleanIds];
    const add = (col: string, val: unknown) => {
      values.push(val);
      fields.push(`${col} = $${values.length}`);
    };
    if (patch.category !== undefined) add('category', patch.category);
    if (patch.kind !== undefined) add('kind', patch.kind);
    if (patch.status !== undefined) add('status', patch.status);
    if (!fields.length) return { updated: 0 };
    const res = await this.pool.query(
      `UPDATE finanzas.transactions SET ${fields.join(', ')}
       WHERE owner = $1 AND id = ANY($2::bigint[])`,
      values,
    );
    return { updated: res.rowCount ?? 0 };
  }

  async listRules(owner: string): Promise<FinanzasCategoryRule[]> {
    const res = await this.pool.query(
      'SELECT * FROM finanzas.category_rules WHERE owner = $1 ORDER BY priority ASC, id ASC',
      [owner],
    );
    return res.rows.map(mapCategoryRule);
  }

  async createRule(owner: string, input: CreateCategoryRuleInput): Promise<FinanzasCategoryRule> {
    try {
      const res = await this.pool.query(
        `INSERT INTO finanzas.category_rules (owner, pattern, category, kind, priority, active)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          owner,
          input.pattern.trim().toLowerCase(),
          input.category.trim(),
          input.kind ?? null,
          input.priority ?? 100,
          input.active ?? true,
        ],
      );
      return mapCategoryRule(res.rows[0]!);
    } catch (err) {
      if (isPgUniqueViolation(err)) throw new FinanzasError(409, 'Ya existe una regla para ese patrón');
      throw err;
    }
  }

  async updateRule(owner: string, id: number, patch: UpdateCategoryRuleInput): Promise<FinanzasCategoryRule> {
    const fields: string[] = [];
    const values: unknown[] = [owner, id];
    const add = (col: string, val: unknown) => {
      values.push(val);
      fields.push(`${col} = $${values.length}`);
    };
    if (patch.pattern !== undefined) add('pattern', patch.pattern.trim().toLowerCase());
    if (patch.category !== undefined) add('category', patch.category.trim());
    if (patch.kind !== undefined) add('kind', patch.kind);
    if (patch.priority !== undefined) add('priority', patch.priority);
    if (patch.active !== undefined) add('active', patch.active);
    if (!fields.length) {
      const existing = await this.pool.query('SELECT * FROM finanzas.category_rules WHERE owner = $1 AND id = $2', [owner, id]);
      if (!existing.rows[0]) throw new FinanzasError(404, 'Regla no encontrada');
      return mapCategoryRule(existing.rows[0]);
    }
    try {
      const res = await this.pool.query(
        `UPDATE finanzas.category_rules SET ${fields.join(', ')} WHERE owner = $1 AND id = $2 RETURNING *`,
        values,
      );
      if (!res.rows[0]) throw new FinanzasError(404, 'Regla no encontrada');
      return mapCategoryRule(res.rows[0]);
    } catch (err) {
      if (isPgUniqueViolation(err)) throw new FinanzasError(409, 'Ya existe una regla para ese patrón');
      throw err;
    }
  }

  async deleteRule(owner: string, id: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM finanzas.category_rules WHERE owner = $1 AND id = $2', [owner, id]);
    if ((res.rowCount ?? 0) === 0) throw new FinanzasError(404, 'Regla no encontrada');
    return { deleted: true };
  }

  async applyRulesToExisting(
    owner: string,
    opts: { onlyUncategorized?: boolean } = {},
  ): Promise<{ updated: number; checked: number }> {
    const rules = await this.listRules(owner);
    const activeRules = rules.filter((r) => r.active);
    if (!activeRules.length) return { updated: 0, checked: 0 };

    const cond = opts.onlyUncategorized ? "AND (category IS NULL OR category = '' OR category = 'Otros')" : '';
    const res = await this.pool.query(
      `SELECT id, description, merchant, category, kind FROM finanzas.transactions WHERE owner = $1 ${cond}`,
      [owner],
    );

    let updated = 0;
    for (const row of res.rows) {
      const current = {
        description: String(row.description),
        merchant: row.merchant === null || row.merchant === undefined ? null : String(row.merchant),
        category: String(row.category ?? 'Otros'),
        kind: row.kind as FinanzasTransaction['kind'],
      };
      const next = applyCategoryRulesToRow(current, activeRules);
      if (next.category !== current.category || next.kind !== current.kind) {
        await this.pool.query(
          `UPDATE finanzas.transactions SET category = $3, kind = $4 WHERE owner = $1 AND id = $2`,
          [owner, row.id, next.category, next.kind],
        );
        updated++;
      }
    }
    return { updated, checked: res.rows.length };
  }
}
