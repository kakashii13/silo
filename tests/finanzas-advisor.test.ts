import { describe, expect, it } from 'vitest';
import {
  buildAnonymizedFinancePrompt,
  buildFinanzasInsights,
  sanitizeTextForLlm,
  simulateInstallmentPurchase,
} from '../src/finanzas/advisor.js';
import { buildFinanzasOverview } from '../src/finanzas/logic.js';
import type {
  FinanzasCategoryRule,
  FinanzasDataset,
  FinanzasTransaction,
} from '../src/finanzas/types.js';

const NOW = new Date('2026-12-15T12:00:00Z');

function makeTx(partial: Partial<FinanzasTransaction> & { id: number; occurred_at: string; description: string; amount: number }): FinanzasTransaction {
  return {
    kind: 'expense',
    merchant: null,
    category: 'Otros',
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
    created_at: NOW.toISOString(),
    ...partial,
  };
}

function makeBaseDataset(overrides: Partial<FinanzasDataset> = {}): FinanzasDataset {
  return {
    settings: { usd_rate: 1200, monthly_income_goal: 0, savings_goal: 0 },
    accounts: [
      {
        id: 1,
        name: 'Cuenta Principal 0001234567890123456789',
        institution: 'Banco Demo',
        kind: 'bank',
        currency: 'ARS',
        initial_balance: 500_000,
        active: true,
        notes: 'CBU 0001234567890123456789 DNI 30123456',
        created_at: NOW.toISOString(),
      },
    ],
    cards: [
      {
        id: 10,
        name: 'Tarjeta Demo',
        institution: 'Banco Demo',
        network: 'Visa',
        last4: '9876',
        closing_day: 25,
        due_day: 5,
        limit_ars: 2_000_000,
        limit_usd: 2_000,
        payment_account_id: 1,
        active: true,
        created_at: NOW.toISOString(),
      },
    ],
    transactions: [],
    recurring_rules: [],
    positions: [],
    budgets: [],
    ...overrides,
  };
}

