// Vista personal de Finanzas (#finanzas).
// 5 pestañas: Resumen, Movimientos, Tarjetas y Cuotas, Inversiones, Cuentas/Fijos/Importar.
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Calculator,
  CheckCircle2,
  CreditCard,
  Landmark,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
  Wallet,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { AnswerFeedback } from '../components/AnswerFeedback';
import { Markdown } from '../components/Markdown';
import { Badge, Button, cx, Empty, ErrorBox, Loading, SectionHead, Segmented } from '../components/ui';
import { api, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import type {
  FinanzasAccount,
  FinanzasAccountKind,
  FinanzasAskResponse,
  FinanzasAssetType,
  FinanzasCard,
  FinanzasCategoryRule,
  FinanzasDetectedSubscription,
  FinanzasFileImportCommitResponse,
  FinanzasFileImportPreviewResponse,
  FinanzasHistoryPoint,
  FinanzasImportParserOption,
  FinanzasImportPreviewResponse,
  FinanzasInsightAlert,
  FinanzasInsights,
  FinanzasInstallmentSimulation,
  FinanzasMarketRefreshResponse,
  FinanzasOverview,
  FinanzasPlatform,
  FinanzasPortfolioSlice,
  FinanzasPosition,
  FinanzasRecurringRule,
  FinanzasSuggestedRule,
  FinanzasSyncComprasCandidate,
  FinanzasSyncComprasResponse,
  FinanzasTransaction,
  FinanzasTxKind,
  FinanzasTxStatus,
} from '../lib/types';

type Tab = 'resumen' | 'asistente' | 'movimientos' | 'tarjetas' | 'inversiones' | 'cuentas';

const ARS_FMT = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  maximumFractionDigits: 0,
});
const ARS_DEC_FMT = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const USD_FMT = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function fmtArs(n: number | null | undefined, dec = false): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return (dec ? ARS_DEC_FMT : ARS_FMT).format(n);
}

function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return USD_FMT.format(n);
}

function fmtMoney(amount: number, currency: string): string {
  const c = currency.toUpperCase();
  if (c === 'USD' || c === 'USDT' || c === 'USDC' || c === 'DAI') {
    return `${USD_FMT.format(amount)}${c !== 'USD' ? ` ${c}` : ''}`;
  }
  return fmtArs(amount, true);
}

function isUsdCur(currency: string): boolean {
  const c = currency.toUpperCase();
  return c === 'USD' || c === 'USDT' || c === 'USDC' || c === 'DAI';
}

function arsToUsd(ars: number, usdRate: number): number {
  return usdRate > 0 ? ars / usdRate : 0;
}

function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const TX_KIND_LABEL: Record<FinanzasTxKind, string> = {
  expense: 'Gasto',
  income: 'Ingreso',
  transfer: 'Transferencia',
  card_payment: 'Pago tarjeta',
  investment: 'Inversión',
};

const ACCOUNT_KIND_LABEL: Record<FinanzasAccountKind, string> = {
  bank: 'Banco',
  wallet: 'Billetera',
  cash: 'Efectivo',
  broker: 'Broker',
  exchange: 'Exchange',
};

const CATEGORIES = [
  'Supermercado',
  'Verdulería',
  'Restaurantes',
  'Transporte',
  'Servicios',
  'Suscripciones',
  'Salud',
  'Compras',
  'Educación',
  'Ocio',
  'Tarjetas',
  'Ingresos',
  'Inversiones',
  'Otros',
];

const TX_STATUS_LABEL: Record<FinanzasTxStatus, string> = {
  confirmed: 'Confirmado',
  pending: 'Pendiente',
  reconciled: 'Conciliado',
};

const inputCls =
  'h-9 rounded-xl border border-line bg-surface-2 px-3 text-sm text-fg outline-none focus:border-accent placeholder:text-fg-3';
const labelCls = 'block text-[0.75rem] font-medium text-fg-2 mb-1';

