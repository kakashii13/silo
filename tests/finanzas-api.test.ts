import { describe, expect, it } from 'vitest';
import { comprasOwnerKey } from '../src/compras/auth.js';
import type { Pool } from '../src/db/pool.js';
import { FinanzasError } from '../src/finanzas/errors.js';
import { PgFinanzasStore } from '../src/finanzas/store.js';
import {
  applyCategoryRulesToRow,
  buildFinanzasOverview,
  buildFutureInstallmentRows,
  expandInstallments,
  findSimilarExpenseForTicket,
  makeInstallmentGroupId,
  makeSourceRef,
  monthKey,
} from '../src/finanzas/logic.js';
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
} from '../src/finanzas/types.js';
import { createWebAuthenticator, deriveSessionToken, type WebAuthConfig } from '../src/http/auth.js';
import { buildApp } from '../src/http/server.js';
import { silentLogger } from '../src/logger.js';
import { parseHash } from '../web/src/lib/parseHash.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';
import { makeKeyPair, signJwt } from './helpers/jwt.js';

const NOW = new Date('2026-12-15T13:00:00Z');
const TOKEN = 'token-ficticio-finanzas-123456';
const COOKIE = `silo_session=${deriveSessionToken(TOKEN)}`;
const CSRF = { 'X-Requested-With': 'fetch' };
const TEAM = 'silo-team.cloudflareaccess.com';
const AUD = 'aud-finanzas-test-12345';
const OWNER_EMAIL = 'propietario@ejemplo.test';
const OTHER_EMAIL = 'otra.persona@ejemplo.test';
const OWNER_KEY = comprasOwnerKey(OWNER_EMAIL);