describe('finanzas advisor (deterministic intelligence)', () => {
  it('consolidates same ticker across multiple platforms and raises concentration alerts', () => {
    const dataset = makeBaseDataset({
      positions: [
        {
          id: 1,
          platform: 'Balanz',
          symbol: 'AAPL',
          name: 'Apple CEDEAR',
          asset_type: 'cedear',
          quantity: 10,
          avg_cost: 20,
          current_price: 25, // $250 USD
          currency: 'USD',
          updated_at: NOW.toISOString(),
          notes: null,
        },
        {
          id: 2,
          platform: 'Bull Market',
          symbol: 'AAPL',
          name: 'Apple CEDEAR',
          asset_type: 'cedear',
          quantity: 10,
          avg_cost: 22,
          current_price: 25, // $250 USD -> total AAPL $500 USD (50%)
          currency: 'USD',
          updated_at: NOW.toISOString(),
          notes: null,
        },
        {
          id: 3,
          platform: 'Binance',
          symbol: 'BTC',
          name: 'Bitcoin',
          asset_type: 'cripto',
          quantity: 0.004,
          avg_cost: 80000,
          current_price: 100000, // $400 USD (40%)
          currency: 'USD',
          updated_at: NOW.toISOString(),
          notes: null,
        },
        {
          id: 4,
          platform: 'Balanz',
          symbol: 'AL30',
          name: 'Bono AL30',
          asset_type: 'bono',
          quantity: 100,
          avg_cost: 0.9,
          current_price: 1, // $100 USD (10%)
          currency: 'USD',
          updated_at: NOW.toISOString(),
          notes: null,
        },
      ],
    });

    const overview = buildFinanzasOverview(dataset, '2026-12', NOW);
    const insights = buildFinanzasInsights(overview, dataset.transactions, []);

    const aapl = insights.consolidated_positions.find((p) => p.symbol === 'AAPL');
    expect(aapl).toBeDefined();
    expect(aapl?.platforms).toEqual(['Balanz', 'Bull Market']);
    expect(aapl?.total_quantity).toBe(20);
    expect(aapl?.pct).toBeCloseTo(50, 1);

    expect(insights.alerts.some((a) => a.id === 'concentration-ticker-AAPL' && a.severity === 'warn')).toBe(true);
    expect(insights.alerts.some((a) => a.id === 'concentration-crypto' && a.severity === 'warn')).toBe(true);
  });

  it('detects recurring subscriptions, category spikes, top merchants, and suggested rules', () => {
    const txs: FinanzasTransaction[] = [
      makeTx({ id: 1, kind: 'income', occurred_at: '2026-11-01', description: 'Sueldo', category: 'Ingresos', amount: 1_500_000 }),
      makeTx({ id: 2, kind: 'income', occurred_at: '2026-12-01', description: 'Sueldo', category: 'Ingresos', amount: 1_500_000 }),
      makeTx({ id: 3, occurred_at: '2026-11-05', description: 'Netflix.com', merchant: 'Netflix', category: 'Suscripciones', amount: 12, currency: 'USD' }),
      makeTx({ id: 4, occurred_at: '2026-12-05', description: 'Netflix.com', merchant: 'Netflix', category: 'Suscripciones', amount: 12, currency: 'USD' }),
      makeTx({ id: 5, occurred_at: '2026-11-10', description: 'Club Barrio Fitness', merchant: 'Club Barrio', category: 'Ocio', amount: 30_000 }),
      makeTx({ id: 6, occurred_at: '2026-12-10', description: 'Club Barrio Fitness', merchant: 'Club Barrio', category: 'Ocio', amount: 31_000 }),
      makeTx({ id: 7, occurred_at: '2026-12-03', description: 'Verduleria Sol', merchant: 'Verduleria Sol', category: 'Otros', amount: 15_000 }),
      makeTx({ id: 8, occurred_at: '2026-12-11', description: 'Verduleria Sol', merchant: 'Verduleria Sol', category: 'Otros', amount: 18_000 }),
      makeTx({ id: 9, occurred_at: '2026-11-12', description: 'Supermercado Demo', merchant: 'Super Demo', category: 'Supermercado', amount: 60_000 }),
      makeTx({ id: 10, occurred_at: '2026-12-12', description: 'Supermercado Demo', merchant: 'Super Demo', category: 'Supermercado', amount: 120_000 }),
      // Transferencia y pago de tarjeta deben excluirse de top_merchants
      makeTx({ id: 11, kind: 'transfer', occurred_at: '2026-12-04', description: 'Transferencia enviada a Persona Ficticia', amount: 400_000 }),
      makeTx({ id: 12, kind: 'card_payment', occurred_at: '2026-12-06', description: 'Pago tarjeta Visa', amount: 300_000 }),
    ];

    const rules: FinanzasCategoryRule[] = [
      { id: 1, pattern: 'netflix', category: 'Suscripciones', kind: null, priority: 10, active: true, created_at: NOW.toISOString() },
    ];

    const dataset = makeBaseDataset({
      transactions: txs,
      recurring_rules: [
        {
          id: 1,
          name: 'Netflix',
          kind: 'expense',
          category: 'Suscripciones',
          amount: 12,
          currency: 'USD',
          day_of_month: 5,
          account_id: 1,
          card_id: null,
          active: true,
          notes: null,
        },
      ],
    });

    const overview = buildFinanzasOverview(dataset, '2026-12', NOW);
    const insights = buildFinanzasInsights(overview, txs, rules);

    const netflix = insights.detected_subscriptions.find((s) => s.pattern === 'netflix');
    expect(netflix?.already_recurring).toBe(true);
    expect(netflix?.annual_usd).toBe(144);

    const club = insights.detected_subscriptions.find((s) => s.name.toLowerCase().includes('club barrio'));
    expect(club).toBeDefined();
    expect(club?.already_recurring).toBe(false);

    expect(insights.alerts.some((a) => a.category === 'Supermercado' && a.severity === 'warn')).toBe(true);

    const verduleriaRule = insights.suggested_rules.find((r) => r.pattern.includes('verduleria'));
    expect(verduleriaRule).toBeDefined();
    expect(verduleriaRule?.category).toBe('Verdulería');
    expect(verduleriaRule?.occurrences).toBe(2);

    expect(insights.top_merchants.some((m) => m.name.toLowerCase().includes('transferencia'))).toBe(false);
    expect(insights.top_merchants.some((m) => m.name.toLowerCase().includes('pago tarjeta'))).toBe(false);
    expect(insights.top_merchants[0]?.name).toBe('Super Demo');
  });

  it('simulates installment purchases as viable vs riesgoso', () => {
    const txs: FinanzasTransaction[] = [
      makeTx({ id: 1, kind: 'income', occurred_at: '2026-12-01', description: 'Sueldo', category: 'Ingresos', amount: 1_200_000 }),
      makeTx({ id: 2, kind: 'expense', occurred_at: '2026-12-05', description: 'Alquiler', category: 'Servicios', amount: 600_000 }),
    ];
    const dataset = makeBaseDataset({ transactions: txs });
    const overview = buildFinanzasOverview(dataset, '2026-12', NOW);

    const viable = simulateInstallmentPurchase(overview, 120_000, 6); // 20k/mes (<2% ingreso, <4% ahorro)
    expect(viable.verdict).toBe('viable');
    expect(viable.monthly_ars).toBe(20_000);
    expect(viable.monthly_usd).toBeCloseTo(16.67, 1);

    const riesgoso = simulateInstallmentPurchase(overview, 3_600_000, 6); // 600k/mes (50% ingreso, 100% ahorro)
    expect(riesgoso.verdict).toBe('riesgoso');
    expect(riesgoso.monthly_ars).toBe(600_000);
  });

  it('rejects false viability when available=0, income=1M, committed=990k and added installment=40k/mo', () => {
    const dataset = makeBaseDataset({
      accounts: [
        {
          id: 1,
          name: 'Cuenta Principal',
          institution: 'Banco Demo',
          kind: 'bank',
          currency: 'ARS',
          initial_balance: 0,
          active: true,
          notes: null,
          created_at: NOW.toISOString(),
        },
      ],
      transactions: [
        makeTx({ id: 1, kind: 'income', occurred_at: '2026-12-01', description: 'Sueldo', category: 'Ingresos', amount: 1_000_000 }),
        makeTx({ id: 2, kind: 'expense', occurred_at: '2026-12-05', description: 'Gastos del mes', category: 'Servicios', amount: 1_000_000 }),
      ],
      recurring_rules: [
        {
          id: 1,
          name: 'Compromisos fijos',
          kind: 'expense',
          category: 'Servicios',
          amount: 990_000,
          currency: 'ARS',
          day_of_month: 5,
          account_id: 1,
          card_id: null,
          active: true,
          notes: null,
        },
      ],
    });
    const overview = buildFinanzasOverview(dataset, '2026-12', NOW);
    expect(overview.kpis.available_ars).toBe(0);

    // 240.000 en 6 cuotas = 40.000/mes -> 1.000.000 - 990.000 - 40.000 = -30.000/mes con caja inicial 0
    const sim = simulateInstallmentPurchase(overview, 240_000, 6);
    expect(sim.verdict).toBe('riesgoso');
    expect(sim.verdict).not.toBe('viable');
    expect(sim.min_projected_net_ars).toBeLessThan(0);
    expect(sim.min_projected_cash_ars).toBeLessThan(0);
  });

  it('strictly anonymizes prompt sent to external LLM (no names, aliases, DNI, CBU, email, last4, or free-text merchants) and includes dated fields', () => {
    expect(sanitizeTextForLlm('Contacto demo@ejemplo.test DNI 30123456 CBU 0001234567890123456789')).not.toContain('demo@ejemplo.test');
    expect(sanitizeTextForLlm('DNI 30123456')).not.toContain('30123456');
    expect(sanitizeTextForLlm('Transferencia a juan.perez.mp alias: mi.alias.ok')).not.toContain('juan.perez.mp');
    expect(sanitizeTextForLlm('Transferencia a juan.perez.mp alias: mi.alias.ok')).not.toContain('mi.alias.ok');

    const txs: FinanzasTransaction[] = [
      makeTx({
        id: 1,
        kind: 'transfer',
        occurred_at: '2026-12-02',
        description: 'Transferencia enviada a Juan Carlos Perez DNI 29888777 CBU 0123456789012345678901 alias juan.perez.mp',
        merchant: 'Juan Carlos Perez',
        amount: 250_000,
      }),
      makeTx({
        id: 2,
        kind: 'expense',
        occurred_at: '2026-12-03',
        description: 'Pago cliente.secreto@dominio.test tarjeta 4509-1234-5678-9876',
        merchant: 'Kiosco Central',
        category: 'Supermercado',
        amount: 25_000,
      }),
    ];

    const dataset = makeBaseDataset({ transactions: txs });
    const overview = buildFinanzasOverview(dataset, '2026-12', NOW);
    const insights = buildFinanzasInsights(overview, txs, []);
    const prompt = buildAnonymizedFinancePrompt(
      '¿En qué gasté más este mes? Mi mail es usuario@privado.test y mi alias es pepe.lopez.mp',
      overview,
      insights,
      { monthly_budget_ars: 200_000, tickets_count: 2, tickets_total_ars: 90_000 },
      '2026-12-15',
    );

    const combined = `${prompt.system}\n${prompt.user}`;
    expect(combined).not.toContain('Juan Carlos Perez');
    expect(combined).not.toContain('juan.perez.mp');
    expect(combined).not.toContain('pepe.lopez.mp');
    expect(combined).not.toContain('Kiosco Central');
    expect(combined).not.toContain('29888777');
    expect(combined).not.toContain('30123456');
    expect(combined).not.toContain('0001234567890123456789');
    expect(combined).not.toContain('0123456789012345678901');
    expect(combined).not.toContain('cliente.secreto@dominio.test');
    expect(combined).not.toContain('usuario@privado.test');
    expect(combined).not.toContain('9876');
    expect(combined).toContain('"fecha_consulta":"2026-12-15"');
    expect(combined).toContain('"fecha_corte":"2026-12-31"');
    expect(combined).toContain('"patrimonio_bruto_ars"');
    expect(combined).toContain('"deuda_total_ars"');
    expect(combined).toContain('Supermercado');
    expect(combined).toContain('compras');
  });
});
