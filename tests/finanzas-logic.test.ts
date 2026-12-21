import { describe, expect, it } from 'vitest';
import {
  addMonthsIso,
  applyCategoryRulesToRow,
  buildFinanzasOverview,
  buildFutureInstallmentRows,
  calculatePartnerSplit,
  expandInstallments,
  findPossibleDuplicates,
  findSimilarExpenseForTicket,
  makeInstallmentGroupId,
  parseFinanzasCsv,
  parseIcbcText,
} from '../src/finanzas/logic.js';
import type { FinanzasDataset } from '../src/finanzas/types.js';

function emptyDataset(): FinanzasDataset {
  return {
    settings: { usd_rate: 1000, monthly_income_goal: 0, savings_goal: 0 },
    accounts: [],
    cards: [],
    transactions: [],
    recurring_rules: [],
    positions: [],
    budgets: [],
  };
}

describe('finanzas logic', () => {
  it('excludes transfer and card_payment from monthly expenses and calculates ARS/USD net worth', () => {
    const ds = emptyDataset();
    ds.accounts = [
      {
        id: 1,
        name: 'ICBC ARS',
        institution: 'ICBC',
        kind: 'bank',
        currency: 'ARS',
        initial_balance: 500_000,
        active: true,
        notes: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 2,
        name: 'Mercado Pago',
        institution: 'Mercado Pago',
        kind: 'wallet',
        currency: 'ARS',
        initial_balance: 100_000,
        active: true,
        notes: null,
        created_at: '2026-12-01T00:00:00Z',
      },
    ];
    ds.cards = [
      {
        id: 10,
        name: 'Visa ICBC',
        institution: 'ICBC',
        network: 'Visa',
        last4: '1234',
        closing_day: 25,
        due_day: 5,
        limit_ars: 1_000_000,
        limit_usd: null,
        payment_account_id: 1,
        active: true,
        created_at: '2026-12-01T00:00:00Z',
      },
    ];
    ds.transactions = [
      {
        id: 1,
        kind: 'income',
        occurred_at: '2026-12-01',
        description: 'Sueldo',
        merchant: null,
        category: 'Ingresos',
        amount: 1_000_000,
        currency: 'ARS',
        account_id: 1,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 2,
        kind: 'expense',
        occurred_at: '2026-12-05',
        description: 'Supermercado',
        merchant: 'COTO',
        category: 'Supermercado',
        amount: 150_000,
        currency: 'ARS',
        account_id: 2,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '2026-12-05T00:00:00Z',
      },
      {
        id: 3,
        kind: 'transfer',
        occurred_at: '2026-12-06',
        description: 'ICBC -> MP',
        merchant: null,
        category: 'Otros',
        amount: 200_000,
        currency: 'ARS',
        account_id: 1,
        transfer_account_id: 2,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '2026-12-06T00:00:00Z',
      },
      {
        id: 4,
        kind: 'card_payment',
        occurred_at: '2026-12-10',
        description: 'Pago Visa ICBC',
        merchant: 'ICBC',
        category: 'Tarjetas',
        amount: 300_000,
        currency: 'ARS',
        account_id: 1,
        transfer_account_id: null,
        card_id: 10,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '2026-12-10T00:00:00Z',
      },
      {
        id: 5,
        kind: 'expense',
        occurred_at: '2026-12-12',
        description: 'Zapatillas 1/3',
        merchant: 'Dexter',
        category: 'Compras',
        amount: 50_000,
        currency: 'ARS',
        account_id: null,
        transfer_account_id: null,
        card_id: 10,
        installment_number: 1,
        installment_total: 3,
        installment_group_id: 'grp-1',
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '2026-12-12T00:00:00Z',
      },
    ];
    ds.positions = [
      {
        id: 1,
        platform: 'Binance',
        symbol: 'USDT',
        name: 'Tether USD',
        asset_type: 'cripto',
        quantity: 200,
        avg_cost: 1,
        current_price: 1,
        currency: 'USDT',
        updated_at: '2026-12-12T00:00:00Z',
        notes: null,
      },
      {
        id: 2,
        platform: 'Balanz',
        symbol: 'SPY',
        name: 'SPDR S&P 500 CEDEAR',
        asset_type: 'cedear',
        quantity: 10,
        avg_cost: 25_000,
        current_price: 30_000,
        currency: 'ARS',
        updated_at: '2026-12-12T00:00:00Z',
        notes: null,
      },
    ];

    const ov = buildFinanzasOverview(ds, '2026-12');
    // Solo Supermercado (150k) + Zapatillas (50k) = 200k. Ni transferencia (200k) ni pago tarjeta (300k).
    expect(ov.kpis.expense_month_ars).toBe(200_000);
    expect(ov.kpis.income_month_ars).toBe(1_000_000);
    expect(ov.kpis.net_month_ars).toBe(800_000);
    expect(ov.kpis.card_spend_month_ars).toBe(50_000);

    // Saldos:
    // ICBC = 500k + 1M - 200k - 300k = 1,000,000
    // MP   = 100k - 150k + 200k = 150,000
    expect(ov.kpis.available_ars).toBe(1_150_000);
    expect(ov.kpis.investments_total_ars).toBe(500_000); // 200*1000 + 10*30000
    expect(ov.kpis.net_worth_ars).toBe(1_650_000);
    expect(ov.kpis.net_worth_usd).toBe(1_650);
  });

  it('expands future monthly installments with same group id and clamps month-end dates', () => {
    expect(addMonthsIso('2026-01-31', 1)).toBe('2026-02-28');
    const items = expandInstallments(
      {
        kind: 'expense',
        occurred_at: '2026-12-15',
        description: 'Notebook',
        amount: 100_000,
        currency: 'ARS',
        installment_total: 3,
        generate_installments: true,
      },
      () => 'grp-fixed',
    );
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.occurred_at)).toEqual(['2026-12-15', '2027-01-15', '2027-02-15']);
    expect(items.map((i) => i.installment_number)).toEqual([1, 2, 3]);
    expect(items.every((i) => i.installment_group_id === 'grp-fixed')).toBe(true);
    expect(items[0]?.status).toBe('confirmed');
    expect(items[1]?.status).toBe('pending');
    expect(items[2]?.status).toBe('pending');
  });

  it('parses CSV and ICBC statement text with deterministic idempotent source_ref', () => {
    const csv = [
      'fecha,descripcion,monto,moneda',
      '2026-12-10,Supermercado Coto,-45230.50,ARS',
      '2026-12-11,Sueldo Diciembre,1500000,ARS',
      '2026-12-12,Pago tarjeta Visa,-320000,ARS',
    ].join('\n');
    const rowsA = parseFinanzasCsv(csv);
    const rowsB = parseFinanzasCsv(csv);
    expect(rowsA).toHaveLength(3);
    expect(rowsA[0]?.kind).toBe('expense');
    expect(rowsA[0]?.category).toBe('Supermercado');
    expect(rowsA[1]?.kind).toBe('income');
    expect(rowsA[2]?.kind).toBe('card_payment');
    expect(rowsA.map((r) => r.source_ref)).toEqual(rowsB.map((r) => r.source_ref));

    const icbc = [
      'Fecha Detalle Importe',
      '12/12/2026 COTO SUC 123 01/03 45.230,50',
      '15/12/26 NETFLIX USD 12,99',
      '2026-12-18 PAGO RESUMEN -350000,00',
    ].join('\n');
    const parsedIcbc = parseIcbcText(icbc);
    expect(parsedIcbc).toHaveLength(3);
    expect(parsedIcbc[0]?.installment_number).toBe(1);
    expect(parsedIcbc[0]?.installment_total).toBe(3);
    expect(parsedIcbc[0]?.amount).toBe(45230.5);
    expect(parsedIcbc[1]?.currency).toBe('USD');
    expect(parsedIcbc[1]?.amount).toBe(12.99);
    expect(parsedIcbc[2]?.kind).toBe('card_payment');
  });

  it('detects possible duplicate expenses and similar compras tickets', () => {
    const dupes = findPossibleDuplicates([
      {
        id: 1,
        kind: 'expense',
        occurred_at: '2026-12-10',
        description: 'Coto manual',
        merchant: 'COTO',
        category: 'Supermercado',
        amount: 50000,
        currency: 'ARS',
        account_id: null,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '',
      },
      {
        id: 2,
        kind: 'expense',
        occurred_at: '2026-12-11',
        description: 'Compra COTO (ticket #7)',
        merchant: 'COTO',
        category: 'Supermercado',
        amount: 50000,
        currency: 'ARS',
        account_id: null,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'pending',
        compras_ticket_id: 7,
        source_type: 'compras_ticket',
        source_ref: 'compras_ticket:7',
        notes: null,
        created_at: '',
      },
    ]);
    expect(dupes).toHaveLength(1);

    const similar = findSimilarExpenseForTicket(
      { id: 9, store_code: 'COTO', date: '2026-12-10', total: 50200, lines_total: 50200 },
      [
        {
          id: 1,
          kind: 'expense',
          occurred_at: '2026-12-10',
          description: 'Coto manual',
          merchant: 'COTO',
          category: 'Supermercado',
          amount: 50000,
          currency: 'ARS',
          account_id: null,
          transfer_account_id: null,
          card_id: null,
          installment_number: null,
          installment_total: null,
          installment_group_id: null,
          status: 'confirmed',
          compras_ticket_id: null,
          source_type: 'manual',
          source_ref: null,
          notes: null,
          created_at: '',
        },
      ],
    );
    expect(similar?.id).toBe(1);
  });

  it('generates future installment rows anchored on statement_date rather than purchase date', () => {
    const groupId = makeInstallmentGroupId({
      cardId: 10,
      description: 'TIENDA EJEMPLO 09/12',
      merchant: 'TIENDA EJEMPLO',
      amount: 50_000,
      currency: 'ARS',
      installmentTotal: 12,
    });
    const futures = buildFutureInstallmentRows(
      {
        occurred_at: '2026-03-03', // fecha compra original
        statement_date: '2026-11-26', // cierre del resumen donde liquida 09/12
        description: 'TIENDA EJEMPLO 09/12',
        merchant: 'TIENDA EJEMPLO',
        category: 'Compras',
        amount: 50_000,
        currency: 'ARS',
        kind: 'expense',
        installment_number: 9,
        installment_total: 12,
        source_type: 'card_statement',
        source_ref: 'card_statement:abc',
      },
      groupId,
    );
    expect(futures).toHaveLength(3);
    expect(futures.map((f) => f.occurred_at)).toEqual(['2026-12-26', '2027-01-26', '2027-02-26']);
    expect(futures.map((f) => f.installment_number)).toEqual([10, 11, 12]);
    expect(futures.map((f) => f.source_ref)).toEqual([
      'card_statement:abc:future:10/12',
      'card_statement:abc:future:11/12',
      'card_statement:abc:future:12/12',
    ]);
    expect(futures.every((f) => f.status === 'pending' && f.installment_group_id === groupId)).toBe(true);
  });

  it('applies active category rules ordered by priority ASC, id ASC', () => {
    const rules = [
      { id: 1, pattern: 'frutas', category: 'Supermercado', kind: null, priority: 200, active: true, created_at: '' },
      { id: 2, pattern: 'delyfrutas', category: 'Verdulería', kind: null, priority: 50, active: true, created_at: '' },
      { id: 3, pattern: 'delyfrutas', category: 'Ignorada', kind: 'transfer' as const, priority: 10, active: false, created_at: '' },
    ];
    const r = applyCategoryRulesToRow(
      { description: 'Compra en DelyFrutas SRL', merchant: 'DelyFrutas', category: 'Otros', kind: 'expense' as const },
      rules,
    );
    expect(r.category).toBe('Verdulería');
    expect(r.kind).toBe('expense');
  });

  it('computes 6-month history and portfolio_breakdown by platform and asset type', () => {
    const ds = emptyDataset();
    ds.transactions = [
      {
        id: 1,
        kind: 'income',
        occurred_at: '2026-07-10',
        description: 'Sueldo Jul',
        merchant: null,
        category: 'Ingresos',
        amount: 500_000,
        currency: 'ARS',
        account_id: null,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '',
      },
      {
        id: 2,
        kind: 'expense',
        occurred_at: '2026-12-05',
        description: 'Compra',
        merchant: null,
        category: 'Otros',
        amount: 100_000,
        currency: 'ARS',
        account_id: null,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '',
      },
      {
        id: 3,
        kind: 'expense',
        occurred_at: '2027-01-26',
        description: 'Cuota proyectada',
        merchant: null,
        category: 'Compras',
        amount: 50_000,
        currency: 'ARS',
        account_id: null,
        transfer_account_id: null,
        card_id: 1,
        installment_number: 10,
        installment_total: 12,
        installment_group_id: 'grp-p',
        status: 'pending',
        compras_ticket_id: null,
        source_type: 'card_statement',
        source_ref: 'cs:future:10/12',
        notes: null,
        created_at: '',
      },
    ];
    ds.positions = [
      {
        id: 1,
        platform: 'Balanz',
        symbol: 'SPY',
        name: 'SPY',
        asset_type: 'cedear',
        quantity: 1,
        avg_cost: 600_000,
        current_price: 600_000,
        currency: 'ARS',
        updated_at: '',
        notes: null,
      },
      {
        id: 2,
        platform: 'Binance',
        symbol: 'BTC',
        name: 'Bitcoin',
        asset_type: 'cripto',
        quantity: 1,
        avg_cost: 400,
        current_price: 400,
        currency: 'USD',
        updated_at: '',
        notes: null,
      },
    ];

    const ov = buildFinanzasOverview(ds, '2026-12');
    expect(ov.history).toHaveLength(6);
    expect(ov.history.map((h) => h.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(ov.history[0]?.income_ars).toBe(500_000);
    expect(ov.history[5]?.expense_ars).toBe(100_000); // cuota futura de 2027-01 no contamina diciembre
    expect(ov.kpis.installments_next_3m_ars).toBe(50_000);

    expect(ov.portfolio_breakdown.by_platform).toEqual([
      { key: 'Balanz', label: 'Balanz', ars: 600_000, usd: 600, pct: 60 },
      { key: 'Binance', label: 'Binance', ars: 400_000, usd: 400, pct: 40 },
    ]);
    expect(ov.portfolio_breakdown.by_asset_type).toEqual([
      { key: 'cedear', label: 'CEDEARs', ars: 600_000, usd: 600, pct: 60 },
      { key: 'cripto', label: 'Cripto', ars: 400_000, usd: 400, pct: 40 },
    ]);
  });

  it('separates pending transactions, enforces historical cutoff, and computes gross vs net worth and debt', () => {
    const ds = emptyDataset();
    ds.accounts = [
      {
        id: 1,
        name: 'ICBC',
        institution: 'ICBC',
        kind: 'bank',
        currency: 'ARS',
        initial_balance: 1_000_000,
        active: true,
        notes: null,
        created_at: '2026-09-01T00:00:00Z',
      },
    ];
    ds.cards = [
      {
        id: 10,
        name: 'Visa ICBC',
        institution: 'ICBC',
        network: 'Visa',
        last4: '1234',
        closing_day: 25,
        due_day: 5,
        limit_ars: 2_000_000,
        limit_usd: null,
        payment_account_id: 1,
        active: true,
        created_at: '2026-09-01T00:00:00Z',
      },
    ];
    ds.transactions = [
      // Octubre (confirmado)
      {
        id: 1,
        kind: 'expense',
        occurred_at: '2026-10-10',
        description: 'Gasto Octubre',
        merchant: null,
        category: 'Supermercado',
        amount: 100_000,
        currency: 'ARS',
        account_id: 1,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '',
      },
      // Octubre pendiente (NO debe contaminar disponible ni gastos confirmados)
      {
        id: 2,
        kind: 'expense',
        occurred_at: '2026-10-15',
        description: 'Pendiente Octubre',
        merchant: null,
        category: 'Otros',
        amount: 250_000,
        currency: 'ARS',
        account_id: 1,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'pending',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '',
      },
      // Noviembre confirmado (NO debe afectar el corte histórico de Octubre)
      {
        id: 3,
        kind: 'expense',
        occurred_at: '2026-11-05',
        description: 'Gasto Noviembre',
        merchant: null,
        category: 'Otros',
        amount: 400_000,
        currency: 'ARS',
        account_id: 1,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '',
      },
      // Gasto en tarjeta en Octubre (impago) + cuota futura en Noviembre
      {
        id: 4,
        kind: 'expense',
        occurred_at: '2026-10-20',
        description: 'Monitor 1/2',
        merchant: null,
        category: 'Compras',
        amount: 200_000,
        currency: 'ARS',
        account_id: null,
        transfer_account_id: null,
        card_id: 10,
        installment_number: 1,
        installment_total: 2,
        installment_group_id: 'grp-mon',
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '',
      },
      {
        id: 5,
        kind: 'expense',
        occurred_at: '2026-11-20',
        description: 'Monitor 2/2',
        merchant: null,
        category: 'Compras',
        amount: 200_000,
        currency: 'ARS',
        account_id: null,
        transfer_account_id: null,
        card_id: 10,
        installment_number: 2,
        installment_total: 2,
        installment_group_id: 'grp-mon',
        status: 'pending',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        created_at: '',
      },
    ];

    const oct = buildFinanzasOverview(ds, '2026-10');
    expect(oct.cutoff_date).toBe('2026-10-31');
    // Saldo al 31/10: 1.000.000 - 100.000 = 900.000 (excluye pendiente de Oct y gasto de Nov)
    expect(oct.kpis.available_ars).toBe(900_000);
    // Gasto confirmado del mes: 100.000 + 200.000 (Monitor 1/2) = 300.000 (excluye pendiente 250k)
    expect(oct.kpis.expense_month_ars).toBe(300_000);
    // Pendientes separados
    expect(oct.pending_summary.month_count).toBe(1);
    expect(oct.pending_summary.month_expense_ars).toBe(250_000);
    expect(oct.pending_summary.future_count).toBe(1);
    // Patrimonio bruto vs deuda vs patrimonio neto
    expect(oct.kpis.gross_worth_ars).toBe(900_000);
    expect(oct.debt_breakdown.card_unpaid_month_ars).toBe(200_000);
    expect(oct.debt_breakdown.future_installments_ars).toBe(200_000);
    expect(oct.kpis.debt_total_ars).toBe(400_000);
    expect(oct.kpis.net_worth_ars).toBe(500_000);
  });

  it('computes personal adjustments: confirmed rent only, configurable partner split, flexible MP reserve without double count, and 500-600k savings target', () => {
    // Reparto socios: recibido menos 10% y dividir resto en dos o variable
    const split50 = calculatePartnerSplit(1_000_000, 10, 50);
    expect(split50).toEqual({
      gross_received_ars: 1_000_000,
      fee_deducted_ars: 100_000,
      distributable_ars: 900_000,
      user_share_ars: 450_000,
      partner_share_ars: 450_000,
    });
    const split60 = calculatePartnerSplit(1_000_000, 10, 60);
    expect(split60.user_share_ars).toBe(540_000);
    expect(split60.partner_share_ars).toBe(360_000);

    const ds = emptyDataset();
    ds.accounts = [
      {
        id: 1,
        name: 'ICBC',
        institution: 'ICBC',
        kind: 'bank',
        currency: 'ARS',
        initial_balance: 500_000,
        active: true,
        notes: null,
        created_at: '',
      },
      {
        id: 2,
        name: 'Reserva MP Me',
        institution: 'Mercado Pago',
        kind: 'wallet',
        currency: 'ARS',
        initial_balance: 300_000,
        active: true,
        notes: null,
        created_at: '',
      },
    ];
    ds.settings = {
      usd_rate: 1000,
      savings_goal_min: 500_000,
      savings_goal_max: 600_000,
      partner_split: { enabled: true, fee_pct: 10, share_pct: 50, fee_label: null },
      mp_reserve: {
        mode: 'account',
        amount_ars: 999_999, // debe ignorarse en modo account para evitar doble conteo
        account_id: 2,
        include_in_available: false,
        include_in_net_worth: true,
        label: 'Reserva MP Me',
      },
    };
    ds.transactions = [
      {
        id: 1,
        kind: 'income',
        occurred_at: '2026-12-01',
        description: 'Sueldo + Cobro proyecto',
        merchant: null,
        category: 'Ingresos',
        amount: 1_000_000,
        currency: 'ARS',
        account_id: 1,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        partner_split_applied: true,
        created_at: '',
      },
      {
        id: 2,
        kind: 'expense',
        occurred_at: '2026-12-05',
        description: 'Extracción cajero alquiler',
        merchant: 'Cajero ICBC',
        category: 'Efectivo',
        amount: 400_000,
        currency: 'ARS',
        account_id: 1,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        rent_confirmed: true,
        created_at: '',
      },
      {
        id: 3,
        kind: 'expense',
        occurred_at: '2026-12-10',
        description: 'Extracción cajero común (no alquiler)',
        merchant: 'Cajero ICBC',
        category: 'Efectivo',
        amount: 50_000,
        currency: 'ARS',
        account_id: 1,
        transfer_account_id: null,
        card_id: null,
        installment_number: null,
        installment_total: null,
        installment_group_id: null,
        status: 'confirmed',
        compras_ticket_id: null,
        source_type: 'manual',
        source_ref: null,
        notes: null,
        rent_confirmed: false,
        created_at: '',
      },
    ];

    const ov = buildFinanzasOverview(ds, '2026-12');
    // Alquiler: solo suma la extracción confirmada (400k), NO la otra extracción (50k)
    expect(ov.personal_summary.rent_confirmed_month_ars).toBe(400_000);
    expect(ov.personal_summary.rent_confirmed_count).toBe(1);

    // Reparto socios: no excluye el ingreso total (1M sigue en income_month_ars), calcula 10% y 50% del resto
    expect(ov.kpis.income_month_ars).toBe(1_000_000);
    expect(ov.personal_summary.partner_split.fee_deducted_ars).toBe(100_000);
    expect(ov.personal_summary.partner_split.user_share_ars).toBe(450_000);

    // Reserva MP Me vinculada a cuenta 2 (300k), include_in_available=false, include_in_net_worth=true:
    // ICBC = 500k + 1M - 400k - 50k = 1.050.000; MP = 300.000
    // Disponible = 1.050.000 (MP excluida del líquido)
    // Patrimonio bruto = 1.350.000 (MP contada UNA SOLA VEZ, sin doble conteo)
    expect(ov.personal_summary.mp_reserve.double_count_prevented).toBe(true);
    expect(ov.kpis.mp_reserve_ars).toBe(300_000);
    expect(ov.kpis.available_ars).toBe(1_050_000);
    expect(ov.kpis.gross_worth_ars).toBe(1_350_000);

    // Ahorro objetivo sueldo 500k-600k: net_month_ars = 1.000.000 - 450.000 = 550.000 -> on_target
    expect(ov.kpis.net_month_ars).toBe(550_000);
    expect(ov.personal_summary.savings_target.status).toBe('on_target');
  });
});