function makeMemoryFinanzasStore(tickets: ComprasTicketRow[] = []): FinanzasStore {
  let nextId = 1;
  const settings = new Map<string, Partial<FinanzasSettings>>();
  const accounts: Array<FinanzasAccount & { owner: string }> = [];
  const cards: Array<FinanzasCard & { owner: string }> = [];
  const transactions: Array<FinanzasTransaction & { owner: string }> = [];
  const recurring: Array<FinanzasRecurringRule & { owner: string }> = [];
  const positions: Array<FinanzasPosition & { owner: string }> = [];
  const budgets: Array<FinanzasBudget & { owner: string }> = [];
  const rules: Array<FinanzasCategoryRule & { owner: string }> = [];

  const getDataset = (owner: string) => ({
    settings: settings.get(owner) ?? {},
    accounts: accounts.filter((a) => a.owner === owner),
    cards: cards.filter((c) => c.owner === owner),
    transactions: transactions.filter((t) => t.owner === owner),
    recurring_rules: recurring.filter((r) => r.owner === owner),
    positions: positions.filter((p) => p.owner === owner),
    budgets: budgets.filter((b) => b.owner === owner),
  });

  return {
    async getOverview(owner: string, month?: string) {
      return buildFinanzasOverview(getDataset(owner), month, NOW);
    },
    async getSettings(owner: string) {
      return {
        usd_rate: 1200,
        monthly_income_goal: 0,
        savings_goal: 0,
        ...(settings.get(owner) ?? {}),
      };
    },
    async putSettings(owner: string, patch: Partial<FinanzasSettings>) {
      const merged = { ...(settings.get(owner) ?? {}), ...patch };
      settings.set(owner, merged);
      return this.getSettings(owner);
    },
    async listAccounts(owner: string) {
      return accounts.filter((a) => a.owner === owner);
    },
    async createAccount(owner: string, input: CreateAccountInput) {
      const row: FinanzasAccount & { owner: string } = {
        id: nextId++,
        owner,
        name: input.name,
        institution: input.institution,
        kind: input.kind,
        currency: (input.currency ?? 'ARS').toUpperCase(),
        initial_balance: input.initial_balance ?? 0,
        active: input.active ?? true,
        notes: input.notes ?? null,
        created_at: NOW.toISOString(),
      };
      accounts.push(row);
      return row;
    },
    async updateAccount(owner: string, id: number, patch: UpdateAccountInput) {
      const row = accounts.find((a) => a.owner === owner && a.id === id);
      if (!row) throw new FinanzasError(404, 'Cuenta no encontrada');
      Object.assign(row, patch);
      return row;
    },
    async deleteAccount(owner: string, id: number) {
      const idx = accounts.findIndex((a) => a.owner === owner && a.id === id);
      if (idx < 0) throw new FinanzasError(404, 'Cuenta no encontrada');
      accounts.splice(idx, 1);
      return { deleted: true };
    },
    async seedDefaults(owner: string) {
      if (accounts.some((a) => a.owner === owner)) {
        return { createdAccounts: [], createdCards: [], alreadyInitialized: true };
      }
      const icbc = await this.createAccount(owner, { name: 'ICBC', institution: 'ICBC', kind: 'bank', currency: 'ARS' });
      const mp = await this.createAccount(owner, { name: 'Mercado Pago', institution: 'Mercado Pago', kind: 'wallet', currency: 'ARS' });
      const card = await this.createCard(owner, { name: 'Visa ICBC', institution: 'ICBC', network: 'Visa', payment_account_id: icbc.id });
      return { createdAccounts: [icbc, mp], createdCards: [card], alreadyInitialized: false };
    },
    async listCards(owner: string) {
      return cards.filter((c) => c.owner === owner);
    },
    async createCard(owner: string, input: CreateCardInput) {
      const row: FinanzasCard & { owner: string } = {
        id: nextId++,
        owner,
        name: input.name,
        institution: input.institution,
        network: input.network ?? 'Visa',
        last4: input.last4 ?? null,
        closing_day: input.closing_day ?? null,
        due_day: input.due_day ?? null,
        limit_ars: input.limit_ars ?? null,
        limit_usd: input.limit_usd ?? null,
        payment_account_id: input.payment_account_id ?? null,
        active: input.active ?? true,
        created_at: NOW.toISOString(),
      };
      cards.push(row);
      return row;
    },
    async updateCard(owner: string, id: number, patch: UpdateCardInput) {
      const row = cards.find((c) => c.owner === owner && c.id === id);
      if (!row) throw new FinanzasError(404, 'Tarjeta no encontrada');
      Object.assign(row, patch);
      return row;
    },
    async deleteCard(owner: string, id: number) {
      const idx = cards.findIndex((c) => c.owner === owner && c.id === id);
      if (idx < 0) throw new FinanzasError(404, 'Tarjeta no encontrada');
      cards.splice(idx, 1);
      return { deleted: true };
    },
    async listTransactions(owner: string, filter: FinanzasTxFilter = {}) {
      const filtered = transactions.filter((t) => {
        if (t.owner !== owner) return false;
        if (filter.month && !t.occurred_at.startsWith(filter.month)) return false;
        if (filter.from && t.occurred_at < filter.from) return false;
        if (filter.to && t.occurred_at > filter.to) return false;
        if (filter.kind && t.kind !== filter.kind) return false;
        if (filter.status && t.status !== filter.status) return false;
        if (filter.category && t.category !== filter.category) return false;
        if (filter.q && !t.description.toLowerCase().includes(filter.q.toLowerCase())) return false;
        return true;
      });
      if (filter.unlimited) return filtered;
      const limit = Math.min(500, Math.max(1, filter.limit ?? 200));
      const offset = Math.max(0, filter.offset ?? 0);
      return filtered.slice(offset, offset + limit);
    },
    async listTransactionsPage(owner: string, filter: FinanzasTxFilter = {}): Promise<FinanzasTxPage> {
      const all = await this.listTransactions(owner, { ...filter, unlimited: true });
      if (filter.unlimited) {
        return { transactions: all, total: all.length, limit: all.length, offset: 0, has_more: false };
      }
      const limit = Math.min(500, Math.max(1, filter.limit ?? 200));
      const offset = Math.max(0, filter.offset ?? 0);
      const slice = all.slice(offset, offset + limit);
      return { transactions: slice, total: all.length, limit, offset, has_more: offset + slice.length < all.length };
    },
    async createTransaction(owner: string, input: CreateTransactionInput) {
      const items = expandInstallments(input);
      const created: FinanzasTransaction[] = [];
      for (const item of items) {
        const row: FinanzasTransaction & { owner: string } = {
          id: nextId++,
          owner,
          kind: item.kind,
          occurred_at: item.occurred_at,
          description: item.description,
          merchant: item.merchant ?? null,
          category: item.category ?? 'Otros',
          amount: item.amount,
          currency: (item.currency ?? 'ARS').toUpperCase(),
          account_id: item.account_id ?? null,
          transfer_account_id: item.transfer_account_id ?? null,
          card_id: item.card_id ?? null,
          installment_number: item.installment_number ?? null,
          installment_total: item.installment_total ?? null,
          installment_group_id: item.installment_group_id ?? null,
          status: item.status ?? 'confirmed',
          compras_ticket_id: item.compras_ticket_id ?? null,
          source_type: item.source_type ?? 'manual',
          source_ref: item.source_ref ?? null,
          notes: item.notes ?? null,
          rent_confirmed: item.rent_confirmed ?? false,
          partner_split_applied: item.partner_split_applied ?? false,
          partner_split_fee_pct: item.partner_split_fee_pct ?? null,
          partner_split_share_pct: item.partner_split_share_pct ?? null,
          created_at: NOW.toISOString(),
        };
        transactions.push(row);
        created.push(row);
      }
      return { transaction: created[0]!, created };
    },
    async updateTransaction(owner: string, id: number, patch: UpdateTransactionInput) {
      const row = transactions.find((t) => t.owner === owner && t.id === id);
      if (!row) throw new FinanzasError(404, 'Movimiento no encontrado');
      Object.assign(row, patch);
      return row;
    },
    async deleteTransaction(owner: string, id: number) {
      const idx = transactions.findIndex((t) => t.owner === owner && t.id === id);
      if (idx < 0) throw new FinanzasError(404, 'Movimiento no encontrado');
      transactions.splice(idx, 1);
      return { deleted: true };
    },
    async previewImport(owner: string, rows: ParsedImportRow[]): Promise<ImportPreviewItem[]> {
      const ownerRules = rules.filter((r) => r.owner === owner);
      const refs = new Set(
        transactions.filter((t) => t.owner === owner && t.source_ref).map((t) => `${t.source_type}|${t.source_ref}`),
      );
      return rows.map((raw) => {
        const r = applyCategoryRulesToRow(raw, ownerRules);
        return { ...r, duplicate: refs.has(`${r.source_type}|${r.source_ref}`) };
      });
    },
    async commitImport(owner: string, rows: ParsedImportRow[], defaults: { account_id?: number | null; card_id?: number | null } = {}): Promise<ImportCommitResult> {
      const ownerRules = rules.filter((r) => r.owner === owner);
      const refs = new Set(
        transactions.filter((t) => t.owner === owner && t.source_ref).map((t) => `${t.source_type}|${t.source_ref}`),
      );
      let inserted = 0;
      let skipped = 0;
      let reconciled = 0;
      let projected = 0;
      const created: FinanzasTransaction[] = [];
      for (const raw of rows) {
        const r = applyCategoryRulesToRow(raw, ownerRules);
        const cardId = defaults.card_id ?? null;
        const isInst = r.installment_number !== null && r.installment_total !== null && r.installment_total > 1;
        const groupId = isInst
          ? makeInstallmentGroupId({
              cardId,
              description: r.description,
              merchant: r.merchant,
              amount: r.amount,
              currency: r.currency,
              installmentTotal: r.installment_total!,
            })
          : null;

        let saved: FinanzasTransaction | null = null;
        if (isInst && r.kind === 'expense') {
          const settleMonth = monthKey(r.statement_date ?? r.occurred_at);
          const pending = transactions.find(
            (t) =>
              t.owner === owner &&
              t.status === 'pending' &&
              t.kind === 'expense' &&
              t.installment_number === r.installment_number &&
              t.installment_total === r.installment_total &&
              t.card_id === cardId &&
              t.currency.toUpperCase() === r.currency.toUpperCase() &&
              Math.abs(t.amount - r.amount) <= 0.01 &&
              monthKey(t.occurred_at) === settleMonth,
          );
          if (pending) {
            pending.status = 'confirmed';
            pending.source_type = r.source_type;
            pending.source_ref = r.source_ref;
            pending.occurred_at = r.occurred_at;
            pending.description = r.description;
            pending.category = r.category;
            pending.installment_group_id = pending.installment_group_id ?? groupId;
            refs.add(`${r.source_type}|${r.source_ref}`);
            saved = pending;
            reconciled++;
            inserted++;
            created.push(pending);
          }
        }

        if (!saved) {
          const key = `${r.source_type}|${r.source_ref}`;
          if (refs.has(key)) {
            skipped++;
            continue;
          }
          refs.add(key);
          const res = await this.createTransaction(owner, {
            ...r,
            account_id: defaults.account_id ?? null,
            card_id: cardId,
            installment_group_id: groupId,
          });
          saved = res.transaction;
          inserted++;
          created.push(saved);
        }

        if (saved && isInst && groupId && r.kind === 'expense' && r.installment_number! < r.installment_total!) {
          const futures = buildFutureInstallmentRows(r, groupId);
          for (const f of futures) {
            const fKey = `${f.source_type}|${f.source_ref}`;
            if (refs.has(fKey)) continue;
            refs.add(fKey);
            await this.createTransaction(owner, {
              ...f,
              account_id: null,
              card_id: cardId,
              installment_group_id: groupId,
              status: 'pending',
            });
            projected++;
          }
        }
      }
      return { inserted, skipped, reconciled, projected, transactions: created };
    },
    async linkComprasTicket(owner: string, transactionId: number, ticketId: number) {
      const already = transactions.find((t) => t.owner === owner && t.compras_ticket_id === ticketId && t.id !== transactionId);
      if (already) throw new FinanzasError(409, `El ticket #${ticketId} ya está vinculado a otro movimiento`);
      const row = transactions.find((t) => t.owner === owner && t.id === transactionId);
      if (!row) throw new FinanzasError(404, 'Movimiento no encontrado');
      row.compras_ticket_id = ticketId;
      row.status = row.status === 'pending' ? 'confirmed' : 'reconciled';
      return row;
    },
    async syncComprasTickets(owner: string, opts: SyncComprasOptions = {}): Promise<SyncComprasResult> {
      const sourceTickets = opts.tickets ?? tickets;
      const forceSet = new Set(opts.force_import_ticket_ids ?? []);
      let linked = 0;
      const created: FinanzasTransaction[] = [];
      if (opts.confirm_links) {
        for (const pair of opts.confirm_links) {
          const upd = await this.linkComprasTicket!(owner, pair.transaction_id, pair.ticket_id);
          linked++;
          created.push(upd);
        }
      }
      const existing = transactions.filter((t) => t.owner === owner);
      const linkedSet = new Set(existing.map((t) => t.compras_ticket_id).filter((id): id is number => id !== null));
      let imported = 0;
      let skipped = 0;
      let needs_confirmation = 0;
      const warnings: SyncComprasResult['warnings'] = [];
      const candidates: SyncComprasCandidate[] = [];
      for (const t of sourceTickets) {
        if (linkedSet.has(t.id)) {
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
          const reason = `Coincide con "${similar.description}"`;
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
        const res = await this.createTransaction(owner, {
          kind: 'expense',
          occurred_at: t.date,
          description: `Compra ${t.store_code} (ticket #${t.id})`,
          merchant: t.store_code,
          category: 'Supermercado',
          amount: total,
          currency: 'ARS',
          status: 'confirmed',
          compras_ticket_id: t.id,
          source_type: 'compras_ticket',
          source_ref: makeSourceRef('compras_ticket', [t.id]),
        });
        imported++;
        created.push(res.transaction);
        existing.push({ ...res.transaction, owner });
        linkedSet.add(t.id);
      }
      return { imported, skipped, linked, needs_confirmation, warnings, candidates, transactions: created };
    },
    async createRecurring(owner: string, input: CreateRecurringInput) {
      const row: FinanzasRecurringRule & { owner: string } = {
        id: nextId++,
        owner,
        name: input.name,
        kind: input.kind ?? 'expense',
        category: input.category ?? 'Servicios',
        amount: input.amount,
        currency: input.currency ?? 'ARS',
        day_of_month: input.day_of_month,
        account_id: input.account_id ?? null,
        card_id: input.card_id ?? null,
        active: input.active ?? true,
        notes: input.notes ?? null,
      };
      recurring.push(row);
      return row;
    },
    async updateRecurring(owner: string, id: number, patch: UpdateRecurringInput) {
      const row = recurring.find((r) => r.owner === owner && r.id === id);
      if (!row) throw new FinanzasError(404, 'Regla no encontrada');
      Object.assign(row, patch);
      return row;
    },
    async deleteRecurring(owner: string, id: number) {
      const idx = recurring.findIndex((r) => r.owner === owner && r.id === id);
      if (idx < 0) throw new FinanzasError(404, 'Regla no encontrada');
      recurring.splice(idx, 1);
      return { deleted: true };
    },
    async listPositions(owner: string) {
      return positions.filter((p) => p.owner === owner);
    },
    async createPosition(owner: string, input: CreatePositionInput) {
      const row: FinanzasPosition & { owner: string } = {
        id: nextId++,
        owner,
        platform: input.platform,
        symbol: input.symbol.toUpperCase(),
        name: input.name,
        asset_type: input.asset_type,
        quantity: input.quantity,
        avg_cost: input.avg_cost ?? 0,
        current_price: input.current_price ?? 0,
        currency: input.currency ?? 'ARS',
        updated_at: NOW.toISOString(),
        notes: input.notes ?? null,
      };
      positions.push(row);
      return row;
    },
    async updatePosition(owner: string, id: number, patch: UpdatePositionInput) {
      const row = positions.find((p) => p.owner === owner && p.id === id);
      if (!row) throw new FinanzasError(404, 'Posición no encontrada');
      Object.assign(row, patch);
      return row;
    },
    async upsertPositions(owner: string, list: CreatePositionInput[]) {
      let inserted = 0;
      let updated = 0;
      const saved: FinanzasPosition[] = [];
      for (const input of list) {
        const sym = input.symbol.toUpperCase();
        const existing = positions.find((p) => p.owner === owner && p.platform === input.platform && p.symbol.toUpperCase() === sym);
        if (existing) {
          existing.quantity = input.quantity;
          existing.current_price = input.current_price ?? existing.current_price;
          existing.name = input.name;
          existing.asset_type = input.asset_type;
          existing.currency = (input.currency ?? existing.currency).toUpperCase();
          existing.notes = input.notes ?? null;
          existing.updated_at = NOW.toISOString();
          saved.push(existing);
          updated++;
        } else {
          const created = await this.createPosition(owner, input);
          saved.push(created);
          inserted++;
        }
      }
      return { inserted, updated, positions: saved };
    },
    async deletePosition(owner: string, id: number) {
      const idx = positions.findIndex((p) => p.owner === owner && p.id === id);
      if (idx < 0) throw new FinanzasError(404, 'Posición no encontrada');
      positions.splice(idx, 1);
      return { deleted: true };
    },
    async upsertBudget(owner: string, input: UpsertBudgetInput) {
      let row = budgets.find((b) => b.owner === owner && b.category === input.category);
      if (row) {
        row.limit_ars = input.limit_ars;
        row.active = input.active ?? true;
        return row;
      }
      row = { id: nextId++, owner, category: input.category, limit_ars: input.limit_ars, active: input.active ?? true };
      budgets.push(row);
      return row;
    },
    async deleteBudget(owner: string, id: number) {
      const idx = budgets.findIndex((b) => b.owner === owner && b.id === id);
      if (idx < 0) throw new FinanzasError(404, 'Presupuesto no encontrado');
      budgets.splice(idx, 1);
      return { deleted: true };
    },
    async projectInstallments(owner: string) {
      const list = transactions.filter((t) => t.owner === owner && t.kind === 'expense' && t.installment_number && t.installment_total && t.installment_total > 1);
      const groupsMap = new Map<string, FinanzasTransaction[]>();
      for (const tx of list) {
        const gid = tx.installment_group_id || makeInstallmentGroupId({ cardId: tx.card_id, description: tx.description, merchant: tx.merchant, amount: tx.amount, currency: tx.currency, installmentTotal: tx.installment_total! });
        const arr = groupsMap.get(gid) ?? [];
        arr.push(tx);
        groupsMap.set(gid, arr);
      }
      let created = 0;
      let skipped = 0;
      for (const [gid, arr] of groupsMap.entries()) {
        const existingNums = new Set(arr.map((t) => t.installment_number!));
        const latest = arr.sort((a, b) => (b.installment_number ?? 0) - (a.installment_number ?? 0))[0]!;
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
            installment_total: latest.installment_total,
            source_type: latest.source_type,
            source_ref: baseRef,
          },
          gid,
        );
        for (const f of futures) {
          if (existingNums.has(f.installment_number!)) {
            skipped++;
            continue;
          }
          await this.createTransaction(owner, { ...f, card_id: latest.card_id, status: 'pending' });
          created++;
        }
      }
      return { groups: groupsMap.size, created, skipped };
    },
    async bulkUpdateTransactions(owner: string, ids: number[], patch: BulkUpdateTransactionsPatch) {
      let updated = 0;
      for (const tx of transactions) {
        if (tx.owner !== owner || !ids.includes(tx.id)) continue;
        if (patch.category !== undefined) tx.category = patch.category;
        if (patch.kind !== undefined) tx.kind = patch.kind;
        if (patch.status !== undefined) tx.status = patch.status;
        updated++;
      }
      return { updated };
    },
    async listRules(owner: string) {
      return rules.filter((r) => r.owner === owner).sort((a, b) => a.priority - b.priority || a.id - b.id);
    },
    async createRule(owner: string, input: CreateCategoryRuleInput) {
      const pattern = input.pattern.trim().toLowerCase();
      if (rules.some((r) => r.owner === owner && r.pattern === pattern)) {
        throw new FinanzasError(409, 'Ya existe una regla para ese patrón');
      }
      const row: FinanzasCategoryRule & { owner: string } = {
        id: nextId++,
        owner,
        pattern,
        category: input.category.trim(),
        kind: input.kind ?? null,
        priority: input.priority ?? 100,
        active: input.active ?? true,
        created_at: NOW.toISOString(),
      };
      rules.push(row);
      return row;
    },
    async updateRule(owner: string, id: number, patch: UpdateCategoryRuleInput) {
      const row = rules.find((r) => r.owner === owner && r.id === id);
      if (!row) throw new FinanzasError(404, 'Regla no encontrada');
      if (patch.pattern !== undefined) row.pattern = patch.pattern.trim().toLowerCase();
      if (patch.category !== undefined) row.category = patch.category.trim();
      if (patch.kind !== undefined) row.kind = patch.kind;
      if (patch.priority !== undefined) row.priority = patch.priority;
      if (patch.active !== undefined) row.active = patch.active;
      return row;
    },
    async deleteRule(owner: string, id: number) {
      const idx = rules.findIndex((r) => r.owner === owner && r.id === id);
      if (idx < 0) throw new FinanzasError(404, 'Regla no encontrada');
      rules.splice(idx, 1);
      return { deleted: true };
    },
    async applyRulesToExisting(owner: string, opts: { onlyUncategorized?: boolean } = {}) {
      const active = rules.filter((r) => r.owner === owner && r.active);
      if (!active.length) return { updated: 0, checked: 0 };
      const candidates = transactions.filter(
        (t) => t.owner === owner && (!opts.onlyUncategorized || !t.category || t.category === 'Otros'),
      );
      let updated = 0;
      for (const tx of candidates) {
        const next = applyCategoryRulesToRow(tx, active);
        if (next.category !== tx.category || next.kind !== tx.kind) {
          tx.category = next.category;
          tx.kind = next.kind;
          updated++;
        }
      }
      return { updated, checked: candidates.length };
    },
  };
}