export function Finanzas() {
  const { scope, setScope } = useApp();
  const [tab, setTab] = useState<Tab>('resumen');
  const [month, setMonth] = useState<string>(currentMonth());
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshingMarket, setRefreshingMarket] = useState(false);

  const isWorkScope = scope === 'work';

  const { data, error, loading, reload } = useAsync<FinanzasOverview | null>(
    () => (isWorkScope ? Promise.resolve(null) : api<FinanzasOverview>(`/finanzas${qs({ month, scope: 'personal' })}`)),
    [isWorkScope, month],
  );

  const insightsAsync = useAsync<FinanzasInsights | null>(
    () => (isWorkScope ? Promise.resolve(null) : api<FinanzasInsights>(`/finanzas/insights${qs({ month, scope: 'personal' })}`)),
    [isWorkScope, month, data?.recent_transactions.length, data?.recurring_rules.length, data?.positions.length],
  );

  const notify = (msg: string) => {
    setActionError(null);
    setActionMsg(msg);
  };
  const fail = (err: unknown) => {
    setActionMsg(null);
    setActionError(err instanceof Error ? err.message : 'Ocurrió un error');
  };

  if (isWorkScope) {
    return (
      <div className="silo-card mx-auto max-w-lg rounded-2xl p-6 text-center">
        <ShieldAlert className="mx-auto mb-3 size-8 text-warn" aria-hidden />
        <h2 className="text-base font-semibold">Finanzas está aislado del ámbito laboral</h2>
        <p className="mt-1 text-sm text-fg-2">
          Tus cuentas, tarjetas, movimientos e inversiones solo son visibles en el ámbito personal.
        </p>
        <div className="mt-4 flex justify-center">
          <Button variant="primary" onClick={() => setScope('personal')}>
            Cambiar a Personal
          </Button>
        </div>
      </div>
    );
  }

  const seedDefaults = async () => {
    setBusy(true);
    try {
      const res = await api<{ alreadyInitialized: boolean; createdAccounts: FinanzasAccount[]; createdCards: FinanzasCard[] }>(
        '/finanzas/accounts/seed-defaults?scope=personal',
        { method: 'POST', body: {} },
      );
      if (res.alreadyInitialized) {
        notify('Ya tenés cuentas configuradas.');
      } else {
        notify(`Se crearon ${res.createdAccounts.length} cuentas iniciales y ${res.createdCards.length} tarjeta (Visa ICBC).`);
      }
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const refreshMarket = async () => {
    setRefreshingMarket(true);
    try {
      const res = await api<FinanzasMarketRefreshResponse>('/finanzas/market/refresh?scope=personal', {
        method: 'POST',
        body: {},
      });
      const parts: string[] = [`${res.updated} posición(es) actualizada(s)`];
      if (res.usd_rate) parts.push(`MEP $${res.usd_rate}`);
      if (res.ccl_rate) parts.push(`CCL $${res.ccl_rate}`);
      if (res.skipped > 0) parts.push(`${res.skipped} omitida(s)`);
      if (res.errors.length > 0) parts.push(`${res.errors.length} error(es)`);
      notify(`Cotizaciones actualizadas: ${parts.join(' · ')}.`);
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setRefreshingMarket(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Barra superior: selector de mes y pestañas */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented<Tab>
          label="Secciones de Finanzas"
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'resumen', label: 'Resumen' },
            { value: 'asistente', label: 'Asistente IA' },
            { value: 'movimientos', label: 'Movimientos' },
            { value: 'tarjetas', label: 'Tarjetas y Cuotas' },
            { value: 'inversiones', label: 'Inversiones' },
            { value: 'cuentas', label: 'Cuentas e Importar' },
          ]}
        />
        <div className="flex items-center gap-2">
          <input
            type="month"
            aria-label="Mes"
            value={month}
            onChange={(e) => setMonth(e.target.value || currentMonth())}
            className={cx(inputCls, 'h-8 text-[0.82rem]')}
          />
          <Button size="sm" icon={RefreshCw} onClick={reload} loading={loading}>
            Actualizar
          </Button>
        </div>
      </div>

      {actionError ? <ErrorBox>{actionError}</ErrorBox> : null}
      {actionMsg ? (
        <div className="flex items-center gap-2 rounded-xl border border-accent/30 bg-accent/10 px-3.5 py-2.5 text-sm text-accent">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden />
          <span>{actionMsg}</span>
        </div>
      ) : null}

      {loading && !data ? (
        <Loading label="Cargando finanzas…" />
      ) : error ? (
        <ErrorBox>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{error instanceof Error ? error.message : String(error)}</span>
            <Button size="sm" onClick={reload}>
              Reintentar
            </Button>
          </div>
        </ErrorBox>
      ) : data ? (
        <>
          {tab === 'resumen' ? (
            <ResumenTab
              data={data}
              insights={insightsAsync.data ?? null}
              busy={busy}
              refreshingMarket={refreshingMarket}
              onRefreshMarket={refreshMarket}
              onSeed={seedDefaults}
              onGoTab={setTab}
            />
          ) : null}
          {tab === 'asistente' ? (
            <AsistenteIaTab
              data={data}
              month={month}
              insights={insightsAsync.data ?? null}
              insightsLoading={insightsAsync.loading}
              reloadAll={() => {
                reload();
                insightsAsync.reload();
              }}
              notify={notify}
              fail={fail}
            />
          ) : null}
          {tab === 'movimientos' ? (
            <MovimientosTab data={data} month={month} reload={reload} notify={notify} fail={fail} />
          ) : null}
          {tab === 'tarjetas' ? (
            <TarjetasTab data={data} reload={reload} notify={notify} fail={fail} />
          ) : null}
          {tab === 'inversiones' ? (
            <InversionesTab
              data={data}
              reload={reload}
              notify={notify}
              fail={fail}
              refreshingMarket={refreshingMarket}
              onRefreshMarket={refreshMarket}
              onGoImport={() => setTab('cuentas')}
            />
          ) : null}
          {tab === 'cuentas' ? (
            <CuentasImportTab data={data} reload={reload} notify={notify} fail={fail} />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 1: Resumen
// ---------------------------------------------------------------------------

function ResumenTab({
  data,
  insights,
  busy,
  refreshingMarket,
  onRefreshMarket,
  onSeed,
  onGoTab,
}: {
  data: FinanzasOverview;
  insights: FinanzasInsights | null;
  busy: boolean;
  refreshingMarket: boolean;
  onRefreshMarket: () => void;
  onSeed: () => void;
  onGoTab: (t: Tab) => void;
}) {
  const emptySetup = data.accounts.length === 0 && data.cards.length === 0 && data.positions.length === 0;
  const maxCat = Math.max(1, ...data.categories.map((c) => Math.max(c.spent_ars, c.budget_ars ?? 0)));

  return (
    <div className="space-y-5">
      {emptySetup ? (
        <div className="silo-card flex flex-col items-start justify-between gap-4 rounded-2xl p-5 sm:flex-row sm:items-center">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Sparkles className="size-4 text-accent" aria-hidden />
              Configuración inicial rápida
            </h2>
            <p className="mt-1 text-sm text-fg-2">
              Creá en un clic tus cuentas base (ICBC, Mercado Pago, Balanz, Bull Market, Binance) y la tarjeta Visa ICBC.
            </p>
          </div>
          <Button variant="primary" icon={Plus} onClick={onSeed} loading={busy}>
            Crear plantilla inicial
          </Button>
        </div>
      ) : null}

      {/* KPIs principales (doble cotización ARS / USD) + Patrimonio bruto vs neto y deuda */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-3">
        <span>
          Corte histórico: <strong className="text-fg-2 tabular-nums">{data.cutoff_date}</strong> · Solo movimientos confirmados/conciliados
        </span>
        {data.pending_summary.month_count > 0 || data.pending_summary.count > 0 ? (
          <button
            type="button"
            onClick={() => onGoTab('movimientos')}
            className="inline-flex items-center gap-1 rounded-full border border-warn/40 bg-warn/10 px-2.5 py-0.5 text-warn hover:bg-warn/15"
          >
            {data.pending_summary.month_count} pendiente(s) en el mes · {data.pending_summary.count} total (separados)
          </button>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <KpiCard
          label="Disponible en cuentas"
          value={fmtArs(data.kpis.available_ars)}
          sub={`≈ ${fmtUsd(data.kpis.available_usd)}${data.kpis.mp_reserve_ars > 0 ? ` · Reserva MP ${fmtArs(data.kpis.mp_reserve_ars)}` : ` · TC $${data.settings.usd_rate}`}`}
          icon={Wallet}
        />
        <KpiCard
          label="Gastado en el mes"
          value={fmtArs(data.kpis.expense_month_ars)}
          sub={`≈ ${fmtUsd(arsToUsd(data.kpis.expense_month_ars, data.settings.usd_rate))} · Ingresos ${fmtArs(data.kpis.income_month_ars)}`}
          icon={ArrowUpRight}
          tone={data.kpis.net_month_ars >= 0 ? 'accent' : 'danger'}
        />
        <KpiCard
          label="Patrimonio bruto"
          value={fmtUsd(data.kpis.gross_worth_usd)}
          sub={`≈ ${fmtArs(data.kpis.gross_worth_ars)} · Invers. ${fmtUsd(data.kpis.investments_total_usd)}`}
          icon={TrendingUp}
        />
        <KpiCard
          label="Deuda total"
          value={fmtArs(data.kpis.debt_total_ars)}
          sub={`≈ ${fmtUsd(data.kpis.debt_total_usd)} · Tarj. ${fmtArs(data.debt_breakdown.card_unpaid_month_ars)} · Cuotas ${fmtArs(data.debt_breakdown.future_installments_ars)}`}
          icon={CreditCard}
          tone={data.kpis.debt_total_ars > 0 ? 'danger' : undefined}
        />
        <KpiCard
          label="Patrimonio neto"
          value={fmtUsd(data.kpis.net_worth_usd)}
          sub={`≈ ${fmtArs(data.kpis.net_worth_ars)} (bruto − deuda)`}
          icon={TrendingUp}
          tone={data.kpis.net_worth_ars >= 0 ? 'accent' : 'danger'}
        />
      </div>

      {/* Ajustes personales del mes (objetivo ahorro, alquiler confirmado, socios, reserva MP) */}
      <section className="silo-card rounded-2xl p-4">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold">Ajustes personales ({data.month})</div>
          <Button size="sm" variant="ghost" onClick={() => onGoTab('cuentas')}>
            Configurar ajustes
          </Button>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <div className="rounded-xl border border-line bg-surface-2/40 p-3">
            <div className="flex items-center justify-between gap-1">
              <span className="text-fg-3">Objetivo ahorro sueldo</span>
              <Badge
                tone={
                  data.personal_summary.savings_target.status === 'below'
                    ? 'warn'
                    : 'ok'
                }
              >
                {data.personal_summary.savings_target.status === 'above'
                  ? 'Superado'
                  : data.personal_summary.savings_target.status === 'on_target'
                    ? 'En objetivo'
                    : 'Por debajo'}
              </Badge>
            </div>
            <div className="mt-1 text-sm font-semibold tabular-nums">
              {fmtArs(data.personal_summary.savings_target.current_net_ars)}
            </div>
            <div className="text-[0.72rem] text-fg-3 tabular-nums">
              Meta {fmtArs(data.personal_summary.savings_target.min_ars)} – {fmtArs(data.personal_summary.savings_target.max_ars)}
              {data.personal_summary.savings_target.gap_to_min_ars > 0
                ? ` · Faltan ${fmtArs(data.personal_summary.savings_target.gap_to_min_ars)}`
                : ''}
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface-2/40 p-3">
            <div className="text-fg-3">Alquiler (extracciones confirmadas)</div>
            <div className="mt-1 text-sm font-semibold tabular-nums">
              {fmtArs(data.personal_summary.rent_confirmed_month_ars)}
            </div>
            <div className="text-[0.72rem] text-fg-3">
              {data.personal_summary.rent_confirmed_count} extracción(es) confirmada(s) · No aplica a futuras
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface-2/40 p-3">
            <div className="flex items-center justify-between gap-1">
              <span className="text-fg-3">Reparto socios</span>
              <Badge tone="neutral">
                -{data.personal_summary.partner_split.fee_pct}% · {data.personal_summary.partner_split.share_pct}%
              </Badge>
            </div>
            <div className="mt-1 text-sm font-semibold tabular-nums">
              {data.personal_summary.partner_split.tx_count > 0
                ? fmtArs(data.personal_summary.partner_split.user_share_ars)
                : 'Sin mov. marcados'}
            </div>
            <div className="text-[0.72rem] text-fg-3 tabular-nums">
              {data.personal_summary.partner_split.tx_count > 0
                ? `Bruto ${fmtArs(data.personal_summary.partner_split.gross_received_ars)} · Desc. ${fmtArs(data.personal_summary.partner_split.fee_deducted_ars)} · Resto c/u`
                : 'Marcá movimientos en Movimientos'}
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface-2/40 p-3">
            <div className="flex items-center justify-between gap-1">
              <span className="text-fg-3">{data.personal_summary.mp_reserve.label}</span>
              {data.personal_summary.mp_reserve.double_count_prevented ? (
                <Badge tone="ok">Sin doble conteo</Badge>
              ) : (
                <Badge tone="neutral">{data.personal_summary.mp_reserve.mode}</Badge>
              )}
            </div>
            <div className="mt-1 text-sm font-semibold tabular-nums">
              {fmtArs(data.personal_summary.mp_reserve.amount_ars)}
            </div>
            <div className="text-[0.72rem] text-fg-3">
              {data.personal_summary.mp_reserve.mode === 'disabled'
                ? 'No configurada'
                : `${data.personal_summary.mp_reserve.include_in_available ? 'En disponible' : 'Fuera de disponible'} · ${data.personal_summary.mp_reserve.include_in_net_worth ? 'En patrimonio' : 'Fuera de patrimonio'}`}
            </div>
          </div>
        </div>
      </section>

      {/* Pendientes separados */}
      {data.pending_summary.month_count > 0 ? (
        <section className="silo-card rounded-2xl border border-warn/30 p-4">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-warn">
              Movimientos pendientes del mes ({data.pending_summary.month_count}) — separados de saldos y gastos confirmados
            </span>
            <span className="tabular-nums text-fg-2">
              Gastos pend.: {fmtArs(data.pending_summary.month_expense_ars)} · Ingresos pend.: {fmtArs(data.pending_summary.month_income_ars)}
            </span>
          </div>
        </section>
      ) : null}

      {/* Resumen compacto de alertas proactivas */}
      {insights && insights.alerts.length > 0 ? (
        <section className="silo-card rounded-2xl p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Sparkles className="size-4 text-accent" aria-hidden />
              Diagnóstico rápido ({insights.alerts.length})
            </div>
            <Button size="sm" variant="ghost" onClick={() => onGoTab('asistente')}>
              Abrir Asistente IA
            </Button>
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            {insights.alerts.slice(0, 4).map((a) => (
              <AlertCard key={a.id} alert={a} compact />
            ))}
          </div>
        </section>
      ) : null}

      {/* Gráficos de evolución histórica (6 meses) y composición de inversiones */}
      <div className="grid gap-4 lg:grid-cols-2">
        <MonthlyHistoryChart history={data.history ?? []} />
        <PortfolioBreakdownCard
          breakdown={data.portfolio_breakdown ?? { by_platform: [], by_asset_type: [] }}
          totalUsd={data.kpis.investments_total_usd}
          totalArs={data.kpis.investments_total_ars}
          refreshing={refreshingMarket}
          onRefresh={onRefreshMarket}
        />
      </div>

      {/* Alertas de posibles duplicados */}
      {data.duplicate_alerts.length > 0 ? (
        <section className="silo-card rounded-2xl border border-warn/30 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-warn">
            <AlertTriangle className="size-4" aria-hidden />
            Posibles duplicados detectados ({data.duplicate_alerts.length})
          </div>
          <ul className="space-y-1.5 text-xs text-fg-2">
            {data.duplicate_alerts.map((a) => (
              <li key={`${a.tx_a_id}-${a.tx_b_id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-2/70 px-3 py-2">
                <span>
                  <strong className="text-fg">{a.description_a}</strong> ({a.occurred_at_a}) y{' '}
                  <strong className="text-fg">{a.description_b}</strong> ({a.occurred_at_b})
                </span>
                <span className="tabular-nums text-warn">
                  {fmtMoney(a.amount, a.currency)} · {a.reason}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Gastos por categoría vs presupuesto */}
        <section className="silo-card rounded-2xl p-5">
          <SectionHead title="Categorías del mes">
            <Button size="sm" variant="ghost" onClick={() => onGoTab('cuentas')}>
              Presupuestos
            </Button>
          </SectionHead>
          {data.categories.length === 0 ? (
            <Empty icon={Wallet} title="Sin gastos este mes">Registrá un gasto o importá un resumen para ver el desglose.</Empty>
          ) : (
            <div className="space-y-3">
              {data.categories.map((cat) => {
                const widthPct = Math.min(100, (cat.spent_ars / maxCat) * 100);
                const budgetRatio = cat.budget_ars && cat.budget_ars > 0 ? Math.min(100, (cat.spent_ars / cat.budget_ars) * 100) : widthPct;
                return (
                  <div key={cat.category} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-fg">{cat.category}</span>
                      <span className="tabular-nums text-fg-2">
                        {fmtArs(cat.spent_ars)}
                        {cat.budget_ars !== null ? (
                          <span className={cx('ml-1', cat.over_budget ? 'text-danger font-semibold' : 'text-fg-3')}>
                            / {fmtArs(cat.budget_ars)} ({cat.pct}%)
                          </span>
                        ) : null}
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-surface-2">
                      <div
                        className={cx('h-full rounded-full transition-all', cat.over_budget ? 'bg-danger' : 'bg-accent')}
                        style={{ width: `${Math.max(2, budgetRatio)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Proyección de cuotas próximos 3 meses */}
        <section className="silo-card rounded-2xl p-5">
          <SectionHead title="Proyección de cuotas (3 meses)">
            <Button size="sm" variant="ghost" onClick={() => onGoTab('tarjetas')}>
              Ver tarjetas
            </Button>
          </SectionHead>
          <div className="space-y-2.5">
            {data.installment_projection.slice(0, 3).map((p) => (
              <div key={p.month} className="flex items-center justify-between rounded-xl border border-line bg-surface-2/50 px-3.5 py-2.5">
                <div>
                  <div className="text-sm font-medium tabular-nums">{p.month}</div>
                  <div className="text-xs text-fg-3">
                    {p.count === 0 ? 'Sin cuotas registradas' : `${p.count} cuota(s) proyectada(s)`}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-sm font-semibold tabular-nums">{fmtArs(p.total_ars)}</div>
                  <div className="text-[0.72rem] text-fg-3 tabular-nums">
                    ≈ {fmtUsd(arsToUsd(p.total_ars, data.settings.usd_rate))}
                    {p.total_usd > 0 ? ` · directo ${fmtUsd(p.total_usd)}` : ''}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Cuentas resumen */}
      {data.accounts.length > 0 ? (
        <section className="silo-card rounded-2xl p-5">
          <SectionHead title="Saldos por cuenta" />
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {data.accounts.map((acc) => (
              <div key={acc.id} className="rounded-xl border border-line bg-surface-2/40 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{acc.name}</span>
                  <Badge tone="neutral">{ACCOUNT_KIND_LABEL[acc.kind]}</Badge>
                </div>
                <div className="mt-1.5 text-lg font-semibold tabular-nums">{fmtMoney(acc.balance, acc.currency)}</div>
                <div className="text-[0.72rem] text-fg-3 tabular-nums">
                  {isUsdCur(acc.currency)
                    ? `≈ ${fmtArs(acc.balance_ars)}`
                    : `≈ ${fmtUsd(arsToUsd(acc.balance_ars, data.settings.usd_rate))}`}{' '}
                  · {acc.institution}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  icon: typeof Wallet;
  tone?: 'accent' | 'danger';
}) {
  return (
    <div className="silo-card rounded-2xl p-4">
      <div className="flex items-center justify-between gap-2 text-xs text-fg-3">
        <span>{label}</span>
        <Icon className={cx('size-4', tone === 'accent' ? 'text-accent' : tone === 'danger' ? 'text-danger' : 'text-fg-3')} aria-hidden />
      </div>
      <div className={cx('mt-2 text-xl font-semibold tracking-tight tabular-nums', tone === 'danger' && 'text-danger')}>{value}</div>
      <div className="mt-1 text-[0.74rem] text-fg-3">{sub}</div>
    </div>
  );
}

const SLICE_COLORS = [
  'bg-accent',
  'bg-fg-2',
  'bg-sky-500/80',
  'bg-amber-500/80',
  'bg-violet-500/75',
  'bg-fg-3/60',
];

function shortMonthLabel(ym: string): string {
  const parts = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!parts) return ym;
  const names = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  return names[Number(parts[2]) - 1] ?? ym;
}

function MonthlyHistoryChart({ history }: { history: FinanzasHistoryPoint[] }) {
  const maxVal = Math.max(1, ...history.map((h) => Math.max(h.income_ars, h.expense_ars)));
  const chartH = 128;
  const colW = 64;
  const svgW = Math.max(colW * history.length, 320);

  return (
    <section className="silo-card rounded-2xl p-5">
      <SectionHead title="Evolución mensual (6 meses)">
        <div className="flex items-center gap-3 text-[0.72rem] text-fg-3">
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-sm bg-accent" />
            Ingresos
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-sm bg-fg-3/50" />
            Gastos
          </span>
        </div>
      </SectionHead>
      {history.length === 0 ? (
        <Empty icon={TrendingUp} title="Sin historial todavía">Importá movimientos o registrá ingresos/gastos para ver la evolución.</Empty>
      ) : (
        <div className="space-y-2">
          <svg
            viewBox={`0 0 ${svgW} ${chartH + 26}`}
            className="h-44 w-full overflow-visible"
            role="img"
            aria-label="Evolución mensual de ingresos y gastos"
          >
            {/* Líneas guía sutiles */}
            <line x1={0} y1={chartH} x2={svgW} y2={chartH} stroke="currentColor" className="text-line" strokeWidth={1} />
            <line x1={0} y1={chartH / 2} x2={svgW} y2={chartH / 2} stroke="currentColor" className="text-line" strokeWidth={0.75} strokeDasharray="3 3" opacity={0.6} />
            {history.map((h, i) => {
              const xCenter = i * colW + colW / 2;
              const incH = h.income_ars > 0 ? Math.max(3, (h.income_ars / maxVal) * (chartH - 10)) : 0;
              const expH = h.expense_ars > 0 ? Math.max(3, (h.expense_ars / maxVal) * (chartH - 10)) : 0;
              return (
                <g key={h.month}>
                  <title>{`${h.month}: Ingresos ${fmtArs(h.income_ars)} · Gastos ${fmtArs(h.expense_ars)} · Neto ${fmtArs(h.net_ars)}`}</title>
                  <rect
                    x={xCenter - 15}
                    y={chartH - incH}
                    width={13}
                    height={incH}
                    rx={3}
                    className="fill-accent transition-all"
                  />
                  <rect
                    x={xCenter + 2}
                    y={chartH - expH}
                    width={13}
                    height={expH}
                    rx={3}
                    className="fill-fg-3/50 transition-all"
                  />
                  <text
                    x={xCenter}
                    y={chartH + 17}
                    textAnchor="middle"
                    className="fill-fg-3 text-[10px]"
                  >
                    {shortMonthLabel(h.month)}
                  </text>
                </g>
              );
            })}
          </svg>
          <div className="grid grid-cols-3 gap-2 border-t border-line pt-2.5 sm:grid-cols-6">
            {history.map((h) => (
              <div key={h.month} className="text-center">
                <div className="text-[0.68rem] text-fg-3">{shortMonthLabel(h.month)}</div>
                <div className={cx('text-[0.72rem] font-medium tabular-nums', h.net_ars >= 0 ? 'text-accent' : 'text-danger')}>
                  {h.net_ars >= 0 ? '+' : ''}
                  {Math.round(h.net_ars / 1000)}k
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function SegmentedPortfolioBar({ slices }: { slices: FinanzasPortfolioSlice[] }) {
  if (slices.length === 0) return null;
  return (
    <div className="space-y-2">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-2">
        {slices.map((s, i) => (
          <div
            key={s.key}
            title={`${s.label}: ${fmtUsd(s.usd)} (${s.pct}%)`}
            className={cx('h-full transition-all', SLICE_COLORS[i % SLICE_COLORS.length])}
            style={{ width: `${Math.max(s.pct > 0 ? 1.5 : 0, s.pct)}%` }}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {slices.map((s, i) => (
          <span key={s.key} className="inline-flex items-center gap-1.5 text-fg-2">
            <span className={cx('size-2 rounded-sm', SLICE_COLORS[i % SLICE_COLORS.length])} />
            <span className="font-medium text-fg">{s.label}</span>
            <span className="tabular-nums text-fg-3">
              {fmtUsd(s.usd)} · {fmtArs(s.ars)} ({s.pct}%)
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

function PortfolioBreakdownCard({
  breakdown,
  totalUsd,
  totalArs,
  refreshing,
  onRefresh,
}: {
  breakdown: { by_platform: FinanzasPortfolioSlice[]; by_asset_type: FinanzasPortfolioSlice[] };
  totalUsd: number;
  totalArs: number;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const hasData = breakdown.by_platform.length > 0;
  return (
    <section className="silo-card rounded-2xl p-5">
      <SectionHead title="Composición de inversiones">
        <Button size="sm" icon={RefreshCw} onClick={onRefresh} loading={refreshing}>
          Actualizar cotizaciones
        </Button>
      </SectionHead>
      {!hasData ? (
        <Empty icon={TrendingUp} title="Sin posiciones cargadas">Agregá posiciones o importá PDF de Balanz / Binance.</Empty>
      ) : (
        <div className="space-y-4">
          <div className="text-xs text-fg-3 tabular-nums">
            Total valuado: <strong className="text-fg">{fmtUsd(totalUsd)}</strong> · <strong className="text-fg">{fmtArs(totalArs)}</strong>
          </div>
          <div className="space-y-1.5">
            <div className="text-[0.72rem] font-medium text-fg-3 uppercase tracking-wide">Por plataforma</div>
            <SegmentedPortfolioBar slices={breakdown.by_platform} />
          </div>
          <div className="space-y-1.5">
            <div className="text-[0.72rem] font-medium text-fg-3 uppercase tracking-wide">Por tipo de activo</div>
            <SegmentedPortfolioBar slices={breakdown.by_asset_type} />
          </div>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Tab 1b: Asistente IA e Inteligencia Proactiva
// ---------------------------------------------------------------------------

const QUICK_AI_PROMPTS = [
  '¿En qué se me fue la plata este mes?',
  '¿Cuánto gasto por año en suscripciones?',
  '¿Cómo está diversificada mi cartera?',
  '¿Cuánto puedo invertir este mes?',
];

const SEVERITY_META: Record<FinanzasInsightAlert['severity'], { label: string; tone: 'warn' | 'ok' | 'neutral' }> = {
  warn: { label: 'Atención', tone: 'warn' },
  opportunity: { label: 'Oportunidad', tone: 'ok' },
  info: { label: 'Info', tone: 'neutral' },
};

function AlertCard({ alert, compact }: { alert: FinanzasInsightAlert; compact?: boolean }) {
  const meta = SEVERITY_META[alert.severity];
  return (
    <div
      className={cx(
        'rounded-xl border px-3.5 py-2.5',
        alert.severity === 'warn'
          ? 'border-warn/30 bg-warn/5'
          : alert.severity === 'opportunity'
            ? 'border-accent/30 bg-accent/5'
            : 'border-line bg-surface-2/50',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-fg">{alert.title}</span>
        <div className="flex items-center gap-1.5">
          {alert.metric ? <span className="text-[0.7rem] font-medium tabular-nums text-fg-2">{alert.metric}</span> : null}
          <Badge tone={meta.tone}>{meta.label}</Badge>
        </div>
      </div>
      <p className={cx('mt-1 text-xs text-fg-2', compact && 'line-clamp-2')}>{alert.detail}</p>
    </div>
  );
}

function AsistenteIaTab({
  data,
  month,
  insights,
  insightsLoading,
  reloadAll,
  notify,
  fail,
}: {
  data: FinanzasOverview;
  month: string;
  insights: FinanzasInsights | null;
  insightsLoading: boolean;
  reloadAll: () => void;
  notify: (msg: string) => void;
  fail: (err: unknown) => void;
}) {
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [askResult, setAskResult] = useState<FinanzasAskResponse | null>(null);
  const [askError, setAskError] = useState<string | null>(null);

  const [simAmount, setSimAmount] = useState('300000');
  const [simInst, setSimInst] = useState('6');
  const [simBusy, setSimBusy] = useState(false);
  const [simResult, setSimResult] = useState<FinanzasInstallmentSimulation | null>(null);

  const [savingKey, setSavingKey] = useState<string | null>(null);

  const askAi = async (qRaw?: string) => {
    const q = (qRaw ?? question).trim();
    if (q.length < 2) return;
    setQuestion(q);
    setAsking(true);
    setAskError(null);
    try {
      const res = await api<FinanzasAskResponse>('/finanzas/ask?scope=personal', {
        method: 'POST',
        body: { question: q, month },
      });
      setAskResult(res);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : 'No se pudo consultar al asistente IA');
    } finally {
      setAsking(false);
    }
  };

  const runSimulation = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number(simAmount.replace(',', '.'));
    const installments = Math.round(Number(simInst));
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(installments) || installments < 1 || installments > 60) {
      fail(new Error('Ingresá un monto positivo y cuotas entre 1 y 60.'));
      return;
    }
    setSimBusy(true);
    try {
      const res = await api<FinanzasInstallmentSimulation>('/finanzas/simulate?scope=personal', {
        method: 'POST',
        body: { amount_ars: amount, installments, month },
      });
      setSimResult(res);
    } catch (err) {
      fail(err);
    } finally {
      setSimBusy(false);
    }
  };

  const saveSubscriptionAsRecurring = async (sub: FinanzasDetectedSubscription) => {
    setSavingKey(sub.key);
    try {
      const day = Number(sub.last_seen.slice(8, 10));
      await api('/finanzas/recurring?scope=personal', {
        method: 'POST',
        body: {
          name: sub.name,
          kind: 'expense',
          category: sub.category,
          amount: sub.avg_amount,
          currency: sub.currency,
          day_of_month: Number.isInteger(day) && day >= 1 && day <= 31 ? day : 1,
          active: true,
        },
      });
      notify(`"${sub.name}" guardado como gasto fijo recurrente.`);
      reloadAll();
    } catch (err) {
      fail(err);
    } finally {
      setSavingKey(null);
    }
  };

  const createAndApplyRule = async (rule: FinanzasSuggestedRule) => {
    setSavingKey(rule.key);
    try {
      await api('/finanzas/rules?scope=personal', {
        method: 'POST',
        body: { pattern: rule.pattern, category: rule.category, active: true },
      });
      const applied = await api<{ updated: number; checked: number }>('/finanzas/rules/apply?scope=personal', {
        method: 'POST',
        body: { onlyUncategorized: false },
      });
      notify(`Regla "${rule.pattern}" → ${rule.category} creada y aplicada (${applied.updated} mov. actualizado(s)).`);
      reloadAll();
    } catch (err) {
      fail(err);
    } finally {
      setSavingKey(null);
    }
  };

  const verdictTone = (v: FinanzasInstallmentSimulation['verdict']) =>
    v === 'viable' ? 'ok' : v === 'ajustado' ? 'warn' : 'danger';

  return (
    <div className="space-y-5">
      {/* Asistente financiero IA */}
      <section className="silo-card rounded-2xl p-5">
        <SectionHead title="Asistente financiero IA">
          <span className="inline-flex items-center gap-1.5 text-[0.72rem] text-fg-3">
            <Lock className="size-3.5 text-accent" aria-hidden />
            Datos estructurados y fechados · sin nombres ni alias
          </span>
        </SectionHead>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void askAi();
          }}
          className="flex flex-col gap-2 sm:flex-row"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Preguntale algo sobre tus gastos, cuotas, suscripciones o cartera…"
            className={cx(inputCls, 'flex-1')}
          />
          <Button type="submit" variant="primary" icon={Send} loading={asking} disabled={question.trim().length < 2}>
            Preguntar
          </Button>
        </form>

        <div className="mt-3 flex flex-wrap gap-2">
          {QUICK_AI_PROMPTS.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => void askAi(chip)}
              disabled={asking}
              className="rounded-full border border-line bg-surface-2 px-3 py-1 text-xs text-fg-2 transition-colors hover:border-accent/40 hover:bg-accent/10 hover:text-accent disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </div>

        {askError ? <div className="mt-3"><ErrorBox>{askError}</ErrorBox></div> : null}

        {askResult ? (
          <div className="mt-4 rounded-xl border border-line bg-surface-2/60 p-4">
            <Markdown source={askResult.answer} className="text-sm" />
            <AnswerFeedback key={askResult.feedbackId} feedbackId={askResult.feedbackId} />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-[0.72rem] text-fg-3">
              <span>{askResult.privacyNote}</span>
              <span className="inline-flex items-center gap-1.5">
                <Badge tone="neutral">{askResult.provider}{askResult.isLocal ? ' · local' : ''}</Badge>
              </span>
            </div>
          </div>
        ) : null}
      </section>

      {insightsLoading && !insights ? (
        <Loading label="Analizando finanzas…" />
      ) : insights ? (
        <>
          {/* Diagnóstico y alertas */}
          <section className="silo-card rounded-2xl p-5">
            <SectionHead title="Diagnóstico y alertas">
              {insights.savings_rate_pct !== null ? (
                <Badge tone={insights.savings_rate_pct >= 20 ? 'ok' : insights.savings_rate_pct >= 0 ? 'neutral' : 'danger'}>
                  Tasa de ahorro {insights.savings_rate_pct}%
                </Badge>
              ) : null}
            </SectionHead>
            {insights.alerts.length === 0 ? (
              <Empty icon={Sparkles} title="Sin alertas destacadas">Cargá más movimientos o posiciones para generar diagnósticos.</Empty>
            ) : (
              <div className="grid gap-2.5 md:grid-cols-2">
                {insights.alerts.map((a) => (
                  <AlertCard key={a.id} alert={a} />
                ))}
              </div>
            )}
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Simulador rápido de cuotas */}
            <section className="silo-card rounded-2xl p-5">
              <SectionHead title="Simulador rápido de cuotas">
                <Calculator className="size-4 text-fg-3" aria-hidden />
              </SectionHead>
              <form onSubmit={runSimulation} className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className={labelCls}>Monto total (ARS)</label>
                  <input
                    type="number"
                    min={1}
                    step="any"
                    value={simAmount}
                    onChange={(e) => setSimAmount(e.target.value)}
                    className={cx(inputCls, 'w-full tabular-nums')}
                  />
                </div>
                <div>
                  <label className={labelCls}>Cuotas</label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={simInst}
                    onChange={(e) => setSimInst(e.target.value)}
                    className={cx(inputCls, 'w-full tabular-nums')}
                  />
                </div>
                <div className="flex items-end">
                  <Button type="submit" variant="primary" loading={simBusy} className="w-full">
                    Simular
                  </Button>
                </div>
              </form>

              {simResult ? (
                <div className="mt-4 space-y-2.5 rounded-xl border border-line bg-surface-2/60 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold tabular-nums">
                      {fmtArs(simResult.monthly_ars)}/mes · <span className="text-fg-3">{fmtUsd(simResult.monthly_usd)}/mes</span>
                    </div>
                    <Badge tone={verdictTone(simResult.verdict)}>{simResult.verdict.toUpperCase()}</Badge>
                  </div>
                  <p className="text-xs text-fg-2">{simResult.explanation}</p>
                  <div className="flex flex-wrap gap-3 text-[0.72rem] text-fg-3 tabular-nums">
                    <span>Disponible inicial: <strong className="text-fg">{fmtArs(simResult.available_ars)}</strong></span>
                    <span>Flujo mín.: <strong className={simResult.min_projected_net_ars < 0 ? 'text-danger' : 'text-fg'}>{fmtArs(simResult.min_projected_net_ars)}</strong></span>
                    <span>Caja mín.: <strong className={simResult.min_projected_cash_ars < 0 ? 'text-danger' : 'text-fg'}>{fmtArs(simResult.min_projected_cash_ars)}</strong></span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 text-[0.72rem] text-fg-3 sm:grid-cols-3">
                    {simResult.projection.slice(0, 3).map((p) => (
                      <div key={p.month} className="rounded-lg bg-surface px-2.5 py-1.5 tabular-nums">
                        <div className="font-medium text-fg">{p.month}</div>
                        <div>Cuotas: {fmtArs(p.total_ars)}</div>
                        <div className={p.projected_net_ars < 0 ? 'text-danger' : ''}>Flujo: {fmtArs(p.projected_net_ars)}</div>
                        <div className={p.projected_ending_cash_ars < 0 ? 'text-danger font-semibold' : ''}>Caja: {fmtArs(p.projected_ending_cash_ars)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </section>

            {/* Top 6 comercios del mes */}
            <section className="silo-card rounded-2xl p-5">
              <SectionHead title={`Top comercios (${month})`} />
              {insights.top_merchants.length === 0 ? (
                <Empty icon={Wallet} title="Sin gastos registrados este mes">Los comercios aparecerán al cargar gastos.</Empty>
              ) : (
                <ul className="space-y-2">
                  {insights.top_merchants.map((m) => (
                    <li key={m.name} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface-2/40 px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-fg">{m.name}</div>
                        <div className="text-fg-3">
                          {m.category} · {m.count} pago(s)
                        </div>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        <div className="font-semibold text-fg">{fmtArs(m.ars)}</div>
                        <div className="text-fg-3">{fmtUsd(m.usd)}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Suscripciones y fijos detectados */}
            <section className="silo-card rounded-2xl p-5">
              <SectionHead title="Suscripciones y fijos detectados">
                <span className="text-xs tabular-nums text-fg-2">
                  {fmtArs(insights.subscriptions_monthly_ars)}/mes ·{' '}
                  <strong className="text-fg">{fmtArs(insights.subscriptions_annual_ars)}/año</strong> ({fmtUsd(insights.subscriptions_annual_usd)})
                </span>
              </SectionHead>
              {insights.detected_subscriptions.length === 0 ? (
                <Empty icon={CreditCard} title="Sin suscripciones detectadas">Se detectan automáticamente al repetir gastos en 2+ meses o servicios conocidos.</Empty>
              ) : (
                <ul className="space-y-2">
                  {insights.detected_subscriptions.map((s) => (
                    <li key={s.key} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface-2/40 px-3 py-2.5 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-fg">{s.name}</div>
                        <div className="text-fg-3 tabular-nums">
                          {fmtArs(s.monthly_ars)}/mes ({fmtUsd(s.monthly_usd)}) · Anual {fmtArs(s.annual_ars)} · {s.months_seen} mes(es)
                        </div>
                      </div>
                      {s.already_recurring ? (
                        <Badge tone="ok">Ya es fijo</Badge>
                      ) : (
                        <Button
                          size="sm"
                          loading={savingKey === s.key}
                          onClick={() => void saveSubscriptionAsRecurring(s)}
                        >
                          Guardar como fijo
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Reglas sugeridas */}
            <section className="silo-card rounded-2xl p-5">
              <SectionHead title="Reglas sugeridas" />
              {insights.suggested_rules.length === 0 ? (
                <Empty icon={CheckCircle2} title="Todo categorizado">No hay comercios repetidos sin regla en Otros o Transferencias.</Empty>
              ) : (
                <ul className="space-y-2">
                  {insights.suggested_rules.map((r) => (
                    <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface-2/40 px-3 py-2.5 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-fg">
                          “{r.pattern}” → <span className="text-accent">{r.category}</span>
                        </div>
                        <div className="text-fg-3 tabular-nums">
                          {r.merchant_sample} · {r.occurrences} veces · {fmtArs(r.total_ars)} (en {r.current_category})
                        </div>
                      </div>
                      <Button
                        size="sm"
                        loading={savingKey === r.key}
                        onClick={() => void createAndApplyRule(r)}
                      >
                        Crear regla y aplicar
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      ) : null}

      {/* Nota compacta del TC activo */}
      <div className="text-right text-[0.72rem] text-fg-3 tabular-nums">
        Cotización de referencia: 1 USD = {fmtArs(data.settings.usd_rate)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 2: Movimientos
// ---------------------------------------------------------------------------

function MovimientosTab({
  data,
  month,
  reload,
  notify,
  fail,
}: {
  data: FinanzasOverview;
  month: string;
  reload: () => void;
  notify: (msg: string) => void;
  fail: (err: unknown) => void;
}) {
  const [filterKind, setFilterKind] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');
  const [filterCat, setFilterCat] = useState<string>('');
  const [q, setQ] = useState('');
  const [pageOffset, setPageOffset] = useState(0);
  const PAGE_SIZE = 100;
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [ticketCandidates, setTicketCandidates] = useState<FinanzasSyncComprasCandidate[]>([]);
  const [linkingTicketId, setLinkingTicketId] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkCategory, setBulkCategory] = useState('');
  const [bulkKind, setBulkKind] = useState('');
  const [bulkStatus, setBulkStatus] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  const [kind, setKind] = useState<FinanzasTxKind>('expense');
  const [occurredAt, setOccurredAt] = useState(todayIso());
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Supermercado');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('ARS');
  const [accountId, setAccountId] = useState('');
  const [transferAccountId, setTransferAccountId] = useState('');
  const [cardId, setCardId] = useState('');
  const [installmentTotal, setInstallmentTotal] = useState('1');

  const txAsync = useAsync<{ transactions: FinanzasTransaction[]; total?: number; has_more?: boolean }>(
    () =>
      api<{ transactions: FinanzasTransaction[]; total?: number; has_more?: boolean }>(
        `/finanzas/transactions${qs({
          scope: 'personal',
          month,
          kind: filterKind || undefined,
          status: filterStatus || undefined,
          category: filterCat || undefined,
          q: q.trim() || undefined,
          limit: PAGE_SIZE,
          offset: pageOffset || undefined,
        })}`,
      ),
    [month, filterKind, filterStatus, filterCat, q, pageOffset, data.recent_transactions.length],
  );

  const createTx = async (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = Number(amount.replace(',', '.'));
    if (!description.trim() || !Number.isFinite(numAmount) || numAmount < 0) {
      fail(new Error('Completá descripción y un monto válido.'));
      return;
    }
    const totalInst = Number(installmentTotal) || 1;
    setSaving(true);
    try {
      await api('/finanzas/transactions?scope=personal', {
        method: 'POST',
        body: {
          kind,
          occurred_at: occurredAt,
          description: description.trim(),
          category,
          amount: numAmount,
          currency,
          account_id: accountId ? Number(accountId) : null,
          transfer_account_id: kind === 'transfer' && transferAccountId ? Number(transferAccountId) : null,
          card_id: cardId ? Number(cardId) : null,
          installment_total: totalInst > 1 ? totalInst : null,
          generate_installments: totalInst > 1,
        },
      });
      setDescription('');
      setAmount('');
      setInstallmentTotal('1');
      notify(totalInst > 1 ? `Movimiento registrado en ${totalInst} cuotas.` : 'Movimiento registrado.');
      reload();
      txAsync.reload();
    } catch (err) {
      fail(err);
    } finally {
      setSaving(false);
    }
  };

  const deleteTx = async (id: number) => {
    try {
      await api(`/finanzas/transactions/${id}?scope=personal`, { method: 'DELETE' });
      notify('Movimiento eliminado.');
      reload();
      txAsync.reload();
    } catch (err) {
      fail(err);
    }
  };

  const syncCompras = async () => {
    setSyncing(true);
    try {
      const res = await api<FinanzasSyncComprasResponse>(
        '/finanzas/transactions/sync-compras?scope=personal',
        { method: 'POST', body: {} },
      );
      setTicketCandidates(res.candidates ?? []);
      const candCount = res.candidates?.length ?? res.needs_confirmation ?? 0;
      const warnText = candCount > 0 ? ` · ${candCount} ticket(s) coinciden con un gasto existente (confirmá para vincular sin duplicar).` : '';
      notify(`Sincronización lista: ${res.imported} importado(s), ${res.skipped} omitido(s)${warnText}`);
      reload();
      txAsync.reload();
    } catch (err) {
      fail(err);
    } finally {
      setSyncing(false);
    }
  };

  const confirmTicketLink = async (cand: FinanzasSyncComprasCandidate) => {
    setLinkingTicketId(cand.ticket_id);
    try {
      await api('/finanzas/transactions/link-ticket?scope=personal', {
        method: 'POST',
        body: { transaction_id: cand.similar_tx_id, ticket_id: cand.ticket_id },
      });
      setTicketCandidates((prev) => prev.filter((c) => c.ticket_id !== cand.ticket_id));
      notify(`Ticket #${cand.ticket_id} vinculado al movimiento existente sin duplicar.`);
      reload();
      txAsync.reload();
    } catch (err) {
      fail(err);
    } finally {
      setLinkingTicketId(null);
    }
  };

  const forceImportTicket = async (cand: FinanzasSyncComprasCandidate) => {
    setLinkingTicketId(cand.ticket_id);
    try {
      await api('/finanzas/transactions/sync-compras?scope=personal', {
        method: 'POST',
        body: { force_import_ticket_ids: [cand.ticket_id] },
      });
      setTicketCandidates((prev) => prev.filter((c) => c.ticket_id !== cand.ticket_id));
      notify(`Ticket #${cand.ticket_id} importado como gasto independiente.`);
      reload();
      txAsync.reload();
    } catch (err) {
      fail(err);
    } finally {
      setLinkingTicketId(null);
    }
  };

  const toggleRentConfirmed = async (tx: FinanzasTransaction) => {
    try {
      await api(`/finanzas/transactions/${tx.id}?scope=personal`, {
        method: 'PATCH',
        body: { rent_confirmed: !tx.rent_confirmed },
      });
      notify(!tx.rent_confirmed ? 'Extracción confirmada como alquiler.' : 'Marca de alquiler quitada.');
      reload();
      txAsync.reload();
    } catch (err) {
      fail(err);
    }
  };

  const togglePartnerSplit = async (tx: FinanzasTransaction) => {
    try {
      await api(`/finanzas/transactions/${tx.id}?scope=personal`, {
        method: 'PATCH',
        body: { partner_split_applied: !tx.partner_split_applied },
      });
      notify(!tx.partner_split_applied ? 'Movimiento marcado para reparto de socios.' : 'Marca de reparto quitada.');
      reload();
      txAsync.reload();
    } catch (err) {
      fail(err);
    }
  };

  const list = txAsync.data?.transactions ?? [];
  const accountName = useMemo(() => new Map(data.accounts.map((a) => [a.id, a.name])), [data.accounts]);
  const cardName = useMemo(() => new Map(data.cards.map((c) => [c.id, c.name])), [data.cards]);
  const allVisibleSelected = list.length > 0 && list.every((t) => selectedIds.includes(t.id));

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(list.map((t) => t.id));
    }
  };

  const applyBulk = async () => {
    if (selectedIds.length === 0) return;
    const patch: { category?: string; kind?: FinanzasTxKind; status?: FinanzasTxStatus } = {};
    if (bulkCategory) patch.category = bulkCategory;
    if (bulkKind) patch.kind = bulkKind as FinanzasTxKind;
    if (bulkStatus) patch.status = bulkStatus as FinanzasTxStatus;
    if (Object.keys(patch).length === 0) {
      fail(new Error('Elegí al menos un campo (categoría, tipo o estado) para aplicar en lote.'));
      return;
    }
    setBulkBusy(true);
    try {
      const res = await api<{ updated: number }>('/finanzas/transactions/bulk?scope=personal', {
        method: 'POST',
        body: { ids: selectedIds, ...patch },
      });
      notify(`Actualizados ${res.updated} movimiento(s).`);
      setSelectedIds([]);
      setBulkCategory('');
      setBulkKind('');
      setBulkStatus('');
      reload();
      txAsync.reload();
    } catch (err) {
      fail(err);
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Formulario rápido */}
      <form onSubmit={createTx} className="silo-card rounded-2xl p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Nuevo movimiento</h2>
          <Button size="sm" icon={RefreshCw} onClick={syncCompras} loading={syncing}>
            Sincronizar tickets de Compras
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className={labelCls}>Tipo</label>
            <select value={kind} onChange={(e) => setKind(e.target.value as FinanzasTxKind)} className={cx(inputCls, 'w-full')}>
              {Object.entries(TX_KIND_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Fecha</label>
            <input type="date" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} className={cx(inputCls, 'w-full')} />
          </div>
          <div>
            <label className={labelCls}>Descripción</label>
            <input
              type="text"
              placeholder="Ej: Coto, Sueldo, Pago Visa..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className={cx(inputCls, 'w-full')}
            />
          </div>
          <div>
            <label className={labelCls}>Monto y moneda</label>
            <div className="flex gap-1.5">
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className={cx(inputCls, 'min-w-0 flex-1 tabular-nums')}
              />
              <select value={currency} onChange={(e) => setCurrency(e.target.value)} className={cx(inputCls, 'w-20 px-2')}>
                <option value="ARS">ARS</option>
                <option value="USD">USD</option>
                <option value="USDT">USDT</option>
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Categoría</label>
            <select value={category} onChange={(e) => setCategory(e.target.value)} className={cx(inputCls, 'w-full')}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>{kind === 'transfer' ? 'Cuenta origen' : 'Cuenta'}</label>
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={cx(inputCls, 'w-full')}>
              <option value="">Sin asignar</option>
              {data.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          {kind === 'transfer' ? (
            <div>
              <label className={labelCls}>Cuenta destino</label>
              <select value={transferAccountId} onChange={(e) => setTransferAccountId(e.target.value)} className={cx(inputCls, 'w-full')}>
                <option value="">Sin asignar</option>
                {data.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div>
              <label className={labelCls}>Tarjeta (opcional)</label>
              <select value={cardId} onChange={(e) => setCardId(e.target.value)} className={cx(inputCls, 'w-full')}>
                <option value="">Ninguna</option>
                {data.cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="flex items-end gap-2">
            {kind === 'expense' ? (
              <div className="w-24">
                <label className={labelCls}>Cuotas</label>
                <input
                  type="number"
                  min="1"
                  max="60"
                  value={installmentTotal}
                  onChange={(e) => setInstallmentTotal(e.target.value)}
                  className={cx(inputCls, 'w-full tabular-nums')}
                />
              </div>
            ) : null}
            <Button type="submit" variant="primary" icon={Plus} loading={saving} className="flex-1">
              Guardar
            </Button>
          </div>
        </div>
      </form>

      {/* Candidatos ticket <-> tarjeta/cuenta para vincular sin duplicar */}
      {ticketCandidates.length > 0 ? (
        <section className="silo-card rounded-2xl border border-warn/40 p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-warn">
              <AlertTriangle className="size-4" aria-hidden />
              Tickets de Compras que coinciden con un gasto existente ({ticketCandidates.length})
            </div>
            <Button size="sm" variant="ghost" onClick={() => setTicketCandidates([])}>
              Cerrar
            </Button>
          </div>
          <p className="mb-3 text-xs text-fg-2">
            No se duplicó ningún gasto. Confirmá para vincular el ticket al movimiento de tarjeta/cuenta o importalo aparte solo si fue otra compra.
          </p>
          <div className="space-y-2">
            {ticketCandidates.map((cand) => (
              <div key={cand.ticket_id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface-2/60 p-3 text-xs">
                <div>
                  <div className="font-medium text-fg">
                    Ticket #{cand.ticket_id} ({cand.store_code} · {cand.date} · {fmtArs(cand.total, true)})
                  </div>
                  <div className="text-fg-3">
                    Coincide con: <strong className="text-fg">{cand.similar_description}</strong> ({cand.similar_occurred_at} · {fmtArs(cand.similar_amount, true)})
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="primary"
                    loading={linkingTicketId === cand.ticket_id}
                    onClick={() => void confirmTicketLink(cand)}
                  >
                    Vincular sin duplicar
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={linkingTicketId === cand.ticket_id}
                    onClick={() => void forceImportTicket(cand)}
                  >
                    Importar aparte
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Filtros y tabla */}
      <section className="silo-card rounded-2xl p-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-fg-3" aria-hidden />
            <input
              type="text"
              placeholder="Buscar comercio, descripción..."
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPageOffset(0);
              }}
              className={cx(inputCls, 'w-full pl-9')}
            />
          </div>
          <select
            value={filterKind}
            onChange={(e) => {
              setFilterKind(e.target.value);
              setPageOffset(0);
            }}
            className={inputCls}
          >
            <option value="">Todos los tipos</option>
            {Object.entries(TX_KIND_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select
            value={filterStatus}
            onChange={(e) => {
              setFilterStatus(e.target.value);
              setPageOffset(0);
            }}
            className={inputCls}
          >
            <option value="">Todos los estados</option>
            {Object.entries(TX_STATUS_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select
            value={filterCat}
            onChange={(e) => {
              setFilterCat(e.target.value);
              setPageOffset(0);
            }}
            className={inputCls}
          >
            <option value="">Todas las categorías</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        {selectedIds.length > 0 ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-accent/30 bg-accent/10 px-3 py-2">
            <span className="text-xs font-semibold text-accent">
              {selectedIds.length} seleccionado(s)
            </span>
            <select value={bulkCategory} onChange={(e) => setBulkCategory(e.target.value)} className={cx(inputCls, 'h-8 text-xs')}>
              <option value="">Categoría…</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select value={bulkKind} onChange={(e) => setBulkKind(e.target.value)} className={cx(inputCls, 'h-8 text-xs')}>
              <option value="">Tipo…</option>
              {Object.entries(TX_KIND_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <select value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value)} className={cx(inputCls, 'h-8 text-xs')}>
              <option value="">Estado…</option>
              {Object.entries(TX_STATUS_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <Button size="sm" variant="primary" onClick={applyBulk} loading={bulkBusy}>
              Aplicar
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds([])}>
              Limpiar
            </Button>
          </div>
        ) : null}

        {list.length === 0 ? (
          <Empty icon={ArrowLeftRight} title="Sin movimientos para este filtro">Probá cambiar el mes o registrar un nuevo movimiento.</Empty>
        ) : (
          <div className="divide-y divide-line">
            <div className="flex items-center gap-2 pb-2 text-xs text-fg-3">
              <input
                type="checkbox"
                aria-label="Seleccionar todos los movimientos visibles"
                checked={allVisibleSelected}
                onChange={toggleSelectAll}
                className="size-3.5 accent-accent"
              />
              <span>Seleccionar todos ({list.length})</span>
            </div>
            {list.map((tx) => {
              const isIn = tx.kind === 'income';
              const isTransfer = tx.kind === 'transfer' || tx.kind === 'card_payment';
              const checked = selectedIds.includes(tx.id);
              return (
                <div key={tx.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <input
                      type="checkbox"
                      aria-label={`Seleccionar ${tx.description}`}
                      checked={checked}
                      onChange={() => toggleSelect(tx.id)}
                      className="size-3.5 shrink-0 accent-accent"
                    />
                    <span
                      className={cx(
                        'flex size-8 shrink-0 items-center justify-center rounded-xl',
                        isIn ? 'bg-accent/15 text-accent' : isTransfer ? 'bg-surface-2 text-fg-2' : 'bg-danger/10 text-danger',
                      )}
                    >
                      {isIn ? <ArrowDownLeft className="size-4" /> : isTransfer ? <ArrowLeftRight className="size-4" /> : <ArrowUpRight className="size-4" />}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium">{tx.description}</span>
                        {tx.installment_total && tx.installment_total > 1 ? (
                          <Badge tone="neutral">
                            {tx.installment_number}/{tx.installment_total}
                          </Badge>
                        ) : null}
                        {tx.status === 'pending' ? <Badge tone="warn">Pendiente</Badge> : null}
                        {tx.compras_ticket_id ? <Badge tone="ok">Ticket #{tx.compras_ticket_id}</Badge> : null}
                        {tx.rent_confirmed ? <Badge tone="ok">Alquiler confirmado</Badge> : null}
                        {tx.partner_split_applied ? <Badge tone="neutral">Reparto socios</Badge> : null}
                      </div>
                      <div className="text-xs text-fg-3">
                        {tx.occurred_at} · {TX_KIND_LABEL[tx.kind]} · {tx.category}
                        {tx.card_id && cardName.get(tx.card_id) ? ` · ${cardName.get(tx.card_id)}` : ''}
                        {tx.account_id && accountName.get(tx.account_id) ? ` · ${accountName.get(tx.account_id)}` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {tx.kind === 'expense' ? (
                      <button
                        type="button"
                        title="Confirmar/quitar esta extracción como alquiler (solo este movimiento)"
                        onClick={() => void toggleRentConfirmed(tx)}
                        className={cx(
                          'rounded-lg border px-2 py-1 text-[0.7rem] transition-colors',
                          tx.rent_confirmed
                            ? 'border-accent/40 bg-accent/15 text-accent'
                            : 'border-line text-fg-3 hover:border-accent/30 hover:text-fg',
                        )}
                      >
                        Alquiler
                      </button>
                    ) : null}
                    {tx.kind === 'income' || tx.kind === 'transfer' ? (
                      <button
                        type="button"
                        title="Aplicar/quitar reparto de socios en este movimiento"
                        onClick={() => void togglePartnerSplit(tx)}
                        className={cx(
                          'rounded-lg border px-2 py-1 text-[0.7rem] transition-colors',
                          tx.partner_split_applied
                            ? 'border-accent/40 bg-accent/15 text-accent'
                            : 'border-line text-fg-3 hover:border-accent/30 hover:text-fg',
                        )}
                      >
                        Socios
                      </button>
                    ) : null}
                    <span className={cx('text-sm font-semibold tabular-nums', isIn ? 'text-accent' : isTransfer ? 'text-fg-2' : 'text-fg')}>
                      {isIn ? '+' : tx.kind === 'expense' ? '-' : ''}
                      {fmtMoney(tx.amount, tx.currency)}
                    </span>
                    <button
                      type="button"
                      aria-label="Eliminar movimiento"
                      onClick={() => void deleteTx(tx.id)}
                      className="rounded-lg p-1.5 text-fg-3 hover:bg-danger/10 hover:text-danger"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                </div>
              );
            })}
            {(txAsync.data?.total ?? list.length) > PAGE_SIZE || pageOffset > 0 ? (
              <div className="flex items-center justify-between pt-3 text-xs text-fg-3">
                <span className="tabular-nums">
                  Mostrando {pageOffset + 1}–{pageOffset + list.length} de {txAsync.data?.total ?? list.length}
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pageOffset === 0}
                    onClick={() => setPageOffset((p) => Math.max(0, p - PAGE_SIZE))}
                  >
                    Anterior
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!txAsync.data?.has_more}
                    onClick={() => setPageOffset((p) => p + PAGE_SIZE)}
                  >
                    Siguiente
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 3: Tarjetas y Cuotas
// ---------------------------------------------------------------------------

function TarjetasTab({
  data,
  reload,
  notify,
  fail,
}: {
  data: FinanzasOverview;
  reload: () => void;
  notify: (msg: string) => void;
  fail: (err: unknown) => void;
}) {
  const [name, setName] = useState('');
  const [institution, setInstitution] = useState('ICBC');
  const [network, setNetwork] = useState('Visa');
  const [last4, setLast4] = useState('');
  const [closingDay, setClosingDay] = useState('');
  const [dueDay, setDueDay] = useState('');
  const [limitArs, setLimitArs] = useState('');
  const [saving, setSaving] = useState(false);
  const [projecting, setProjecting] = useState(false);

  const projectFutureInstallments = async () => {
    setProjecting(true);
    try {
      const res = await api<{ groups: number; created: number; skipped: number }>(
        '/finanzas/installments/project?scope=personal',
        { method: 'POST', body: {} },
      );
      notify(`Proyección lista: ${res.created} cuota(s) futura(s) creada(s) (${res.groups} grupo(s) revisados).`);
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setProjecting(false);
    }
  };

  const createCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await api('/finanzas/cards?scope=personal', {
        method: 'POST',
        body: {
          name: name.trim(),
          institution: institution.trim() || 'ICBC',
          network: network.trim() || 'Visa',
          last4: last4.trim() || null,
          closing_day: closingDay ? Number(closingDay) : null,
          due_day: dueDay ? Number(dueDay) : null,
          limit_ars: limitArs ? Number(limitArs) : null,
        },
      });
      setName('');
      setLast4('');
      setLimitArs('');
      notify('Tarjeta agregada.');
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setSaving(false);
    }
  };

  const deleteCard = async (id: number) => {
    try {
      await api(`/finanzas/cards/${id}?scope=personal`, { method: 'DELETE' });
      notify('Tarjeta eliminada.');
      reload();
    } catch (err) {
      fail(err);
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-2">
        {data.cards.map((c) => (
          <div key={c.id} className="silo-card rounded-2xl p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <CreditCard className="size-4 text-accent" aria-hidden />
                  <h3 className="text-base font-semibold">{c.name}</h3>
                </div>
                <p className="mt-0.5 text-xs text-fg-3">
                  {c.institution} · {c.network}
                  {c.last4 ? ` ·••• ${c.last4}` : ''}
                  {c.closing_day ? ` · Cierre día ${c.closing_day}` : ''}
                  {c.due_day ? ` · Vence día ${c.due_day}` : ''}
                </p>
              </div>
              <button
                type="button"
                aria-label="Eliminar tarjeta"
                onClick={() => void deleteCard(c.id)}
                className="rounded-lg p-1.5 text-fg-3 hover:bg-danger/10 hover:text-danger"
              >
                <Trash2 className="size-4" />
              </button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl bg-surface-2/60 p-3">
                <div className="text-[0.72rem] text-fg-3">Consumo del mes</div>
                <div className="mt-0.5 font-semibold tabular-nums">{fmtArs(c.month_spend_ars)}</div>
                {c.month_spend_usd > 0 ? <div className="text-[0.72rem] text-fg-3 tabular-nums">+ {fmtUsd(c.month_spend_usd)}</div> : null}
              </div>
              <div className="rounded-xl bg-surface-2/60 p-3">
                <div className="text-[0.72rem] text-fg-3">Cuotas futuras</div>
                <div className="mt-0.5 font-semibold tabular-nums">{fmtArs(c.pending_installments_ars)}</div>
                {c.limit_ars ? <div className="text-[0.72rem] text-fg-3 tabular-nums">Límite {fmtArs(c.limit_ars)}</div> : null}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Proyección detallada */}
      <section className="silo-card rounded-2xl p-5">
        <SectionHead title="Detalle de cuotas proyectadas">
          <Button size="sm" icon={RefreshCw} onClick={projectFutureInstallments} loading={projecting}>
            Proyectar faltantes
          </Button>
        </SectionHead>
        {data.installment_projection.slice(0, 3).every((p) => p.items.length === 0) ? (
          <Empty icon={CreditCard} title="Sin cuotas futuras">Al cargar un gasto en cuotas con generación automática, aparecerá aquí.</Empty>
        ) : (
          <div className="space-y-4">
            {data.installment_projection.slice(0, 3).map((p) => (
              <div key={p.month}>
                <div className="mb-1.5 flex items-center justify-between text-sm font-semibold">
                  <span className="tabular-nums">{p.month}</span>
                  <span className="tabular-nums text-accent">{fmtArs(p.total_ars)}</span>
                </div>
                {p.items.length > 0 ? (
                  <ul className="space-y-1">
                    {p.items.map((item) => (
                      <li key={item.id} className="flex items-center justify-between rounded-lg bg-surface-2/50 px-3 py-1.5 text-xs">
                        <span>
                          {item.description}{' '}
                          <span className="text-fg-3">
                            ({item.installment_number}/{item.installment_total})
                          </span>
                        </span>
                        <span className="tabular-nums font-medium">{fmtMoney(item.amount, item.currency)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Agregar tarjeta */}
      <form onSubmit={createCard} className="silo-card rounded-2xl p-5">
        <SectionHead title="Agregar tarjeta" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <input placeholder="Nombre (ej: Visa ICBC)" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} required />
          <input placeholder="Banco (ej: ICBC)" value={institution} onChange={(e) => setInstitution(e.target.value)} className={inputCls} />
          <input placeholder="Red (Visa/Master)" value={network} onChange={(e) => setNetwork(e.target.value)} className={inputCls} />
          <input placeholder="Últimos 4 dígitos" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value)} className={inputCls} />
          <input type="number" min="1" max="31" placeholder="Día cierre" value={closingDay} onChange={(e) => setClosingDay(e.target.value)} className={inputCls} />
          <input type="number" min="1" max="31" placeholder="Día vencimiento" value={dueDay} onChange={(e) => setDueDay(e.target.value)} className={inputCls} />
          <input type="number" min="0" placeholder="Límite ARS" value={limitArs} onChange={(e) => setLimitArs(e.target.value)} className={inputCls} />
          <Button type="submit" variant="primary" icon={Plus} loading={saving}>
            Agregar tarjeta
          </Button>
        </div>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 4: Inversiones
// ---------------------------------------------------------------------------

function InversionesTab({
  data,
  reload,
  notify,
  fail,
  refreshingMarket,
  onRefreshMarket,
  onGoImport,
}: {
  data: FinanzasOverview;
  reload: () => void;
  notify: (msg: string) => void;
  fail: (err: unknown) => void;
  refreshingMarket: boolean;
  onRefreshMarket: () => void;
  onGoImport: () => void;
}) {
  const [usdRate, setUsdRate] = useState(String(data.settings.usd_rate));
  const [platform, setPlatform] = useState<FinanzasPlatform>('Balanz');
  const [symbol, setSymbol] = useState('');
  const [name, setName] = useState('');
  const [assetType, setAssetType] = useState<FinanzasAssetType>('cedear');
  const [quantity, setQuantity] = useState('');
  const [avgCost, setAvgCost] = useState('');
  const [currentPrice, setCurrentPrice] = useState('');
  const [currency, setCurrency] = useState('ARS');
  const [saving, setSaving] = useState(false);

  const grouped = useMemo(() => {
    const map = new Map<string, FinanzasPosition[]>();
    for (const p of data.positions) {
      const list = map.get(p.platform) ?? [];
      list.push(p);
      map.set(p.platform, list);
    }
    return [...map.entries()];
  }, [data.positions]);

  const saveUsdRate = async () => {
    const val = Number(usdRate);
    if (!Number.isFinite(val) || val <= 0) return;
    try {
      await api('/finanzas/settings?scope=personal', { method: 'PUT', body: { usd_rate: val } });
      notify(`Tipo de cambio actualizado a $${val}.`);
      reload();
    } catch (err) {
      fail(err);
    }
  };

  const addPosition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!symbol.trim() || !name.trim()) return;
    setSaving(true);
    try {
      await api('/finanzas/positions?scope=personal', {
        method: 'POST',
        body: {
          platform,
          symbol: symbol.trim().toUpperCase(),
          name: name.trim(),
          asset_type: assetType,
          quantity: Number(quantity) || 0,
          avg_cost: Number(avgCost) || 0,
          current_price: Number(currentPrice) || Number(avgCost) || 0,
          currency,
        },
      });
      setSymbol('');
      setName('');
      setQuantity('');
      setAvgCost('');
      setCurrentPrice('');
      notify('Posición agregada.');
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setSaving(false);
    }
  };

  const updatePrice = async (id: number, raw: string) => {
    const val = Number(raw);
    if (!Number.isFinite(val) || val < 0) return;
    try {
      await api(`/finanzas/positions/${id}?scope=personal`, { method: 'PATCH', body: { current_price: val } });
      notify('Precio actualizado.');
      reload();
    } catch (err) {
      fail(err);
    }
  };

  const deletePosition = async (id: number) => {
    try {
      await api(`/finanzas/positions/${id}?scope=personal`, { method: 'DELETE' });
      notify('Posición eliminada.');
      reload();
    } catch (err) {
      fail(err);
    }
  };

  return (
    <div className="space-y-5">
      {/* Total cartera + TC referencia */}
      <div className="silo-card flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
        <div>
          <div className="text-xs text-fg-3">Total cartera consolidada</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="text-2xl font-semibold tabular-nums">{fmtUsd(data.kpis.investments_total_usd)}</span>
            <span className="text-base font-medium text-fg-2 tabular-nums">≈ {fmtArs(data.kpis.investments_total_ars)}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className={labelCls}>Tipo de cambio USD (ARS)</label>
            <input type="number" min="1" step="0.01" value={usdRate} onChange={(e) => setUsdRate(e.target.value)} className={cx(inputCls, 'w-32 tabular-nums')} />
          </div>
          <Button size="sm" onClick={saveUsdRate}>
            Guardar TC
          </Button>
          <Button size="sm" variant="primary" icon={RefreshCw} onClick={onRefreshMarket} loading={refreshingMarket}>
            Actualizar cotizaciones
          </Button>
          <Button size="sm" icon={Upload} onClick={onGoImport}>
            Importar PDF
          </Button>
        </div>
      </div>

      {/* Posiciones agrupadas por plataforma */}
      {grouped.length === 0 ? (
        <div className="silo-card rounded-2xl p-5">
          <Empty icon={TrendingUp} title="Sin posiciones cargadas">Agregá tus tenencias de Balanz, Bull Market o Binance abajo.</Empty>
        </div>
      ) : (
        grouped.map(([plat, items]) => {
          const totalArs = items.reduce((acc, i) => acc + i.market_value_ars, 0);
          const totalUsd = arsToUsd(totalArs, data.settings.usd_rate);
          return (
            <section key={plat} className="silo-card rounded-2xl p-5">
              <SectionHead title={plat}>
                <span className="text-sm font-semibold tabular-nums text-accent">
                  {fmtUsd(totalUsd)} <span className="font-normal text-fg-3">· {fmtArs(totalArs)}</span>
                </span>
              </SectionHead>
              <div className="divide-y divide-line">
                {items.map((p) => (
                  <PositionRow key={p.id} p={p} usdRate={data.settings.usd_rate} onUpdatePrice={updatePrice} onDelete={deletePosition} />
                ))}
              </div>
            </section>
          );
        })
      )}

      {/* Alta posición */}
      <form onSubmit={addPosition} className="silo-card rounded-2xl p-5">
        <SectionHead title="Agregar posición" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <select value={platform} onChange={(e) => setPlatform(e.target.value as FinanzasPlatform)} className={inputCls}>
            <option value="Balanz">Balanz</option>
            <option value="Bull Market">Bull Market</option>
            <option value="Binance">Binance</option>
            <option value="Otro">Otro</option>
          </select>
          <select value={assetType} onChange={(e) => setAssetType(e.target.value as FinanzasAssetType)} className={inputCls}>
            <option value="cedear">CEDEAR</option>
            <option value="bono">Bono</option>
            <option value="fci">FCI</option>
            <option value="accion">Acción</option>
            <option value="cripto">Cripto</option>
            <option value="usd">USD / Dólar</option>
            <option value="plazo_fijo">Plazo fijo</option>
            <option value="otro">Otro</option>
          </select>
          <input placeholder="Ticker (ej: SPY, BTC, AL30)" value={symbol} onChange={(e) => setSymbol(e.target.value)} className={inputCls} required />
          <input placeholder="Nombre" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} required />
          <input type="number" step="any" min="0" placeholder="Cantidad" value={quantity} onChange={(e) => setQuantity(e.target.value)} className={inputCls} required />
          <input type="number" step="any" min="0" placeholder="Costo promedio" value={avgCost} onChange={(e) => setAvgCost(e.target.value)} className={inputCls} />
          <input type="number" step="any" min="0" placeholder="Precio actual" value={currentPrice} onChange={(e) => setCurrentPrice(e.target.value)} className={inputCls} />
          <div className="flex gap-2">
            <select value={currency} onChange={(e) => setCurrency(e.target.value)} className={cx(inputCls, 'w-24')}>
              <option value="ARS">ARS</option>
              <option value="USD">USD</option>
              <option value="USDT">USDT</option>
            </select>
            <Button type="submit" variant="primary" icon={Plus} loading={saving} className="flex-1">
              Agregar
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}

function PositionRow({
  p,
  usdRate,
  onUpdatePrice,
  onDelete,
}: {
  p: FinanzasPosition;
  usdRate: number;
  onUpdatePrice: (id: number, price: string) => void;
  onDelete: (id: number) => void;
}) {
  const [priceDraft, setPriceDraft] = useState(String(p.current_price));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-semibold">{p.symbol}</span>
          <Badge tone="neutral">{p.asset_type}</Badge>
          <span className="truncate text-xs text-fg-3">{p.name}</span>
        </div>
        <div className="text-xs text-fg-3 tabular-nums">
          Cant: {p.quantity} · PPC: {fmtMoney(p.avg_cost, p.currency)}
          {p.pnl_pct !== null ? (
            <span className={cx('ml-2 font-medium', p.pnl >= 0 ? 'text-accent' : 'text-danger')}>
              {p.pnl >= 0 ? '+' : ''}
              {p.pnl_pct}%
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <input
          type="number"
          step="any"
          min="0"
          aria-label={`Precio actual de ${p.symbol}`}
          value={priceDraft}
          onChange={(e) => setPriceDraft(e.target.value)}
          onBlur={() => {
            if (Number(priceDraft) !== p.current_price) void onUpdatePrice(p.id, priceDraft);
          }}
          className={cx(inputCls, 'h-8 w-24 text-right text-xs tabular-nums')}
        />
        <div className="w-32 text-right tabular-nums">
          <div className="text-sm font-semibold">{fmtMoney(p.market_value, p.currency)}</div>
          <div className="text-[0.7rem] text-fg-3">
            {isUsdCur(p.currency)
              ? `≈ ${fmtArs(p.market_value_ars)}`
              : `≈ ${fmtUsd(arsToUsd(p.market_value_ars, usdRate))}`}
          </div>
        </div>
        <button
          type="button"
          aria-label="Eliminar posición"
          onClick={() => void onDelete(p.id)}
          className="rounded-lg p-1.5 text-fg-3 hover:bg-danger/10 hover:text-danger"
        >
          <Trash2 className="size-4" />
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 5: Cuentas, Fijos, Presupuestos e Importar
// ---------------------------------------------------------------------------

const FORMAT_LABELS: Record<FinanzasImportParserOption, string> = {
  auto: 'Detección automática',
  'mercado-pago': 'Mercado Pago (.csv / .xlsx)',
  'icbc-cuenta-pdf': 'ICBC Cuenta bancaria PDF',
  'icbc-visa-pdf': 'ICBC Visa PDF',
  'icbc-master-pdf': 'ICBC Mastercard PDF',
  'balanz-pdf': 'Balanz PDF',
  'binance-pdf': 'Binance PDF',
};

async function postImportForm<T>(path: string, formData: FormData): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { 'X-Requested-With': 'fetch', Accept: 'application/json' },
    credentials: 'same-origin',
    body: formData,
  });
  let payload: unknown = {};
  try {
    payload = await res.json();
  } catch {
    /* sin JSON */
  }
  if (!res.ok) {
    const msg =
      payload && typeof payload === 'object' && 'error' in payload && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `Error ${res.status}`;
    throw new Error(msg);
  }
  return payload as T;
}

function FileUploadImportCard({
  data,
  reload,
  notify,
  fail,
}: {
  data: FinanzasOverview;
  reload: () => void;
  notify: (msg: string) => void;
  fail: (err: unknown) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [parser, setParser] = useState<FinanzasImportParserOption>('auto');
  const [accountId, setAccountId] = useState('');
  const [cardId, setCardId] = useState('');
  const [ownerHint, setOwnerHint] = useState('');
  const [updateUsdRate, setUpdateUsdRate] = useState(true);
  const [dragActive, setDragActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [filePreview, setFilePreview] = useState<FinanzasFileImportPreviewResponse | null>(null);

  const buildForm = () => {
    if (!file) throw new Error('Elegí un archivo primero');
    const fd = new FormData();
    fd.append('file', file);
    fd.append('parser', parser);
    if (accountId) fd.append('account_id', accountId);
    if (cardId) fd.append('card_id', cardId);
    if (ownerHint.trim()) fd.append('owner_name_hint', ownerHint.trim());
    if (updateUsdRate) fd.append('update_usd_rate', 'true');
    return fd;
  };

  const handleSelectFile = (f: File | null) => {
    setFile(f);
    setFilePreview(null);
  };

  const runFilePreview = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const res = await postImportForm<FinanzasFileImportPreviewResponse>('/finanzas/import/file/preview?scope=personal', buildForm());
      setFilePreview(res);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const runFileCommit = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const res = await postImportForm<FinanzasFileImportCommitResponse>('/finanzas/import/file/commit?scope=personal', buildForm());
      if (res.kind === 'positions') {
        const extra = res.usd_rate_updated ? ` · TC actualizado a $${res.usd_rate_updated}` : '';
        notify(`Posiciones importadas: ${res.inserted ?? 0} nueva(s), ${res.updated ?? 0} actualizada(s)${extra}.`);
      } else {
        notify(`Importación lista: ${res.inserted ?? 0} nuevo(s), ${res.skipped ?? 0} duplicado(s) omitido(s).`);
      }
      setFilePreview(null);
      setFile(null);
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const suggestedUsdRate =
    filePreview && typeof filePreview.summary.usd_rate === 'number' && filePreview.summary.usd_rate > 0
      ? filePreview.summary.usd_rate
      : null;

  return (
    <section className="silo-card rounded-2xl p-5">
      <SectionHead title="Subir archivo (.csv, .xlsx, .pdf)" />
      <div className="space-y-3">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const dropped = e.dataTransfer.files?.[0] ?? null;
            if (dropped) handleSelectFile(dropped);
          }}
          className={cx(
            'flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-5 text-center transition',
            dragActive ? 'border-accent bg-accent/10' : 'border-line bg-surface-2/40',
          )}
        >
          <Upload className="size-5 text-fg-3" aria-hidden />
          <div className="text-sm text-fg-2">
            {file ? (
              <span>
                <strong>{file.name}</strong> ({(file.size / 1024).toFixed(1)} KB)
              </span>
            ) : (
              'Arrastrá un resumen de Mercado Pago (.csv/.xlsx), ICBC Cuenta/Visa/Master (.pdf), Balanz o Binance (.pdf)'
            )}
          </div>
          <label className="cursor-pointer rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:border-accent">
            Elegir archivo
            <input
              type="file"
              accept=".csv,.xlsx,.pdf"
              className="hidden"
              onChange={(e) => handleSelectFile(e.target.files?.[0] ?? null)}
            />
          </label>
        </div>

        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <select value={parser} onChange={(e) => setParser(e.target.value as FinanzasImportParserOption)} className={inputCls}>
            {(Object.keys(FORMAT_LABELS) as FinanzasImportParserOption[]).map((k) => (
              <option key={k} value={k}>
                {FORMAT_LABELS[k]}
              </option>
            ))}
          </select>
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputCls}>
            <option value="">Cuenta destino (movimientos)</option>
            {data.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <select value={cardId} onChange={(e) => setCardId(e.target.value)} className={inputCls}>
            <option value="">Tarjeta destino (opcional)</option>
            {data.cards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Nombre propio (transferencias MP)"
            value={ownerHint}
            onChange={(e) => setOwnerHint(e.target.value)}
            className={inputCls}
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <Button icon={Upload} onClick={runFilePreview} loading={busy} disabled={!file}>
            Previsualizar archivo
          </Button>
          {filePreview && filePreview.total > 0 ? (
            <Button variant="primary" icon={CheckCircle2} onClick={runFileCommit} loading={busy}>
              Confirmar importación
            </Button>
          ) : null}
        </div>

        {filePreview ? (
          <div className="space-y-2 rounded-xl border border-line bg-surface-2/40 p-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-fg-2">
              <Badge tone="accent">{FORMAT_LABELS[filePreview.detected_format]}</Badge>
              {filePreview.kind === 'transactions' ? (
                <>
                  <span>
                    Movimientos: <strong>{filePreview.total}</strong>
                  </span>
                  <span>
                    · Duplicados: <strong>{filePreview.duplicates}</strong>
                  </span>
                  {typeof filePreview.summary.final_balance === 'number' ? (
                    <span>· Saldo final: {fmtArs(filePreview.summary.final_balance, true)}</span>
                  ) : null}
                  {typeof filePreview.summary.saldo_actual_ars === 'number' ? (
                    <span>· Saldo resumen: {fmtArs(filePreview.summary.saldo_actual_ars, true)}</span>
                  ) : null}
                  {typeof filePreview.summary.saldo_actual_usd === 'number' && filePreview.summary.saldo_actual_usd > 0 ? (
                    <span>· USD: {fmtUsd(filePreview.summary.saldo_actual_usd)}</span>
                  ) : null}
                </>
              ) : (
                <>
                  <span>
                    Posiciones: <strong>{filePreview.total}</strong>
                  </span>
                  {typeof filePreview.summary.total_positions_ars === 'number' ? (
                    <span>· Total: {fmtArs(filePreview.summary.total_positions_ars)}</span>
                  ) : null}
                  {typeof filePreview.summary.total_positions_usd === 'number' ? (
                    <span>· Total: {fmtUsd(filePreview.summary.total_positions_usd)}</span>
                  ) : null}
                  {suggestedUsdRate ? (
                    <label className="ml-auto flex items-center gap-1.5 text-fg-2">
                      <input type="checkbox" checked={updateUsdRate} onChange={(e) => setUpdateUsdRate(e.target.checked)} />
                      Actualizar TC MEP ({fmtArs(suggestedUsdRate, true)})
                    </label>
                  ) : null}
                </>
              )}
            </div>

            {filePreview.warnings.length > 0 ? (
              <div className="space-y-1 rounded-lg bg-amber-500/10 px-2.5 py-2 text-xs text-amber-200">
                {filePreview.warnings.map((w, i) => (
                  <div key={i} className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            ) : null}

            {filePreview.kind === 'transactions' ? (
              <div className="max-h-60 space-y-1 overflow-y-auto text-xs">
                {filePreview.rows.map((item) => (
                  <div
                    key={item.source_ref}
                    className={cx(
                      'flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5',
                      item.duplicate ? 'bg-surface-2 text-fg-3 line-through' : 'bg-surface',
                    )}
                  >
                    <span className="truncate">
                      {item.occurred_at} · {item.description}
                      <span className="ml-1.5 text-fg-3">({item.category})</span>
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">
                      {fmtMoney(item.amount, item.currency)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="max-h-60 space-y-1 overflow-y-auto text-xs">
                {filePreview.positions.map((pos) => (
                  <div key={`${pos.platform}-${pos.symbol}`} className="flex items-center justify-between gap-2 rounded-lg bg-surface px-2.5 py-1.5">
                    <span className="truncate">
                      <strong>{pos.symbol}</strong> · {pos.name}
                      <span className="ml-1.5 text-fg-3">({pos.asset_type})</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-fg-2">
                      {pos.quantity} × {fmtMoney(pos.current_price ?? 0, pos.currency ?? 'ARS')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function CategoryRulesCard({
  reload,
  notify,
  fail,
}: {
  reload: () => void;
  notify: (msg: string) => void;
  fail: (err: unknown) => void;
}) {
  const rulesAsync = useAsync<{ rules: FinanzasCategoryRule[] }>(
    () => api<{ rules: FinanzasCategoryRule[] }>('/finanzas/rules?scope=personal'),
    [],
  );
  const [pattern, setPattern] = useState('');
  const [category, setCategory] = useState('Verdulería');
  const [kind, setKind] = useState('');
  const [priority, setPriority] = useState('100');
  const [busy, setBusy] = useState(false);

  const rules = rulesAsync.data?.rules ?? [];

  const createRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pattern.trim()) return;
    setBusy(true);
    try {
      await api('/finanzas/rules?scope=personal', {
        method: 'POST',
        body: {
          pattern: pattern.trim(),
          category,
          kind: kind ? (kind as FinanzasTxKind) : null,
          priority: Number(priority) || 100,
          active: true,
        },
      });
      setPattern('');
      notify('Regla de categorización creada.');
      rulesAsync.reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const toggleRule = async (rule: FinanzasCategoryRule) => {
    try {
      await api(`/finanzas/rules/${rule.id}?scope=personal`, {
        method: 'PATCH',
        body: { active: !rule.active },
      });
      rulesAsync.reload();
    } catch (err) {
      fail(err);
    }
  };

  const deleteRule = async (id: number) => {
    try {
      await api(`/finanzas/rules/${id}?scope=personal`, { method: 'DELETE' });
      notify('Regla eliminada.');
      rulesAsync.reload();
    } catch (err) {
      fail(err);
    }
  };

  const applyRules = async () => {
    setBusy(true);
    try {
      const res = await api<{ updated: number; checked: number }>('/finanzas/rules/apply?scope=personal', {
        method: 'POST',
        body: { onlyUncategorized: false },
      });
      notify(`Reglas aplicadas: ${res.updated} de ${res.checked} movimiento(s) actualizado(s).`);
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="silo-card rounded-2xl p-5">
      <SectionHead title="Reglas de categorización">
        <Button size="sm" icon={Sparkles} onClick={applyRules} loading={busy}>
          Aplicar a movimientos existentes
        </Button>
      </SectionHead>
      <div className="mb-3 space-y-1.5">
        {rules.length === 0 ? (
          <p className="text-xs text-fg-3">
            Aún no hay reglas propias. Ej: <code className="rounded bg-surface-2 px-1">delyfrutas</code> → Verdulería.
          </p>
        ) : (
          rules.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-2/50 px-3 py-2 text-sm">
              <div className="flex min-w-0 items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={`Activar regla ${r.pattern}`}
                  checked={r.active}
                  onChange={() => void toggleRule(r)}
                  className="size-3.5 accent-accent"
                />
                <span className={cx('font-mono text-xs', !r.active && 'line-through text-fg-3')}>{r.pattern}</span>
                <span className="text-xs text-fg-3">→</span>
                <Badge tone="neutral">{r.category}</Badge>
                {r.kind ? <span className="text-[0.72rem] text-fg-3">({TX_KIND_LABEL[r.kind]})</span> : null}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[0.7rem] text-fg-3 tabular-nums">P{r.priority}</span>
                <button
                  type="button"
                  aria-label="Eliminar regla"
                  onClick={() => void deleteRule(r.id)}
                  className="rounded-lg p-1 text-fg-3 hover:bg-danger/10 hover:text-danger"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
      <form onSubmit={createRule} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <input
          placeholder="Texto contiene (ej: delyfrutas)"
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          className={inputCls}
          required
        />
        <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select value={kind} onChange={(e) => setKind(e.target.value)} className={inputCls}>
          <option value="">Mantener tipo</option>
          {Object.entries(TX_KIND_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input
          type="number"
          min="0"
          max="10000"
          placeholder="Prioridad"
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
          className={cx(inputCls, 'tabular-nums')}
        />
        <Button type="submit" variant="primary" icon={Plus} loading={busy}>
          Agregar regla
        </Button>
      </form>
    </section>
  );
}

function CuentasImportTab({
  data,
  reload,
  notify,
  fail,
}: {
  data: FinanzasOverview;
  reload: () => void;
  notify: (msg: string) => void;
  fail: (err: unknown) => void;
}) {
  // Ajustes personales (Fase 1)
  const [savingsMin, setSavingsMin] = useState(String(data.settings.savings_goal_min ?? 0));
  const [savingsMax, setSavingsMax] = useState(String(data.settings.savings_goal_max ?? 0));
  const [psEnabled, setPsEnabled] = useState(Boolean(data.settings.partner_split?.enabled));
  const [psFeePct, setPsFeePct] = useState(String(data.settings.partner_split?.fee_pct ?? 10));
  const [psSharePct, setPsSharePct] = useState(String(data.settings.partner_split?.share_pct ?? 50));
  const [psFeeLabel, setPsFeeLabel] = useState(data.settings.partner_split?.fee_label ?? '');
  const [psSampleGross, setPsSampleGross] = useState('1000000');

  const [mpMode, setMpMode] = useState<'disabled' | 'manual' | 'account'>(data.settings.mp_reserve?.mode ?? 'disabled');
  const [mpAmount, setMpAmount] = useState(String(data.settings.mp_reserve?.amount_ars ?? 0));
  const [mpAccountId, setMpAccountId] = useState(data.settings.mp_reserve?.account_id ? String(data.settings.mp_reserve.account_id) : '');
  const [mpInAvailable, setMpInAvailable] = useState(Boolean(data.settings.mp_reserve?.include_in_available));
  const [mpInNetWorth, setMpInNetWorth] = useState(data.settings.mp_reserve?.include_in_net_worth ?? true);
  const [mpLabel, setMpLabel] = useState(data.settings.mp_reserve?.label ?? 'Reserva MP Me');
  const [savingPersonal, setSavingPersonal] = useState(false);

  const savePersonalSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const minVal = Math.max(0, Number(savingsMin) || 0);
    const maxVal = Math.max(minVal, Number(savingsMax) || minVal);
    const feePct = Math.min(100, Math.max(0, Number(psFeePct) || 0));
    const sharePct = Math.min(100, Math.max(0, Number(psSharePct) || 0));
    const mpAmt = Math.max(0, Number(mpAmount) || 0);
    setSavingPersonal(true);
    try {
      await api('/finanzas/settings?scope=personal', {
        method: 'PUT',
        body: {
          savings_goal_min: minVal,
          savings_goal_max: maxVal,
          rent_confirmed_only: true,
          partner_split: {
            enabled: psEnabled,
            fee_pct: feePct,
            share_pct: sharePct,
            fee_label: psFeeLabel.trim() || null,
          },
          mp_reserve: {
            mode: mpMode,
            amount_ars: mpAmt,
            account_id: mpMode === 'account' && mpAccountId ? Number(mpAccountId) : null,
            include_in_available: mpInAvailable,
            include_in_net_worth: mpInNetWorth,
            label: mpLabel.trim() || 'Reserva MP Me',
          },
        },
      });
      notify('Ajustes personales guardados (sin reclasificar datos existentes).');
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setSavingPersonal(false);
    }
  };

  // Nueva cuenta
  const [accName, setAccName] = useState('');
  const [accInst, setAccInst] = useState('');
  const [accKind, setAccKind] = useState<FinanzasAccountKind>('bank');
  const [accCur, setAccCur] = useState('ARS');
  const [accInit, setAccInit] = useState('0');

  // Nuevo recurrente
  const [recName, setRecName] = useState('');
  const [recCat, setRecCat] = useState('Servicios');
  const [recAmount, setRecAmount] = useState('');
  const [recDay, setRecDay] = useState('1');

  // Presupuesto
  const [budCat, setBudCat] = useState('Supermercado');
  const [budLimit, setBudLimit] = useState('');

  // Importador
  const [importFormat, setImportFormat] = useState<'csv' | 'icbc-text'>('csv');
  const [importText, setImportText] = useState('');
  const [importAccountId, setImportAccountId] = useState('');
  const [importCardId, setImportCardId] = useState('');
  const [preview, setPreview] = useState<FinanzasImportPreviewResponse | null>(null);
  const [importing, setImporting] = useState(false);

  const addAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accName.trim()) return;
    try {
      await api('/finanzas/accounts?scope=personal', {
        method: 'POST',
        body: {
          name: accName.trim(),
          institution: accInst.trim() || accName.trim(),
          kind: accKind,
          currency: accCur,
          initial_balance: Number(accInit) || 0,
        },
      });
      setAccName('');
      setAccInst('');
      setAccInit('0');
      notify('Cuenta creada.');
      reload();
    } catch (err) {
      fail(err);
    }
  };

  const deleteAccount = async (id: number) => {
    try {
      await api(`/finanzas/accounts/${id}?scope=personal`, { method: 'DELETE' });
      notify('Cuenta eliminada.');
      reload();
    } catch (err) {
      fail(err);
    }
  };

  const addRecurring = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recName.trim()) return;
    try {
      await api('/finanzas/recurring?scope=personal', {
        method: 'POST',
        body: {
          name: recName.trim(),
          kind: 'expense',
          category: recCat,
          amount: Number(recAmount) || 0,
          currency: 'ARS',
          day_of_month: Number(recDay) || 1,
        },
      });
      setRecName('');
      setRecAmount('');
      notify('Gasto fijo agregado.');
      reload();
    } catch (err) {
      fail(err);
    }
  };

  const deleteRecurring = async (id: number) => {
    try {
      await api(`/finanzas/recurring/${id}?scope=personal`, { method: 'DELETE' });
      notify('Regla eliminada.');
      reload();
    } catch (err) {
      fail(err);
    }
  };

  const saveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/finanzas/budgets?scope=personal', {
        method: 'PUT',
        body: { category: budCat, limit_ars: Number(budLimit) || 0, active: true },
      });
      setBudLimit('');
      notify(`Presupuesto de ${budCat} guardado.`);
      reload();
    } catch (err) {
      fail(err);
    }
  };

  const deleteBudget = async (id: number) => {
    try {
      await api(`/finanzas/budgets/${id}?scope=personal`, { method: 'DELETE' });
      notify('Presupuesto eliminado.');
      reload();
    } catch (err) {
      fail(err);
    }
  };

  const runPreview = async () => {
    if (!importText.trim()) return;
    setImporting(true);
    try {
      const res = await api<FinanzasImportPreviewResponse>('/finanzas/import/preview?scope=personal', {
        method: 'POST',
        body: { format: importFormat, content: importText },
      });
      setPreview(res);
    } catch (err) {
      fail(err);
    } finally {
      setImporting(false);
    }
  };

  const runCommit = async () => {
    if (!importText.trim()) return;
    setImporting(true);
    try {
      const res = await api<{ inserted: number; skipped: number }>('/finanzas/import/commit?scope=personal', {
        method: 'POST',
        body: {
          format: importFormat,
          content: importText,
          account_id: importAccountId ? Number(importAccountId) : null,
          card_id: importCardId ? Number(importCardId) : null,
        },
      });
      notify(`Importación lista: ${res.inserted} nuevo(s), ${res.skipped} duplicado(s) omitido(s).`);
      setPreview(null);
      setImportText('');
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Ajustes personales (Fase 1) */}
      <form onSubmit={savePersonalSettings} className="silo-card rounded-2xl p-5 space-y-4">
        <SectionHead title="Ajustes personales">
          <Button type="submit" variant="primary" size="sm" loading={savingPersonal}>
            Guardar ajustes
          </Button>
        </SectionHead>
        <p className="text-xs text-fg-3">
          Configuración explícita y flexible: nunca reclasifica movimientos existentes automáticamente. El alquiler solo suma extracciones que confirmes manualmente en Movimientos.
        </p>

        <div className="grid gap-4 lg:grid-cols-3">
          {/* Ahorro objetivo sueldo 500-600k */}
          <div className="rounded-xl border border-line bg-surface-2/40 p-3.5 space-y-2.5">
            <div className="text-xs font-semibold text-fg">Ahorro objetivo sueldo (ARS)</div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={labelCls}>Mínimo</label>
                <input
                  type="number"
                  min={0}
                  step="10000"
                  value={savingsMin}
                  onChange={(e) => setSavingsMin(e.target.value)}
                  className={cx(inputCls, 'w-full tabular-nums')}
                />
              </div>
              <div>
                <label className={labelCls}>Máximo</label>
                <input
                  type="number"
                  min={0}
                  step="10000"
                  value={savingsMax}
                  onChange={(e) => setSavingsMax(e.target.value)}
                  className={cx(inputCls, 'w-full tabular-nums')}
                />
              </div>
            </div>
            <div className="text-[0.72rem] text-fg-3">
              Rango de referencia mensual sobre tu ahorro neto confirmado (definilo según tu situación).
            </div>
          </div>

          {/* Reparto socios configurable */}
          <div className="rounded-xl border border-line bg-surface-2/40 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-fg">Reparto socios configurable</span>
              <label className="inline-flex items-center gap-1.5 text-xs text-fg-2">
                <input
                  type="checkbox"
                  checked={psEnabled}
                  onChange={(e) => setPsEnabled(e.target.checked)}
                  className="size-3.5 accent-accent"
                />
                Activo
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={labelCls}>Descuento previo (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  value={psFeePct}
                  onChange={(e) => setPsFeePct(e.target.value)}
                  className={cx(inputCls, 'w-full tabular-nums')}
                />
              </div>
              <div>
                <label className={labelCls}>Tu parte del resto (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  value={psSharePct}
                  onChange={(e) => setPsSharePct(e.target.value)}
                  className={cx(inputCls, 'w-full tabular-nums')}
                />
              </div>
            </div>
            <input
              type="text"
              placeholder="Etiqueta opcional del % descontado (sin asumir destino)"
              value={psFeeLabel}
              onChange={(e) => setPsFeeLabel(e.target.value)}
              className={cx(inputCls, 'w-full text-xs')}
            />
            {(() => {
              const g = Math.max(0, Number(psSampleGross) || 0);
              const f = Math.min(100, Math.max(0, Number(psFeePct) || 0));
              const s = Math.min(100, Math.max(0, Number(psSharePct) || 0));
              const feeAmt = (g * f) / 100;
              const dist = g - feeAmt;
              const mine = (dist * s) / 100;
              return (
                <div className="rounded-lg bg-surface p-2 text-[0.72rem] text-fg-3 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <span>Ejemplo recibido:</span>
                    <input
                      type="number"
                      min={0}
                      value={psSampleGross}
                      onChange={(e) => setPsSampleGross(e.target.value)}
                      className="h-6 w-24 rounded border border-line bg-surface-2 px-1.5 text-xs text-fg tabular-nums"
                    />
                  </div>
                  <div className="tabular-nums">
                    Desc. {f}%: {fmtArs(feeAmt)} · Resto: {fmtArs(dist)} · Tuyo ({s}%): <strong className="text-fg">{fmtArs(mine)}</strong>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Reserva MP Me flexible sin doble conteo */}
          <div className="rounded-xl border border-line bg-surface-2/40 p-3.5 space-y-2.5">
            <div className="text-xs font-semibold text-fg">Reserva MP Me (sin doble conteo)</div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={mpMode}
                onChange={(e) => setMpMode(e.target.value as 'disabled' | 'manual' | 'account')}
                className={cx(inputCls, 'w-full text-xs')}
              >
                <option value="disabled">Desactivada</option>
                <option value="manual">Monto manual</option>
                <option value="account">Cuenta existente</option>
              </select>
              <input
                type="text"
                placeholder="Etiqueta"
                value={mpLabel}
                onChange={(e) => setMpLabel(e.target.value)}
                className={cx(inputCls, 'w-full text-xs')}
              />
            </div>
            {mpMode === 'manual' ? (
              <div>
                <label className={labelCls}>Monto reserva (ARS)</label>
                <input
                  type="number"
                  min={0}
                  step="1000"
                  value={mpAmount}
                  onChange={(e) => setMpAmount(e.target.value)}
                  className={cx(inputCls, 'w-full tabular-nums')}
                />
              </div>
            ) : mpMode === 'account' ? (
              <div>
                <label className={labelCls}>Cuenta vinculada (ya incluida en saldos)</label>
                <select value={mpAccountId} onChange={(e) => setMpAccountId(e.target.value)} className={cx(inputCls, 'w-full text-xs')}>
                  <option value="">Elegir cuenta…</option>
                  {data.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({fmtArs(a.balance_ars)})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {mpMode !== 'disabled' ? (
              <div className="flex flex-col gap-1 text-xs text-fg-2">
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={mpInAvailable}
                    onChange={(e) => setMpInAvailable(e.target.checked)}
                    className="size-3.5 accent-accent"
                  />
                  Contar en disponible líquido
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={mpInNetWorth}
                    onChange={(e) => setMpInNetWorth(e.target.checked)}
                    className="size-3.5 accent-accent"
                  />
                  Contar en patrimonio (una sola vez)
                </label>
              </div>
            ) : null}
          </div>
        </div>
      </form>

      {/* Subida directa de archivos (.csv, .xlsx, .pdf) */}
      <FileUploadImportCard data={data} reload={reload} notify={notify} fail={fail} />

      {/* Reglas propias de categorización */}
      <CategoryRulesCard reload={reload} notify={notify} fail={fail} />

      {/* Importador CSV / texto ICBC */}
      <section className="silo-card rounded-2xl p-5">
        <SectionHead title="Importar movimientos (CSV / Resumen ICBC)" />
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <select value={importFormat} onChange={(e) => setImportFormat(e.target.value as 'csv' | 'icbc-text')} className={inputCls}>
              <option value="csv">CSV genérico / Mercado Pago / banco</option>
              <option value="icbc-text">Texto pegado resumen ICBC</option>
            </select>
            <select value={importAccountId} onChange={(e) => setImportAccountId(e.target.value)} className={inputCls}>
              <option value="">Cuenta (opcional)</option>
              {data.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <select value={importCardId} onChange={(e) => setImportCardId(e.target.value)} className={inputCls}>
              <option value="">Tarjeta (opcional)</option>
              {data.cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <textarea
            rows={5}
            placeholder={
              importFormat === 'csv'
                ? 'fecha,descripcion,monto,moneda\n2026-12-10,Supermercado Coto,-45230.50,ARS'
                : '12/12/2026 COTO SUC 123 01/03 45.230,50\n15/12/2026 NETFLIX USD 12,99'
            }
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            className="w-full rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs text-fg outline-none focus:border-accent"
          />
          <div className="flex flex-wrap gap-2">
            <Button icon={Upload} onClick={runPreview} loading={importing}>
              Vista previa
            </Button>
            {preview && preview.total > 0 ? (
              <Button variant="primary" icon={CheckCircle2} onClick={runCommit} loading={importing}>
                Importar {preview.total - preview.duplicates} nuevo(s)
              </Button>
            ) : null}
          </div>
          {preview ? (
            <div className="rounded-xl border border-line bg-surface-2/40 p-3">
              <div className="mb-2 text-xs text-fg-2">
                Detectados: <strong>{preview.total}</strong> · Ya existentes (omitidos): <strong>{preview.duplicates}</strong>
              </div>
              <div className="max-h-56 space-y-1 overflow-y-auto text-xs">
                {preview.items.map((item) => (
                  <div
                    key={item.source_ref}
                    className={cx(
                      'flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5',
                      item.duplicate ? 'bg-surface-2 text-fg-3 line-through' : 'bg-surface',
                    )}
                  >
                    <span className="truncate">
                      {item.occurred_at} · {item.description}
                    </span>
                    <span className="shrink-0 tabular-nums font-medium">
                      {fmtMoney(item.amount, item.currency)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* Cuentas */}
      <section className="silo-card rounded-2xl p-5">
        <SectionHead title="Cuentas y billeteras" />
        <div className="mb-4 divide-y divide-line">
          {data.accounts.map((a) => (
            <div key={a.id} className="flex items-center justify-between gap-3 py-2">
              <div className="flex items-center gap-2.5">
                <Landmark className="size-4 text-fg-3" aria-hidden />
                <div>
                  <div className="text-sm font-medium">{a.name}</div>
                  <div className="text-xs text-fg-3">
                    {a.institution} · {ACCOUNT_KIND_LABEL[a.kind]} · {a.currency}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold tabular-nums">{fmtMoney(a.balance, a.currency)}</span>
                <button type="button" onClick={() => void deleteAccount(a.id)} className="rounded-lg p-1.5 text-fg-3 hover:bg-danger/10 hover:text-danger">
                  <Trash2 className="size-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
        <form onSubmit={addAccount} className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <input placeholder="Nombre" value={accName} onChange={(e) => setAccName(e.target.value)} className={inputCls} required />
          <input placeholder="Institución" value={accInst} onChange={(e) => setAccInst(e.target.value)} className={inputCls} />
          <select value={accKind} onChange={(e) => setAccKind(e.target.value as FinanzasAccountKind)} className={inputCls}>
            {Object.entries(ACCOUNT_KIND_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <div className="flex gap-1.5">
            <select value={accCur} onChange={(e) => setAccCur(e.target.value)} className={cx(inputCls, 'w-20 px-2')}>
              <option value="ARS">ARS</option>
              <option value="USD">USD</option>
              <option value="USDT">USDT</option>
            </select>
            <input type="number" step="0.01" placeholder="Saldo ini." value={accInit} onChange={(e) => setAccInit(e.target.value)} className={cx(inputCls, 'min-w-0 flex-1')} />
          </div>
          <Button type="submit" variant="primary" icon={Plus}>
            Agregar
          </Button>
        </form>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Recurrentes / Gastos fijos */}
        <section className="silo-card rounded-2xl p-5">
          <SectionHead title="Gastos fijos y suscripciones" />
          <div className="mb-3 space-y-1.5">
            {data.recurring_rules.map((r: FinanzasRecurringRule) => (
              <div key={r.id} className="flex items-center justify-between rounded-xl bg-surface-2/50 px-3 py-2 text-sm">
                <div>
                  <span className="font-medium">{r.name}</span>
                  <span className="ml-2 text-xs text-fg-3">
                    Día {r.day_of_month} · {r.category}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="tabular-nums font-medium">{fmtMoney(r.amount, r.currency)}</span>
                  <button type="button" onClick={() => void deleteRecurring(r.id)} className="text-fg-3 hover:text-danger">
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <form onSubmit={addRecurring} className="grid gap-2 sm:grid-cols-2">
            <input placeholder="Nombre (ej: Spotify)" value={recName} onChange={(e) => setRecName(e.target.value)} className={inputCls} required />
            <select value={recCat} onChange={(e) => setRecCat(e.target.value)} className={inputCls}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input type="number" step="0.01" min="0" placeholder="Monto ARS" value={recAmount} onChange={(e) => setRecAmount(e.target.value)} className={inputCls} required />
            <div className="flex gap-2">
              <input type="number" min="1" max="31" placeholder="Día" value={recDay} onChange={(e) => setRecDay(e.target.value)} className={cx(inputCls, 'w-20')} />
              <Button type="submit" variant="primary" icon={Plus} className="flex-1">
                Agregar
              </Button>
            </div>
          </form>
        </section>

        {/* Presupuestos */}
        <section className="silo-card rounded-2xl p-5">
          <SectionHead title="Presupuestos mensuales" />
          <div className="mb-3 space-y-1.5">
            {data.budgets.map((b) => (
              <div key={b.id} className="flex items-center justify-between rounded-xl bg-surface-2/50 px-3 py-2 text-sm">
                <span className="font-medium">{b.category}</span>
                <div className="flex items-center gap-2">
                  <span className="tabular-nums font-medium">{fmtArs(b.limit_ars)}</span>
                  <button type="button" onClick={() => void deleteBudget(b.id)} className="text-fg-3 hover:text-danger">
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <form onSubmit={saveBudget} className="flex flex-wrap gap-2">
            <select value={budCat} onChange={(e) => setBudCat(e.target.value)} className={cx(inputCls, 'flex-1')}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input type="number" min="0" placeholder="Límite ARS" value={budLimit} onChange={(e) => setBudLimit(e.target.value)} className={cx(inputCls, 'w-32')} required />
            <Button type="submit" variant="primary">
              Guardar
            </Button>
          </form>
        </section>
      </div>
    </div>
  );
}