function makeApp(
  authCfg: WebAuthConfig,
  access: { enabled: boolean; ownerKey?: string; ownerEmail?: string; ownerId?: string; allowTokenOwner?: boolean },
  store: FinanzasStore,
  fetcher?: typeof fetch,
  comprasAccess = access,
) {
  return buildApp(
    { db: async () => true, queue: async () => true },
    {
      startedAt: NOW,
      version: 'test',
      web: {
        auth: createWebAuthenticator(authCfg),
        store: new FakeStore(),
        compras: { access: comprasAccess },
        finanzas: { access, store, ...(fetcher ? { fetcher } : {}) },
        ai: new FakeAi(),
        messenger: new FakeMessenger(),
        logger: silentLogger,
        config: { timezone: 'America/Argentina/Buenos_Aires', confidenceThreshold: 0.75, dataDir: './data' },
        enqueueCapture: async () => undefined,
        now: () => NOW,
      },
    },
  );
}

describe('finanzas API & security', () => {
  it('registers #finanzas route in hash router', () => {
    expect(parseHash('#finanzas')).toEqual({ name: 'finanzas' });
  });

  it('rejects unauthenticated requests (401), mutations without CSRF (403), and scope=work (403)', async () => {
    const store = makeMemoryFinanzasStore();
    const app = makeApp(
      { mode: 'token', token: TOKEN },
      { enabled: true, ownerId: 'owner-test', allowTokenOwner: true },
      store,
    );

    const noAuth = await app.request('/api/finanzas?scope=personal');
    expect(noAuth.status).toBe(401);

    const noCsrf = await app.request('/api/finanzas/accounts?scope=personal', {
      method: 'POST',
      headers: { Cookie: COOKIE, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ICBC', institution: 'ICBC', kind: 'bank' }),
    });
    expect(noCsrf.status).toBe(403);

    const workScope = await app.request('/api/finanzas?scope=work', {
      headers: { Cookie: COOKIE, ...CSRF },
    });
    expect(workScope.status).toBe(403);

    const ok = await app.request('/api/finanzas?scope=personal', {
      headers: { Cookie: COOKIE, ...CSRF },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Cache-Control')).toContain('no-store');
  });

  it('enforces Cloudflare ownerKey isolation (403 for different email)', async () => {
    const kp = makeKeyPair('k1');
    const auth = createWebAuthenticator({
      mode: 'cloudflare',
      cloudflare: {
        teamDomain: TEAM,
        aud: AUD,
        allowedEmails: [OWNER_EMAIL, OTHER_EMAIL],
        getKeys: async () => [kp.jwk],
      },
    });
    const store = makeMemoryFinanzasStore();
    const app = buildApp(
      { db: async () => true, queue: async () => true },
      {
        startedAt: NOW,
        version: 'test',
        web: {
          auth,
          store: new FakeStore(),
          finanzas: { access: { enabled: true, ownerKey: OWNER_KEY }, store },
          ai: new FakeAi(),
          messenger: new FakeMessenger(),
          logger: silentLogger,
          config: { timezone: 'America/Argentina/Buenos_Aires', confidenceThreshold: 0.75, dataDir: './data' },
          enqueueCapture: async () => undefined,
          now: () => NOW,
        },
      },
    );

    const exp = Math.floor(Date.now() / 1000) + 600;
    const otherJwt = signJwt(kp.privateKey, 'k1', {
      email: OTHER_EMAIL,
      aud: [AUD],
      iss: `https://${TEAM}`,
      exp,
    });
    const denied = await app.request('/api/finanzas?scope=personal', {
      headers: { 'Cf-Access-Jwt-Assertion': otherJwt, ...CSRF },
    });
    expect(denied.status).toBe(403);

    const ownerJwt = signJwt(kp.privateKey, 'k1', {
      email: OWNER_EMAIL,
      aud: [AUD],
      iss: `https://${TEAM}`,
      exp,
    });
    const allowed = await app.request('/api/finanzas?scope=personal', {
      headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, ...CSRF },
    });
    expect(allowed.status).toBe(200);
  });

  it('blocks ticket operations when Compras is disabled or has another owner', async () => {
    for (const other of [{ enabled: false }, { enabled: true, ownerId: 'other', allowTokenOwner: true }]) {
      const app = makeApp({ mode: 'token', token: TOKEN }, { enabled: true, ownerId: 'owner-test', allowTokenOwner: true }, makeMemoryFinanzasStore(), undefined, other);
      for (const action of ['sync-compras', 'link-ticket']) {
        const res = await app.request('/api/finanzas/transactions/' + action, { method: 'POST', headers: { Cookie: COOKIE, 'Content-Type': 'application/json', ...CSRF }, body: '{}' });
        expect(res.status).toBe(403);
      }
    }
  });

  it('handles seed-defaults, idempotent CSV import, and compras ticket sync with duplicate warning', async () => {
    const store = makeMemoryFinanzasStore([
      { id: 42, store_code: 'COTO', date: '2026-12-10', total: 45230.5, lines_total: 45230.5 },
    ]);
    const app = makeApp(
      { mode: 'token', token: TOKEN },
      { enabled: true, ownerId: 'owner-test', allowTokenOwner: true },
      store,
    );
    const headers = { Cookie: COOKIE, 'Content-Type': 'application/json', ...CSRF };

    // Seed defaults
    const seed1 = await app.request('/api/finanzas/accounts/seed-defaults?scope=personal', { method: 'POST', headers, body: '{}' });
    expect(seed1.status).toBe(201);
    const seed2 = await app.request('/api/finanzas/accounts/seed-defaults?scope=personal', { method: 'POST', headers, body: '{}' });
    expect(seed2.status).toBe(200);
    expect((await seed2.json() as Record<string, unknown>).alreadyInitialized).toBe(true);

    // CSV import commit twice -> idempotent
    const csv = 'fecha,descripcion,monto,moneda\n2026-12-10,Coto Suc 123,-45230.50,ARS';
    const commit1 = await app.request('/api/finanzas/import/commit?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ format: 'csv', content: csv }),
    });
    expect(commit1.status).toBe(201);
    expect((await commit1.json() as Record<string, unknown>).inserted).toBe(1);

    const preview2 = await app.request('/api/finanzas/import/preview?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ format: 'csv', content: csv }),
    });
    expect((await preview2.json() as Record<string, unknown>).duplicates).toBe(1);

    const commit2 = await app.request('/api/finanzas/import/commit?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ format: 'csv', content: csv }),
    });
    expect((await commit2.json() as Record<string, unknown>).skipped).toBe(1);

    // Sync compras tickets -> detects similar CSV expense and asks for link confirmation WITHOUT duplicating
    const sync1 = await app.request('/api/finanzas/transactions/sync-compras?scope=personal', {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(sync1.status).toBe(200);
    const syncBody1 = (await sync1.json()) as SyncComprasResult;
    expect(syncBody1.imported).toBe(0);
    expect(syncBody1.needs_confirmation).toBe(1);
    expect(syncBody1.warnings).toHaveLength(1);
    expect(syncBody1.candidates).toHaveLength(1);

    // Confirm link -> links ticket #42 to existing CSV transaction without creating a duplicate
    const cand = syncBody1.candidates![0]!;
    const linkRes = await app.request('/api/finanzas/transactions/link-ticket?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ transaction_id: cand.similar_tx_id, ticket_id: cand.ticket_id }),
    });
    expect(linkRes.status).toBe(200);
    const linkedTx = ((await linkRes.json()) as { transaction: FinanzasTransaction }).transaction;
    expect(linkedTx.compras_ticket_id).toBe(42);
    expect(linkedTx.status).toBe('reconciled');

    // Only 1 transaction exists (no double-counting!)
    const txAfterLink = (await (await app.request('/api/finanzas/transactions?scope=personal', { headers })).json()) as {
      transactions: FinanzasTransaction[];
    };
    expect(txAfterLink.transactions).toHaveLength(1);

    // Sync again -> skipped, 0 candidates
    const sync2 = await app.request('/api/finanzas/transactions/sync-compras?scope=personal', {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect((await sync2.json() as Record<string, unknown>).skipped).toBe(1);
  });

  it('soporta subida multipart (preview + commit idempotente + seguridad)', async () => {
    const store = makeMemoryFinanzasStore();
    const app = makeApp(
      { mode: 'token', token: TOKEN },
      { enabled: true, ownerId: 'owner-test', allowTokenOwner: true },
      store,
    );

    const mpCsv = [
      'INITIAL_BALANCE;CREDITS;DEBITS;FINAL_BALANCE',
      '1.000,00;500,00;-200,00;1.300,00',
      'RELEASE_DATE;TRANSACTION_TYPE;REFERENCE_ID;TRANSACTION_NET_AMOUNT;PARTIAL_BALANCE',
      '01-12-2026;Rendimientos ;777001;500,00;1.500,00',
      '02-12-2026;Pago con QR Kiosco;777002;-200,00;1.300,00',
    ].join('\n');

    const makeForm = (csvText: string, parser = 'auto') => {
      const fd = new FormData();
      fd.append('file', new File([csvText], 'account_statement.csv', { type: 'text/csv' }));
      fd.append('parser', parser);
      return fd;
    };

    const mpHeaders = { Cookie: COOKIE, ...CSRF };

    // Reject scope=work
    const workRes = await app.request('/api/finanzas/import/file/preview?scope=work', {
      method: 'POST',
      headers: mpHeaders,
      body: makeForm(mpCsv),
    });
    expect(workRes.status).toBe(403);

    // Reject missing CSRF header
    const noCsrf = await app.request('/api/finanzas/import/file/preview?scope=personal', {
      method: 'POST',
      headers: { Cookie: COOKIE },
      body: makeForm(mpCsv),
    });
    expect(noCsrf.status).toBe(403);

    // Preview OK
    const preview1 = await app.request('/api/finanzas/import/file/preview?scope=personal', {
      method: 'POST',
      headers: mpHeaders,
      body: makeForm(mpCsv),
    });
    expect(preview1.status).toBe(200);
    const p1Body = await preview1.json() as Record<string, unknown>;
    expect(p1Body.detected_format).toBe('mercado-pago');
    expect(p1Body.kind).toBe('transactions');
    expect(p1Body.total).toBe(2);
    expect(p1Body.duplicates).toBe(0);

    // Commit twice -> idempotent
    const commit1 = await app.request('/api/finanzas/import/file/commit?scope=personal', {
      method: 'POST',
      headers: mpHeaders,
      body: makeForm(mpCsv),
    });
    expect(commit1.status).toBe(201);
    expect((await commit1.json() as Record<string, unknown>).inserted).toBe(2);

    const commit2 = await app.request('/api/finanzas/import/file/commit?scope=personal', {
      method: 'POST',
      headers: mpHeaders,
      body: makeForm(mpCsv),
    });
    expect(commit2.status).toBe(201);
    const c2Body = await commit2.json() as Record<string, unknown>;
    expect(c2Body.inserted).toBe(0);
    expect(c2Body.skipped).toBe(2);

    // Empty file -> 400
    const emptyFd = new FormData();
    emptyFd.append('file', new File([''], 'empty.csv', { type: 'text/csv' }));
    const emptyRes = await app.request('/api/finanzas/import/file/preview?scope=personal', {
      method: 'POST',
      headers: mpHeaders,
      body: emptyFd,
    });
    expect(emptyRes.status).toBe(400);

    // Oversized file (> 10 MB) -> 413
    const bigFd = new FormData();
    bigFd.append('file', new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.csv', { type: 'text/csv' }));
    const bigRes = await app.request('/api/finanzas/import/file/preview?scope=personal', {
      method: 'POST',
      headers: mpHeaders,
      body: bigFd,
    });
    expect(bigRes.status).toBe(413);
  });

  it('soporta reglas de categorización, apply, bulk edit, market refresh y proyección de cuotas', async () => {
    const store = makeMemoryFinanzasStore();
    const mockFetcher: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/bolsa')) return new Response(JSON.stringify({ compra: 1280, venta: 1320 }), { status: 200 });
      if (url.includes('/contadoconliqui')) return new Response(JSON.stringify({ compra: 1330, venta: 1370 }), { status: 200 });
      if (url.includes('binance.com')) return new Response(JSON.stringify({ symbol: 'BTCUSDT', price: '98000' }), { status: 200 });
      if (url.includes('yahoo.com')) return new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: 40000 } }] } }), { status: 200 });
      return new Response('{}', { status: 404 });
    };

    const app = makeApp(
      { mode: 'token', token: TOKEN },
      { enabled: true, ownerId: 'owner-test', allowTokenOwner: true },
      store,
      mockFetcher,
    );
    const headers = { Cookie: COOKIE, 'Content-Type': 'application/json', ...CSRF };

    // Security checks on new routes
    expect((await app.request('/api/finanzas/rules?scope=work', { headers })).status).toBe(403);
    expect((await app.request('/api/finanzas/market/refresh?scope=personal', { method: 'POST', headers: { Cookie: COOKIE } })).status).toBe(403);

    // Create rule
    const rCreate = await app.request('/api/finanzas/rules?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ pattern: 'delyfrutas', category: 'Verdulería', priority: 10 }),
    });
    expect(rCreate.status).toBe(201);
    const rule = await rCreate.json() as Record<string, unknown>;

    // CSV import automatically applies the rule
    const csv = 'fecha,descripcion,monto,moneda\n2026-12-10,DelyFrutas Suc 1,-12000,ARS\n2026-12-11,Comercio Generico,-5000,ARS';
    const commitRes = await app.request('/api/finanzas/import/commit?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ format: 'csv', content: csv }),
    });
    expect(commitRes.status).toBe(201);

    const txListRes = await app.request('/api/finanzas/transactions?scope=personal', { headers });
    const txs = (await txListRes.json() as Record<string, unknown>).transactions as FinanzasTransaction[];
    expect(txs.find((t) => t.description.includes('DelyFrutas'))?.category).toBe('Verdulería');

    // Bulk update both transactions
    const bulkRes = await app.request('/api/finanzas/transactions/bulk?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ids: txs.map((t) => t.id), status: 'reconciled' }),
    });
    expect(bulkRes.status).toBe(200);
    expect((await bulkRes.json() as Record<string, unknown>).updated).toBe(2);

    // Rule apply to existing
    await app.request('/api/finanzas/rules?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ pattern: 'generico', category: 'Compras', priority: 20 }),
    });
    const applyRes = await app.request('/api/finanzas/rules/apply?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ onlyUncategorized: true }),
    });
    expect(applyRes.status).toBe(200);
    expect((await applyRes.json() as Record<string, unknown>).updated).toBe(1);

    // Delete rule
    const delRule = await app.request(`/api/finanzas/rules/${rule.id}?scope=personal`, { method: 'DELETE', headers });
    expect(delRule.status).toBe(200);

    // Project missing installments
    await store.createTransaction('owner-test', {
      kind: 'expense',
      occurred_at: '2026-12-01',
      description: 'TIENDA X 02/04',
      amount: 10000,
      currency: 'ARS',
      installment_number: 2,
      installment_total: 4,
      source_type: 'card_statement',
      source_ref: 'cs:tiendax:2',
    });
    const projRes = await app.request('/api/finanzas/installments/project?scope=personal', {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(projRes.status).toBe(200);
    expect((await projRes.json() as Record<string, unknown>).created).toBe(2); // 03/04 y 04/04

    // Market refresh updates MEP and positions
    await store.createPosition('owner-test', { platform: 'Binance', symbol: 'BTC', name: 'Bitcoin', asset_type: 'cripto', quantity: 0.1, current_price: 90000, currency: 'USD' });
    await store.createPosition('owner-test', { platform: 'Balanz', symbol: 'SPY', name: 'SPY', asset_type: 'cedear', quantity: 2, current_price: 35000, currency: 'ARS' });

    const refreshRes = await app.request('/api/finanzas/market/refresh?scope=personal', {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(refreshRes.status).toBe(200);
    const refreshBody = await refreshRes.json() as Record<string, unknown>;
    expect(refreshBody.usd_rate).toBe(1300);
    expect(refreshBody.updated).toBe(2);

    const ov = await (await app.request('/api/finanzas?scope=personal', { headers })).json() as ReturnType<typeof buildFinanzasOverview>;
    expect(ov.settings.usd_rate).toBe(1300);
    expect(ov.history).toHaveLength(6);
    expect(ov.portfolio_breakdown.by_platform).toHaveLength(2);
  });

  it('expone GET /insights, POST /simulate y POST /ask con auth, scope=work 403, CSRF y anonimización', async () => {
    const store = makeMemoryFinanzasStore();
    const capturedPrompts: Array<{ system: string; user: string }> = [];
    const mockAi = new FakeAi();
    mockAi.answer = async (req) => {
      capturedPrompts.push({ system: req.system, user: req.user });
      return 'Tu ahorro neto este mes fue de $600.000 (US$500).';
    };

    const app = buildApp(
      { db: async () => true, queue: async () => true },
      {
        startedAt: NOW,
        version: 'test',
        web: {
          auth: createWebAuthenticator({ mode: 'token', token: TOKEN }),
          store: new FakeStore(),
          finanzas: { access: { enabled: true, ownerId: 'owner-test', allowTokenOwner: true }, store },
          ai: mockAi,
          messenger: new FakeMessenger(),
          logger: silentLogger,
          config: { timezone: 'America/Argentina/Buenos_Aires', confidenceThreshold: 0.75, dataDir: './data' },
          enqueueCapture: async () => undefined,
          now: () => NOW,
        },
      },
    );

    const headers = { Cookie: COOKIE, 'Content-Type': 'application/json', ...CSRF };

    // Datos sintéticos con PII que NO debe llegar al LLM
    await store.createAccount('owner-test', { name: 'Cuenta CBU 0009998887776665554443', institution: 'Banco Demo', kind: 'bank', initial_balance: 500_000 });
    await store.createTransaction('owner-test', {
      kind: 'income',
      occurred_at: '2026-12-01',
      description: 'Sueldo',
      category: 'Ingresos',
      amount: 1_200_000,
    });
    await store.createTransaction('owner-test', {
      kind: 'expense',
      occurred_at: '2026-12-05',
      description: 'Spotify Premium',
      merchant: 'Spotify',
      category: 'Suscripciones',
      amount: 10_000,
    });
    await store.createTransaction('owner-test', {
      kind: 'transfer',
      occurred_at: '2026-12-06',
      description: 'Transferencia enviada a Tercero Ficticio DNI 33444555',
      merchant: 'Tercero Ficticio',
      category: 'Transferencias',
      amount: 150_000,
    });

    // Auth required
    expect((await app.request('/api/finanzas/insights?month=2026-12&scope=personal')).status).toBe(401);
    // Work scope rejected
    expect((await app.request('/api/finanzas/insights?month=2026-12&scope=work', { headers })).status).toBe(403);
    // CSRF required on mutations
    expect(
      (
        await app.request('/api/finanzas/simulate?scope=personal', {
          method: 'POST',
          headers: { Cookie: COOKIE, 'Content-Type': 'application/json' },
          body: JSON.stringify({ amount_ars: 120_000, installments: 6 }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request('/api/finanzas/ask?scope=personal', {
          method: 'POST',
          headers: { Cookie: COOKIE, 'Content-Type': 'application/json' },
          body: JSON.stringify({ question: '¿Cómo voy este mes?' }),
        })
      ).status,
    ).toBe(403);

    // GET /insights
    const insRes = await app.request('/api/finanzas/insights?month=2026-12&scope=personal', { headers });
    expect(insRes.status).toBe(200);
    expect(insRes.headers.get('Cache-Control')).toContain('no-store');
    const ins = await insRes.json() as { month: string; detected_subscriptions: { pattern: string }[] };
    expect(ins.month).toBe('2026-12');
    expect(ins.detected_subscriptions.some((s: { pattern: string }) => s.pattern === 'spotify')).toBe(true);
    expect(capturedPrompts).toHaveLength(0); // 100% local, no LLM call

    // POST /simulate
    const simRes = await app.request('/api/finanzas/simulate?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ amount_ars: 180_000, installments: 6, month: '2026-12' }),
    });
    expect(simRes.status).toBe(200);
    const sim = await simRes.json() as Record<string, unknown>;
    expect(sim.monthly_ars).toBe(30_000);
    expect(sim.verdict).toBe('viable');

    // POST /ask (work scope 403)
    const askWork = await app.request('/api/finanzas/ask?scope=work', {
      method: 'POST',
      headers,
      body: JSON.stringify({ question: '¿Cómo voy?' }),
    });
    expect(askWork.status).toBe(403);

    // POST /ask (ok + anonymized)
    const askRes = await app.request('/api/finanzas/ask?scope=personal', {
      method: 'POST',
      headers,
      body: JSON.stringify({ question: '¿Cuánto ahorré este mes?', month: '2026-12' }),
    });
    expect(askRes.status).toBe(200);
    expect(askRes.headers.get('Cache-Control')).toContain('no-store');
    const askBody = await askRes.json() as Record<string, unknown>;
    expect(askBody.answer).toContain('$600.000');
    expect(askBody.provider).toBeDefined();
    expect(askBody.privacyNote).toContain('anonimizado');
    expect(capturedPrompts).toHaveLength(1);
    expect(capturedPrompts[0]!.user).not.toContain('Tercero Ficticio');
    expect(capturedPrompts[0]!.user).not.toContain('33444555');
    expect(capturedPrompts[0]!.user).not.toContain('0009998887776665554443');
  });

  it('soporta paginación más allá de 500 movimientos, ajustes personales sin reclasificación y commitImport atómico con rollback', async () => {
    const store = makeMemoryFinanzasStore();
    const app = makeApp(
      { mode: 'token', token: TOKEN },
      { enabled: true, ownerId: 'owner-test', allowTokenOwner: true },
      store,
    );
    const headers = { Cookie: COOKIE, 'Content-Type': 'application/json', ...CSRF };

    // Crear 520 movimientos para verificar paginación y superación del límite 500 en /insights
    for (let i = 1; i <= 520; i++) {
      await store.createTransaction('owner-test', {
        kind: 'expense',
        occurred_at: '2026-12-01',
        description: `Gasto ${i}`,
        category: i === 520 ? 'Salud' : 'Otros',
        amount: 1000,
        currency: 'ARS',
      });
    }

    const pageRes = await app.request('/api/finanzas/transactions?month=2026-12&limit=200&offset=400&scope=personal', { headers });
    expect(pageRes.status).toBe(200);
    const page = (await pageRes.json()) as FinanzasTxPage;
    expect(page.total).toBe(520);
    expect(page.transactions).toHaveLength(120);
    expect(page.has_more).toBe(false);

    // Ajustes personales via PUT /settings
    const setRes = await app.request('/api/finanzas/settings?scope=personal', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        savings_goal_min: 500_000,
        savings_goal_max: 600_000,
        rent_confirmed_only: true,
        partner_split: { enabled: true, fee_pct: 10, share_pct: 50, fee_label: null },
        mp_reserve: { mode: 'manual', amount_ars: 150_000, account_id: null, include_in_available: false, include_in_net_worth: true, label: 'Reserva MP Me' },
      }),
    });
    expect(setRes.status).toBe(200);

    // Confirmar alquiler en UN solo movimiento (no reclasifica los otros 519)
    const firstTx = page.transactions[0]!;
    const patchRes = await app.request(`/api/finanzas/transactions/${firstTx.id}?scope=personal`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ rent_confirmed: true }),
    });
    expect(patchRes.status).toBe(200);
    const ovRes = await app.request('/api/finanzas?month=2026-12&scope=personal', { headers });
    const ov = (await ovRes.json()) as {
      kpis: { gross_worth_ars: number };
      personal_summary: {
        rent_confirmed_count: number;
        rent_confirmed_month_ars: number;
        mp_reserve: { amount_ars: number };
      };
    };
    expect(ov.personal_summary.rent_confirmed_count).toBe(1);
    expect(ov.personal_summary.rent_confirmed_month_ars).toBe(1000);
    expect(ov.personal_summary.mp_reserve.amount_ars).toBe(150_000);
    expect(ov.kpis.gross_worth_ars).toBe(150_000);

    // Verificar atomicidad de PgFinanzasStore.commitImport: BEGIN -> error en fila 2 -> ROLLBACK (sin COMMIT)
    const executedSql: string[] = [];
    let insertCount = 0;
    const fakeClient = {
      query: async (sql: string) => {
        const trimmed = sql.trim();
        executedSql.push(trimmed.split(/\s+/)[0]!.toUpperCase());
        if (trimmed.startsWith('SELECT * FROM finanzas.category_rules')) return { rows: [] };
        if (trimmed.startsWith('INSERT INTO finanzas.transactions')) {
          insertCount++;
          if (insertCount === 2) {
            throw Object.assign(new Error('FK violation'), { code: '23503' });
          }
          return {
            rows: [
              {
                id: 1,
                kind: 'expense',
                occurred_at: '2026-12-01',
                description: 'Fila 1',
                merchant: null,
                category: 'Otros',
                amount: 1000,
                currency: 'ARS',
                account_id: null,
                transfer_account_id: null,
                card_id: null,
                installment_number: null,
                installment_total: null,
                installment_group_id: null,
                status: 'confirmed',
                compras_ticket_id: null,
                source_type: 'csv',
                source_ref: 'ref-1',
                notes: null,
                rent_confirmed: false,
                partner_split_applied: false,
                partner_split_fee_pct: null,
                partner_split_share_pct: null,
                created_at: NOW.toISOString(),
              },
            ],
          };
        }
        return { rows: [] };
      },
      release: () => undefined,
    };
    const fakePool = { connect: async () => fakeClient } as unknown as Pool;
    const pgStore = new PgFinanzasStore(fakePool);
    await expect(
      pgStore.commitImport('owner-test', [
        {
          occurred_at: '2026-12-01',
          description: 'Fila 1',
          merchant: null,
          category: 'Otros',
          amount: 1000,
          currency: 'ARS',
          kind: 'expense',
          installment_number: null,
          installment_total: null,
          source_type: 'csv',
          source_ref: 'ref-1',
        },
        {
          occurred_at: '2026-12-02',
          description: 'Fila 2 falla',
          merchant: null,
          category: 'Otros',
          amount: 2000,
          currency: 'ARS',
          kind: 'expense',
          installment_number: null,
          installment_total: null,
          source_type: 'csv',
          source_ref: 'ref-2',
        },
      ]),
    ).rejects.toMatchObject({ status: 400 });
    expect(executedSql).toContain('BEGIN');
    expect(executedSql).toContain('ROLLBACK');
    expect(executedSql).not.toContain('COMMIT');
  });
});
