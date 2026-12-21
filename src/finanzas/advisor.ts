// Motor de Inteligencia Proactiva local (determinístico, 0 tokens) y constructor de prompts anonimizados para Finanzas.
import { addMonthsToMonth, isUsdCurrency, monthKey, round2, stripInstallmentTag, toArs, toUsd } from './logic.js';
import type {
  FinanzasAssetType,
  FinanzasCategoryRule,
  FinanzasOverview,
  FinanzasTransaction,
} from './types.js';

export type FinanzasInsightSeverity = 'info' | 'warn' | 'opportunity';

export interface FinanzasInsightAlert {
  id: string;
  severity: FinanzasInsightSeverity;
  title: string;
  detail: string;
  metric?: string;
  category?: string;
}

export interface DetectedSubscription {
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
}

export interface SuggestedCategoryRule {
  key: string;
  pattern: string;
  merchant_sample: string;
  category: string;
  occurrences: number;
  total_ars: number;
  current_category: string;
}

export interface TopMerchant {
  name: string;
  category: string;
  ars: number;
  usd: number;
  count: number;
}

export interface ConsolidatedPosition {
  symbol: string;
  name: string;
  asset_type: FinanzasAssetType;
  platforms: string[];
  total_quantity: number;
  ars: number;
  usd: number;
  pct: number;
}

export interface PortfolioTypeSlice {
  asset_type: string;
  label: string;
  ars: number;
  usd: number;
  pct: number;
}

export interface ComprasSummaryForAdvisor {
  monthly_budget_ars?: number | null;
  tickets_count?: number;
  tickets_total_ars?: number;
  list_estimated_ars?: number;
  saving_vs_baseline_ars?: number;
  categories?: Array<{ category: string; count: number }>;
}

export interface FinanzasInsights {
  month: string;
  usd_rate: number;
  savings_rate_pct: number | null;
  alerts: FinanzasInsightAlert[];
  detected_subscriptions: DetectedSubscription[];
  subscriptions_monthly_ars: number;
  subscriptions_monthly_usd: number;
  subscriptions_annual_ars: number;
  subscriptions_annual_usd: number;
  suggested_rules: SuggestedCategoryRule[];
  top_merchants: TopMerchant[];
  consolidated_positions: ConsolidatedPosition[];
  portfolio_by_type: PortfolioTypeSlice[];
}

export interface InstallmentSimulation {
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
}

const ASSET_TYPE_LABELS: Record<string, string> = {
  cedear: 'CEDEARs',
  accion: 'Acciones locales',
  cripto: 'Cripto',
  fci: 'FCI',
  bono: 'Bonos',
  usd: 'USD',
  plazo_fijo: 'Plazo fijo',
  otro: 'Otros',
};

const KNOWN_SUBSCRIPTIONS: Array<{ pattern: string; label: string; category: string; re: RegExp }> = [
  { pattern: 'personal', label: 'Personal', category: 'Servicios', re: /\bpersonal\b/i },
  { pattern: 'tuenti', label: 'Tuenti', category: 'Servicios', re: /\btuenti\b/i },
  { pattern: 'edesur', label: 'Edesur', category: 'Servicios', re: /\bedesur\b/i },
  { pattern: 'edenor', label: 'Edenor', category: 'Servicios', re: /\bedenor\b/i },
  { pattern: 'metrogas', label: 'Metrogas', category: 'Servicios', re: /\bmetrogas\b/i },
  { pattern: 'aysa', label: 'AySA', category: 'Servicios', re: /\baysa\b/i },
  { pattern: 'movistar', label: 'Movistar', category: 'Servicios', re: /\bmovistar\b/i },
  { pattern: 'claro', label: 'Claro', category: 'Servicios', re: /\bclaro\b/i },
  { pattern: 'fibertel', label: 'Fibertel / Flow', category: 'Servicios', re: /\bfibertel\b|\bflow\b/i },
  { pattern: 'telecom', label: 'Telecom', category: 'Servicios', re: /\btelecom\b/i },
  { pattern: 'prime video', label: 'Prime Video', category: 'Suscripciones', re: /\bprime\s*video\b|\bamazon\s*prime\b/i },
  { pattern: 'max', label: 'Max', category: 'Suscripciones', re: /\bhbo\b|\bmax\b/i },
  { pattern: 'paramount', label: 'Paramount+', category: 'Suscripciones', re: /\bparamount\b/i },
  { pattern: 'apple', label: 'Apple / iCloud', category: 'Suscripciones', re: /\bapple\b|\bicloud\b/i },
  { pattern: 'anthropic', label: 'Anthropic / Claude', category: 'Suscripciones', re: /\banthropic\b|\bclaude\b/i },
  { pattern: 'openai', label: 'OpenAI / ChatGPT', category: 'Suscripciones', re: /\bopenai\b|\bchatgpt\b/i },
  { pattern: 'google workspace', label: 'Google Workspace', category: 'Suscripciones', re: /\bgoogle\s*workspace\b|\bgoogle\s*one\b|\bgoogle\s*\*/i },
  { pattern: 'spotify', label: 'Spotify', category: 'Suscripciones', re: /\bspotify\b/i },
  { pattern: 'netflix', label: 'Netflix', category: 'Suscripciones', re: /\bnetflix\b/i },
  { pattern: 'youtube', label: 'YouTube Premium', category: 'Suscripciones', re: /\byoutube\b/i },
  { pattern: 'disney', label: 'Disney+', category: 'Suscripciones', re: /\bdisney\b/i },
  { pattern: 'pedidosya plus', label: 'PedidosYa Plus', category: 'Suscripciones', re: /\bpedidos\s*ya\s*plus\b|\bpeya\s*plus\b/i },
  { pattern: 'seguro', label: 'Seguro', category: 'Servicios', re: /\bseguro\b|\bsura\b|\blacaja\b|\bla caja\b|\ballianz\b|\bzurich\b/i },
  { pattern: 'unicef', label: 'UNICEF', category: 'Otros', re: /\bunicef\b/i },
  { pattern: 'siro', label: 'SIRO', category: 'Servicios', re: /\bsiro\b/i },
];

const RULE_CATEGORY_MAP: Array<{ re: RegExp; category: string }> = [
  { re: /verduler|fruta|verdura|huerta|organico/i, category: 'Verdulería' },
  { re: /cafe|café|starbucks|bar\b|cervec|restaur|pizzer|burger|bistro|parrilla|helader|panader|confiter|havanna|cafe\s*martinez/i, category: 'Restaurantes' },
  { re: /delivery|dlocal|rappi|pedidos\s*ya|peya|glovo/i, category: 'Delivery / Apps' },
  { re: /coto|carrefour|\bdia\b|jumbo|disco|vea\b|supermercado|chango|almacen|kiosco|autoservicio|chino/i, category: 'Supermercado' },
  { re: /farmacia|farmacity|drogueria|laboratorio|clinica|odonto|medico|salud|osde|swiss|galeno/i, category: 'Salud' },
  { re: /uber|cabify|didi|sube|ypf|shell|axion|nafta|peaje|estacionamiento|garage|cochera/i, category: 'Transporte' },
  { re: /edesur|edenor|metrogas|aysa|telecom|personal|movistar|claro|fibertel|expensas|alquiler|siro/i, category: 'Servicios' },
  { re: /netflix|spotify|prime|apple|icloud|google|anthropic|claude|openai|youtube|disney|paramount|\bhbo\b|\bmax\b/i, category: 'Suscripciones' },
  { re: /mercado\s*libre|mercadolibre|fravega|dexter|zara|easy|sodimac|libreria|ferreteria|veterinar|pet\s*shop/i, category: 'Compras' },
  { re: /gimnasio|\bgym\b|megatlon|sportclub|cine|teatro|entradas|club/i, category: 'Ocio' },
];

const P2P_LIKE_RE = /\b(transferencia\s+(enviada|a|de|recibida)|env[ií]o\s+de\s+dinero|cvu|cbu|alias)\b/i;

function fmtArsPlain(n: number): string {
  return `$${Math.round(n).toLocaleString('es-AR')}`;
}

function fmtUsdPlain(n: number): string {
  return `US$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function normalizeMerchantText(raw: string): string {
  return stripInstallmentTag(raw)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b\d{6,}\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function merchantDisplayName(tx: FinanzasTransaction): string {
  const base = (tx.merchant && tx.merchant.trim()) || stripInstallmentTag(tx.description);
  return base.replace(/\s+/g, ' ').trim();
}

function ruleKeyPattern(normalized: string): string {
  const tokens = normalized.split(' ').filter((t) => t.length >= 2 && !/^\d+$/.test(t));
  if (tokens.length === 0) return normalized.slice(0, 40);
  return tokens.slice(0, 2).join(' ').slice(0, 40);
}

/**
 * Redacta emails, DNI/CUIT/CUIL, CBU/CVU, alias bancarios/MP, números de tarjeta, cuentas y nombres de terceros.
 */
export function sanitizeTextForLlm(raw: string): string {
  return raw
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/gi, '[email]')
    .replace(/\b\d{2}-?\d{8}-?\d\b/g, '[id]')
    .replace(/\b(?:dni|cuit|cuil)\s*[:#]?\s*\d{6,11}\b/gi, '[id]')
    .replace(/\b\d{4}[-\s]\d{4}[-\s]\d{4}[-\s]\d{4}\b/g, '[tarjeta]')
    .replace(/\b\d{10,22}\b/g, '[cuenta]')
    .replace(/\balias\s*[:#]?\s*[a-z0-9][a-z0-9._-]{2,40}\b/gi, '[alias]')
    .replace(/\b[a-z0-9]{2,20}\.[a-z0-9]{2,20}\.(?:mp|ual[aá]|nx|bna|icbc|galicia|bbva|brubank|santander|macro|ciudad|nacion|patagonia|provincia|ar|[a-z0-9]{2,20})\b/gi, '[alias]')
    .replace(
      /\b(?:transferencia\s+(?:enviada|recibida)\s+(?:a|de)|env[ií]o\s+(?:de\s+dinero\s+)?(?:a|de)|pago\s+a|titular|destinatario|remitente)\s*[:\-]?\s*[A-Za-zÁÉÍÓÚÑáéíóúñ]+(?:\s+[A-Za-zÁÉÍÓÚÑáéíóúñ]+){0,3}/gi,
      '[tercero]',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function isLikelyP2p(text: string): boolean {
  return P2P_LIKE_RE.test(text);
}

export function buildFinanzasInsights(
  overview: FinanzasOverview,
  allTransactions: FinanzasTransaction[],
  rules: FinanzasCategoryRule[] = [],
  comprasSummary?: ComprasSummaryForAdvisor | null,
): FinanzasInsights {
  const usdRate = overview.settings.usd_rate > 0 ? overview.settings.usd_rate : 1200;
  const month = overview.month;
  const prevMonth = addMonthsToMonth(month, -1);
  const alerts: FinanzasInsightAlert[] = [];

  // ------------------------------------------------------------------ 1. Tasa de ahorro y flujo del mes
  const { income_month_ars, expense_month_ars, net_month_ars, available_ars, installments_next_3m_ars } = overview.kpis;
  const savings_rate_pct = income_month_ars > 0 ? round2((net_month_ars / income_month_ars) * 100) : null;
  const prevHist = overview.history.find((h) => h.month === prevMonth);

  if (income_month_ars > 0 || expense_month_ars > 0) {
    const netUsd = toUsd(net_month_ars, 'ARS', usdRate);
    if (net_month_ars < 0) {
      alerts.push({
        id: 'savings-negative',
        severity: 'warn',
        title: 'Flujo mensual negativo',
        detail: `Este mes gastaste ${fmtArsPlain(Math.abs(net_month_ars))} (${fmtUsdPlain(Math.abs(netUsd))}) más de lo que ingresó${prevHist ? ` vs neto ${fmtArsPlain(prevHist.net_ars)} en ${prevMonth}` : ''}.`,
        metric: `${fmtArsPlain(net_month_ars)} · ${fmtUsdPlain(netUsd)}`,
      });
    } else if (savings_rate_pct !== null && savings_rate_pct >= 25) {
      alerts.push({
        id: 'savings-strong',
        severity: 'opportunity',
        title: `Buena tasa de ahorro (${savings_rate_pct}%)`,
        detail: `Ahorro neto de ${fmtArsPlain(net_month_ars)} (${fmtUsdPlain(netUsd)})${prevHist && prevHist.income_ars > 0 ? ` frente a ${fmtArsPlain(prevHist.net_ars)} el mes pasado` : ''}. Tenés margen para invertir o reforzar liquidez.`,
        metric: `${savings_rate_pct}%`,
      });
    } else if (savings_rate_pct !== null) {
      const deltaTxt = prevHist && (prevHist.income_ars > 0 || prevHist.expense_ars > 0)
        ? ` Mes anterior: ${fmtArsPlain(prevHist.net_ars)} (${fmtUsdPlain(toUsd(prevHist.net_ars, 'ARS', usdRate))}).`
        : '';
      alerts.push({
        id: 'savings-neutral',
        severity: 'info',
        title: `Tasa de ahorro del mes: ${savings_rate_pct}%`,
        detail: `Neto actual ${fmtArsPlain(net_month_ars)} (${fmtUsdPlain(netUsd)}).${deltaTxt}`,
        metric: `${savings_rate_pct}%`,
      });
    }
  }

  // ------------------------------------------------------------------ 2. Consolidación de cartera y concentración
  const bySymbol = new Map<
    string,
    { symbol: string; name: string; asset_type: FinanzasAssetType; platforms: Set<string>; total_quantity: number; ars: number; usd: number }
  >();
  const byType = new Map<string, { ars: number; usd: number }>();

  for (const pos of overview.positions) {
    const sym = pos.symbol.trim().toUpperCase();
    const cur = bySymbol.get(sym) ?? {
      symbol: sym,
      name: pos.name,
      asset_type: pos.asset_type,
      platforms: new Set<string>(),
      total_quantity: 0,
      ars: 0,
      usd: 0,
    };
    cur.platforms.add(pos.platform);
    cur.total_quantity = round2(cur.total_quantity + pos.quantity);
    cur.ars = round2(cur.ars + pos.market_value_ars);
    cur.usd = round2(cur.usd + pos.market_value_usd);
    bySymbol.set(sym, cur);

    const tCur = byType.get(pos.asset_type) ?? { ars: 0, usd: 0 };
    tCur.ars = round2(tCur.ars + pos.market_value_ars);
    tCur.usd = round2(tCur.usd + pos.market_value_usd);
    byType.set(pos.asset_type, tCur);
  }

  const totalPortfolioArs = round2([...bySymbol.values()].reduce((acc, s) => acc + s.ars, 0));

  const consolidated_positions: ConsolidatedPosition[] = [...bySymbol.values()]
    .map((s) => ({
      symbol: s.symbol,
      name: s.name,
      asset_type: s.asset_type,
      platforms: [...s.platforms].sort(),
      total_quantity: s.total_quantity,
      ars: s.ars,
      usd: s.usd,
      pct: totalPortfolioArs > 0 ? round2((s.ars / totalPortfolioArs) * 100) : 0,
    }))
    .sort((a, b) => b.ars - a.ars);

  const portfolio_by_type: PortfolioTypeSlice[] = [...byType.entries()]
    .map(([asset_type, v]) => ({
      asset_type,
      label: ASSET_TYPE_LABELS[asset_type] ?? asset_type,
      ars: v.ars,
      usd: v.usd,
      pct: totalPortfolioArs > 0 ? round2((v.ars / totalPortfolioArs) * 100) : 0,
    }))
    .sort((a, b) => b.ars - a.ars);

  let hasConcentrationAlert = false;
  for (const cp of consolidated_positions) {
    if (cp.pct > 35) {
      hasConcentrationAlert = true;
      const where = cp.platforms.length > 1 ? `consolidado en ${cp.platforms.join(' + ')}` : `en ${cp.platforms[0]}`;
      alerts.push({
        id: `concentration-ticker-${cp.symbol}`,
        severity: 'warn',
        title: `Alta concentración en ${cp.symbol} (${cp.pct}%)`,
        detail: `${cp.symbol} (${where}) representa ${cp.pct}% de la cartera (${fmtUsdPlain(cp.usd)} · ${fmtArsPlain(cp.ars)}), por encima del umbral sugerido de 35%.`,
        metric: `${cp.pct}%`,
      });
    }
  }

  const cryptoSlice = portfolio_by_type.find((t) => t.asset_type === 'cripto');
  if (cryptoSlice && cryptoSlice.pct > 30) {
    hasConcentrationAlert = true;
    alerts.push({
      id: 'concentration-crypto',
      severity: 'warn',
      title: `Exposición elevada en Cripto (${cryptoSlice.pct}%)`,
      detail: `Cripto concentra ${cryptoSlice.pct}% de tus inversiones (${fmtUsdPlain(cryptoSlice.usd)} · ${fmtArsPlain(cryptoSlice.ars)}), superando el 30% de referencia.`,
      metric: `${cryptoSlice.pct}%`,
    });
  }

  if (consolidated_positions.length >= 2 && !hasConcentrationAlert) {
    alerts.push({
      id: 'portfolio-balanced',
      severity: 'opportunity',
      title: 'Cartera sin concentración excesiva',
      detail: `Tenés ${consolidated_positions.length} activos consolidados; el mayor es ${consolidated_positions[0]!.symbol} (${consolidated_positions[0]!.pct}%).`,
      metric: `${consolidated_positions.length} activos`,
    });
  }

  // ------------------------------------------------------------------ 3. Presión de cuotas y liquidez
  if (installments_next_3m_ars > 0) {
    const instUsd = toUsd(installments_next_3m_ars, 'ARS', usdRate);
    if (available_ars <= 0 || installments_next_3m_ars > available_ars) {
      alerts.push({
        id: 'installments-liquidity-warn',
        severity: 'warn',
        title: 'Cuotas futuras superan tu liquidez',
        detail: `Las cuotas proyectadas para los próximos 3 meses suman ${fmtArsPlain(installments_next_3m_ars)} (${fmtUsdPlain(instUsd)}) frente a ${fmtArsPlain(available_ars)} disponibles.`,
        metric: fmtArsPlain(installments_next_3m_ars),
      });
    } else {
      const ratio = round2((installments_next_3m_ars / available_ars) * 100);
      if (ratio >= 60) {
        alerts.push({
          id: 'installments-pressure',
          severity: 'warn',
          title: `Cuotas comprometen ${ratio}% del disponible`,
          detail: `En los próximos 3 meses vencen ${fmtArsPlain(installments_next_3m_ars)} (${fmtUsdPlain(instUsd)}) en cuotas sobre ${fmtArsPlain(available_ars)} líquidos.`,
          metric: `${ratio}%`,
        });
      } else {
        alerts.push({
          id: 'installments-healthy',
          severity: 'info',
          title: `Cuotas futuras cubiertas (${ratio}% del disponible)`,
          detail: `Tenés ${fmtArsPlain(installments_next_3m_ars)} (${fmtUsdPlain(instUsd)}) en cuotas próximos 3 meses con margen de ${fmtArsPlain(available_ars - installments_next_3m_ars)}.`,
          metric: `${ratio}%`,
        });
      }
    }
  }

  // ------------------------------------------------------------------ 4. Variación de categorías vs mes anterior (solo movimientos efectivos hasta fecha de corte)
  const cutoffDate = overview.cutoff_date;
  const expenses = allTransactions.filter(
    (t) => t.kind === 'expense' && t.status !== 'pending' && (!cutoffDate || t.occurred_at <= cutoffDate),
  );
  const curCat = new Map<string, number>();
  const prevCat = new Map<string, number>();
  for (const tx of expenses) {
    const mk = monthKey(tx.occurred_at);
    const cat = tx.category || 'Otros';
    const ars = toArs(tx.amount, tx.currency, usdRate);
    if (mk === month) curCat.set(cat, round2((curCat.get(cat) ?? 0) + ars));
    if (mk === prevMonth) prevCat.set(cat, round2((prevCat.get(cat) ?? 0) + ars));
  }
  for (const [cat, curVal] of curCat.entries()) {
    const prevVal = prevCat.get(cat) ?? 0;
    if (prevVal <= 0) continue;
    const diff = round2(curVal - prevVal);
    const pct = round2((diff / prevVal) * 100);
    if (pct > 25 && diff > 20_000) {
      alerts.push({
        id: `category-spike-${cat.toLowerCase().replace(/\s+/g, '-')}`,
        severity: 'warn',
        title: `Suba fuerte en ${cat} (+${pct}%)`,
        detail: `Pasaste de ${fmtArsPlain(prevVal)} en ${prevMonth} a ${fmtArsPlain(curVal)} en ${month} (+${fmtArsPlain(diff)} / +${fmtUsdPlain(toUsd(diff, 'ARS', usdRate))}).`,
        metric: `+${pct}%`,
        category: cat,
      });
    }
  }

  // Opcional: alerta rápida si Compras tiene ticket/lista superando presupuesto
  if (comprasSummary?.monthly_budget_ars && comprasSummary.list_estimated_ars && comprasSummary.list_estimated_ars > comprasSummary.monthly_budget_ars) {
    alerts.push({
      id: 'compras-over-budget',
      severity: 'info',
      title: 'Lista de Compras por encima del presupuesto',
      detail: `La lista estimada suma ${fmtArsPlain(comprasSummary.list_estimated_ars)} contra ${fmtArsPlain(comprasSummary.monthly_budget_ars)} definidos en Compras.`,
      metric: fmtArsPlain(comprasSummary.list_estimated_ars),
    });
  }

  // ------------------------------------------------------------------ 5. Detección automática de suscripciones y fijos
  const recurringNamesNorm = overview.recurring_rules.map((r) => normalizeMerchantText(r.name));
  const subGroups = new Map<
    string,
    {
      name: string;
      pattern: string;
      category: string;
      known: boolean;
      txs: FinanzasTransaction[];
      months: Set<string>;
    }
  >();

  for (const tx of expenses) {
    if (tx.installment_total !== null && tx.installment_total > 1) continue;
    const display = merchantDisplayName(tx);
    const norm = normalizeMerchantText(display);
    const rawCombo = `${display} ${tx.description}`;
    if (!norm || isLikelyP2p(rawCombo)) continue;

    const known = KNOWN_SUBSCRIPTIONS.find((k) => k.re.test(rawCombo));
    const key = known ? `known:${known.pattern}` : `auto:${ruleKeyPattern(norm)}`;
    if (!key || key === 'auto:') continue;

    const group = subGroups.get(key) ?? {
      name: known ? known.label : display.slice(0, 60),
      pattern: known ? known.pattern : ruleKeyPattern(norm),
      category: known ? known.category : tx.category || 'Suscripciones',
      known: Boolean(known),
      txs: [],
      months: new Set<string>(),
    };
    group.txs.push(tx);
    group.months.add(monthKey(tx.occurred_at));
    subGroups.set(key, group);
  }

  const detected_subscriptions: DetectedSubscription[] = [];
  for (const [key, g] of subGroups.entries()) {
    const months_seen = g.months.size;
    const amountsArs = g.txs.map((t) => toArs(t.amount, t.currency, usdRate)).filter((a) => a > 0);
    if (amountsArs.length === 0) continue;
    const minA = Math.min(...amountsArs);
    const maxA = Math.max(...amountsArs);
    const avgArs = round2(amountsArs.reduce((acc, a) => acc + a, 0) / amountsArs.length);
    const similarAmount = maxA <= minA * 1.35 || maxA - minA <= Math.max(3000, avgArs * 0.25);

    if (!g.known && !(months_seen >= 2 && similarAmount)) continue;

    const sorted = [...g.txs].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
    const latest = sorted[0]!;
    const last_seen = latest.occurred_at;
    const monthly_ars = toArs(latest.amount, latest.currency, usdRate);
    const monthly_usd = toUsd(latest.amount, latest.currency, usdRate);
    const normLabel = normalizeMerchantText(g.name);
    const normPat = normalizeMerchantText(g.pattern);
    const already_recurring = recurringNamesNorm.some(
      (rn) => rn && (rn.includes(normPat) || normLabel.includes(rn) || rn.includes(normLabel)),
    );

    detected_subscriptions.push({
      key,
      name: g.name,
      pattern: g.pattern,
      category: g.category,
      monthly_ars,
      monthly_usd,
      annual_ars: round2(monthly_ars * 12),
      annual_usd: round2(monthly_usd * 12),
      months_seen,
      last_seen,
      currency: latest.currency.toUpperCase(),
      avg_amount: round2(latest.amount),
      already_recurring,
    });
  }
  detected_subscriptions.sort((a, b) => b.monthly_ars - a.monthly_ars);

  const subscriptions_monthly_ars = round2(detected_subscriptions.reduce((acc, s) => acc + s.monthly_ars, 0));
  const subscriptions_monthly_usd = round2(detected_subscriptions.reduce((acc, s) => acc + s.monthly_usd, 0));
  const subscriptions_annual_ars = round2(subscriptions_monthly_ars * 12);
  const subscriptions_annual_usd = round2(subscriptions_monthly_usd * 12);

  // ------------------------------------------------------------------ 6. Reglas sugeridas
  const activeRulePatterns = rules.filter((r) => r.active).map((r) => r.pattern.trim().toLowerCase());
  const ruleGroups = new Map<
    string,
    { merchant_sample: string; category: string; current_category: string; occurrences: number; total_ars: number }
  >();

  for (const tx of expenses) {
    const cat = (tx.category || 'Otros').trim();
    if (cat !== 'Otros' && cat !== 'Transferencias') continue;
    const display = merchantDisplayName(tx);
    const rawCombo = `${display} ${tx.description}`;
    if (!display || isLikelyP2p(rawCombo)) continue;
    const norm = normalizeMerchantText(display);
    const pattern = ruleKeyPattern(norm);
    if (pattern.length < 3) continue;
    if (activeRulePatterns.some((rp) => rp && (norm.includes(rp) || rp.includes(pattern)))) continue;

    const mapped = RULE_CATEGORY_MAP.find((m) => m.re.test(rawCombo));
    const recommendedCat = mapped?.category ?? 'Compras';
    const cur = ruleGroups.get(pattern) ?? {
      merchant_sample: display.slice(0, 60),
      category: recommendedCat,
      current_category: cat,
      occurrences: 0,
      total_ars: 0,
    };
    cur.occurrences += 1;
    cur.total_ars = round2(cur.total_ars + toArs(tx.amount, tx.currency, usdRate));
    if (mapped) cur.category = mapped.category;
    ruleGroups.set(pattern, cur);
  }

  const suggested_rules: SuggestedCategoryRule[] = [...ruleGroups.entries()]
    .filter(([, g]) => g.occurrences >= 2)
    .map(([pattern, g]) => ({
      key: `rule:${pattern}`,
      pattern,
      merchant_sample: g.merchant_sample,
      category: g.category,
      occurrences: g.occurrences,
      total_ars: g.total_ars,
      current_category: g.current_category,
    }))
    .sort((a, b) => b.occurrences - a.occurrences || b.total_ars - a.total_ars)
    .slice(0, 8);

  // ------------------------------------------------------------------ 7. Top 6 comercios del mes
  const merchantMap = new Map<string, TopMerchant>();
  for (const tx of expenses) {
    if (monthKey(tx.occurred_at) !== month) continue;
    const display = merchantDisplayName(tx);
    if (!display || isLikelyP2p(display) || isLikelyP2p(tx.description)) continue;
    const key = normalizeMerchantText(display) || display.toLowerCase();
    const cur = merchantMap.get(key) ?? {
      name: sanitizeTextForLlm(display).slice(0, 50),
      category: tx.category || 'Otros',
      ars: 0,
      usd: 0,
      count: 0,
    };
    cur.ars = round2(cur.ars + toArs(tx.amount, tx.currency, usdRate));
    cur.usd = round2(cur.usd + toUsd(tx.amount, tx.currency, usdRate));
    cur.count += 1;
    merchantMap.set(key, cur);
  }
  const top_merchants = [...merchantMap.values()]
    .sort((a, b) => b.ars - a.ars)
    .slice(0, 6);

  return {
    month,
    usd_rate: usdRate,
    savings_rate_pct,
    alerts,
    detected_subscriptions,
    subscriptions_monthly_ars,
    subscriptions_monthly_usd,
    subscriptions_annual_ars,
    subscriptions_annual_usd,
    suggested_rules,
    top_merchants,
    consolidated_positions,
    portfolio_by_type,
  };
}

/**
 * Simulador determinístico de compras en cuotas basado en flujo mensual proyectado.
 * Evalúa saldo disponible inicial + ingresos proyectados - compromisos (fijos + cuotas existentes + base de gastos) - cuota nueva.
 * Nunca marca "viable" si algún mes proyectado queda con flujo neto negativo o saldo acumulado negativo.
 */
export function simulateInstallmentPurchase(
  overview: FinanzasOverview,
  amountArs: number,
  installments: number,
): InstallmentSimulation {
  const safeAmount = Number.isFinite(amountArs) && amountArs > 0 ? round2(amountArs) : 0;
  const safeInst = Math.min(60, Math.max(1, Math.round(installments)));
  const usdRate = overview.settings.usd_rate > 0 ? overview.settings.usd_rate : 1200;
  const monthly_ars = safeInst > 0 ? round2(safeAmount / safeInst) : safeAmount;
  const monthly_usd = toUsd(monthly_ars, 'ARS', usdRate);
  const amount_usd = toUsd(safeAmount, 'ARS', usdRate);
  const available_ars = round2(overview.kpis.available_ars);

  const activeMonths = overview.history.filter((h) => h.income_ars > 0 || h.expense_ars > 0);
  const historyAvgIncome =
    activeMonths.length > 0
      ? round2(activeMonths.reduce((acc, h) => acc + h.income_ars, 0) / activeMonths.length)
      : overview.kpis.income_month_ars;
  const recurringIncomeArs = round2(
    overview.recurring_rules
      .filter((r) => r.active && r.kind === 'income')
      .reduce((acc, r) => acc + toArs(r.amount, r.currency, usdRate), 0),
  );
  const avg_income_ars =
    historyAvgIncome > 0
      ? historyAvgIncome
      : recurringIncomeArs > 0
        ? recurringIncomeArs
        : round2(overview.settings.monthly_income_goal || 0);

  const avg_expense_ars =
    activeMonths.length > 0
      ? round2(activeMonths.reduce((acc, h) => acc + h.expense_ars, 0) / activeMonths.length)
      : overview.kpis.expense_month_ars;

  const avg_net_ars =
    activeMonths.length > 0
      ? round2(activeMonths.reduce((acc, h) => acc + h.net_ars, 0) / activeMonths.length)
      : round2(avg_income_ars - avg_expense_ars);

  const recurringExpenseArs = round2(
    overview.recurring_rules
      .filter((r) => r.active && r.kind === 'expense')
      .reduce((acc, r) => acc + toArs(r.amount, r.currency, usdRate), 0),
  );

  // Evitar doble conteo de cuotas del mes actual dentro del promedio de gastos base
  const currentMonthInstallmentsArs = round2(
    overview.recent_transactions
      .filter(
        (t) =>
          monthKey(t.occurred_at) === overview.month &&
          t.kind === 'expense' &&
          t.status !== 'pending' &&
          t.installment_total !== null &&
          t.installment_total > 1,
      )
      .reduce((acc, t) => acc + toArs(t.amount, t.currency, usdRate), 0),
  );
  const baseNonInstallmentExpenseArs = round2(
    Math.max(recurringExpenseArs, Math.max(0, round2(avg_expense_ars - currentMonthInstallmentsArs))),
  );

  const existingByMonth = new Map(overview.installment_projection.map((p) => [p.month, p.total_ars]));
  const horizon = Math.min(Math.max(safeInst, 3), 12);
  const projection: InstallmentSimulation['projection'] = [];
  let runningCash = available_ars;

  for (let i = 1; i <= horizon; i++) {
    const m = addMonthsToMonth(overview.month, i);
    const existing_ars = existingByMonth.get(m) ?? 0;
    const committed_ars = round2(baseNonInstallmentExpenseArs + existing_ars);
    const added_ars = i <= safeInst ? monthly_ars : 0;
    const total_ars = round2(existing_ars + added_ars);
    const projected_income_ars = avg_income_ars;
    const projected_net_ars = round2(projected_income_ars - committed_ars - added_ars);
    runningCash = round2(runningCash + projected_net_ars);
    projection.push({
      month: m,
      existing_ars,
      committed_ars,
      added_ars,
      total_ars,
      total_usd: toUsd(total_ars, 'ARS', usdRate),
      projected_income_ars,
      projected_net_ars,
      projected_ending_cash_ars: runningCash,
    });
  }

  const peak_monthly_installments_ars = round2(Math.max(0, ...projection.map((p) => p.total_ars)));
  const min_projected_net_ars = projection.length > 0 ? round2(Math.min(...projection.map((p) => p.projected_net_ars))) : 0;
  const min_projected_cash_ars = projection.length > 0 ? round2(Math.min(...projection.map((p) => p.projected_ending_cash_ars))) : available_ars;
  const income_impact_pct = avg_income_ars > 0 ? round2((monthly_ars / avg_income_ars) * 100) : null;
  const savings_impact_pct = avg_net_ars > 0 ? round2((monthly_ars / avg_net_ars) * 100) : null;

  let verdict: 'viable' | 'ajustado' | 'riesgoso';
  let explanation: string;

  if (
    min_projected_cash_ars < 0 ||
    (min_projected_net_ars < 0 && available_ars <= 0) ||
    (avg_income_ars === 0 && available_ars < safeAmount) ||
    (avg_income_ars > 0 && avg_net_ars <= 0 && min_projected_net_ars < 0) ||
    (income_impact_pct !== null && income_impact_pct > 25) ||
    (savings_impact_pct !== null && savings_impact_pct > 70)
  ) {
    verdict = 'riesgoso';
    const deficitPart =
      min_projected_cash_ars < 0
        ? ` Tu flujo proyectado cae en rojo hasta ${fmtArsPlain(min_projected_cash_ars)} (${fmtUsdPlain(toUsd(min_projected_cash_ars, 'ARS', usdRate))}).`
        : min_projected_net_ars < 0
          ? ` El flujo mensual proyectado queda negativo en ${fmtArsPlain(min_projected_net_ars)}/mes.`
          : '';
    explanation = `No es viable con tu flujo proyectado: la cuota de ${fmtArsPlain(monthly_ars)}/mes (${fmtUsdPlain(monthly_usd)}) sobrepasa tu margen disponible.${deficitPart} Conviene esperar, reducir compromisos o achicar el monto.`;
  } else if (
    min_projected_net_ars <= 0 ||
    (income_impact_pct !== null && income_impact_pct > 10) ||
    (savings_impact_pct !== null && savings_impact_pct > 35) ||
    avg_income_ars === 0 ||
    (avg_income_ars > 0 && min_projected_net_ars < avg_income_ars * 0.05)
  ) {
    verdict = 'ajustado';
    explanation = `Es pagable pero ajustado: ${fmtArsPlain(monthly_ars)}/mes (${fmtUsdPlain(monthly_usd)})${income_impact_pct !== null ? ` equivale al ${income_impact_pct}% de tus ingresos proyectados` : ''}, dejando un flujo mensual mínimo de ${fmtArsPlain(min_projected_net_ars)} y caja mínima de ${fmtArsPlain(min_projected_cash_ars)}.`;
  } else {
    verdict = 'viable';
    explanation = `Compra holgada según tu flujo proyectado: ${fmtArsPlain(monthly_ars)}/mes (${fmtUsdPlain(monthly_usd)}) representa ${income_impact_pct ?? 0}% de tus ingresos, mantiene flujo positivo (mínimo ${fmtArsPlain(min_projected_net_ars)}/mes) y caja mínima de ${fmtArsPlain(min_projected_cash_ars)}.`;
  }

  return {
    amount_ars: safeAmount,
    amount_usd,
    installments: safeInst,
    monthly_ars,
    monthly_usd,
    available_ars,
    avg_income_ars,
    avg_net_ars,
    income_impact_pct,
    savings_impact_pct,
    peak_monthly_installments_ars,
    min_projected_net_ars,
    min_projected_cash_ars,
    projection,
    verdict,
    explanation,
  };
}

/**
 * Construye un prompt estructurado y estrictamente anonimizado para el LLM externo.
 * Minimiza campos libres: NO incluye DNI, CBU/CVU, emails, números de cuenta, last4,
 * alias, nombres de personas ni textos libres de comercios/descripciones.
 * Siempre adjunta fechas explícitas de corte y consulta.
 */
export function buildAnonymizedFinancePrompt(
  question: string,
  overview: FinanzasOverview,
  insights: FinanzasInsights,
  comprasSummary?: ComprasSummaryForAdvisor | null,
  asOfDate?: string,
): { system: string; user: string } {
  const usdRate = overview.settings.usd_rate > 0 ? overview.settings.usd_rate : 1200;
  const queryDate = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : overview.cutoff_date;
  const positionDates = overview.positions
    .map((p) => (p.updated_at ? p.updated_at.slice(0, 10) : ''))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const latestPositionDate = positionDates.length > 0 ? positionDates[positionDates.length - 1]! : null;

  const ctx = {
    fecha_consulta: queryDate,
    fecha_corte: overview.cutoff_date,
    mes: overview.month,
    tipo_cambio_usd: usdRate,
    kpis: {
      disponible_ars: overview.kpis.available_ars,
      disponible_usd: overview.kpis.available_usd,
      reserva_mp_ars: overview.kpis.mp_reserve_ars,
      ingresos_mes_ars: overview.kpis.income_month_ars,
      ingresos_mes_usd: toUsd(overview.kpis.income_month_ars, 'ARS', usdRate),
      gastos_mes_ars: overview.kpis.expense_month_ars,
      gastos_mes_usd: toUsd(overview.kpis.expense_month_ars, 'ARS', usdRate),
      gasto_tarjeta_mes_ars: overview.kpis.card_spend_month_ars,
      ahorro_neto_mes_ars: overview.kpis.net_month_ars,
      ahorro_neto_mes_usd: toUsd(overview.kpis.net_month_ars, 'ARS', usdRate),
      tasa_ahorro_pct: insights.savings_rate_pct,
      inversiones_ars: overview.kpis.investments_total_ars,
      inversiones_usd: overview.kpis.investments_total_usd,
      patrimonio_bruto_ars: overview.kpis.gross_worth_ars,
      patrimonio_bruto_usd: overview.kpis.gross_worth_usd,
      deuda_total_ars: overview.kpis.debt_total_ars,
      deuda_total_usd: overview.kpis.debt_total_usd,
      patrimonio_neto_ars: overview.kpis.net_worth_ars,
      patrimonio_neto_usd: overview.kpis.net_worth_usd,
      cuotas_proximos_3m_ars: overview.kpis.installments_next_3m_ars,
      cuotas_proximos_3m_usd: toUsd(overview.kpis.installments_next_3m_ars, 'ARS', usdRate),
    },
    deuda_detalle: overview.debt_breakdown,
    pendientes: {
      total_cantidad: overview.pending_summary.count,
      mes_cantidad: overview.pending_summary.month_count,
      mes_gastos_ars: overview.pending_summary.month_expense_ars,
      mes_ingresos_ars: overview.pending_summary.month_income_ars,
      futuro_cantidad: overview.pending_summary.future_count,
      futuro_gastos_ars: overview.pending_summary.future_expense_ars,
    },
    ajustes_personales: {
      alquiler_confirmado_mes_ars: overview.personal_summary.rent_confirmed_month_ars,
      alquiler_confirmado_cantidad: overview.personal_summary.rent_confirmed_count,
      objetivo_ahorro_min_ars: overview.personal_summary.savings_target.min_ars,
      objetivo_ahorro_max_ars: overview.personal_summary.savings_target.max_ars,
      objetivo_ahorro_estado: overview.personal_summary.savings_target.status,
      reparto_socios: {
        activo: overview.personal_summary.partner_split.enabled,
        porcentaje_descuento: overview.personal_summary.partner_split.fee_pct,
        porcentaje_propio: overview.personal_summary.partner_split.share_pct,
        recibido_bruto_ars: overview.personal_summary.partner_split.gross_received_ars,
        parte_propia_ars: overview.personal_summary.partner_split.user_share_ars,
      },
    },
    categorias_mes: overview.categories.slice(0, 15).map((c) => ({
      categoria: c.category,
      gasto_ars: c.spent_ars,
      gasto_usd: toUsd(c.spent_ars, 'ARS', usdRate),
      presupuesto_ars: c.budget_ars,
      uso_pct: c.pct,
    })),
    evolucion_6m: overview.history.map((h) => ({
      mes: h.month,
      ingresos_ars: h.income_ars,
      gastos_ars: h.expense_ars,
      tarjeta_ars: h.card_spend_ars,
      neto_ars: h.net_ars,
    })),
    cuotas_proyectadas: overview.installment_projection.slice(0, 3).map((p) => ({
      mes: p.month,
      total_ars: p.total_ars,
      total_usd: p.total_usd,
      cantidad: p.count,
    })),
    suscripciones_detectadas: {
      total_mensual_ars: insights.subscriptions_monthly_ars,
      total_mensual_usd: insights.subscriptions_monthly_usd,
      total_anual_ars: insights.subscriptions_annual_ars,
      total_anual_usd: insights.subscriptions_annual_usd,
      items: insights.detected_subscriptions.slice(0, 15).map((s) => ({
        categoria: s.category,
        mensual_ars: s.monthly_ars,
        mensual_usd: s.monthly_usd,
        anual_ars: s.annual_ars,
        anual_usd: s.annual_usd,
        meses_vistos: s.months_seen,
        ultimo_cargo: s.last_seen,
      })),
    },
    cartera_consolidada: {
      actualizada_hasta: latestPositionDate,
      por_ticker: insights.consolidated_positions.slice(0, 20).map((p) => ({
        ticker: p.symbol,
        tipo: p.asset_type,
        plataformas: p.platforms,
        ars: p.ars,
        usd: p.usd,
        pct: p.pct,
      })),
      por_tipo: insights.portfolio_by_type,
    },
    alertas_codigos: insights.alerts.map((a) => ({
      codigo: a.id,
      severidad: a.severity,
      categoria: a.category ?? null,
      metrica: a.metric ?? null,
    })),
    ...(comprasSummary ? { compras: comprasSummary } : {}),
  };

  const system = [
    'Sos un asesor financiero personal claro, directo y práctico que responde en español rioplatense (vos, tenés, podés).',
    'Usá únicamente el resumen financiero estructurado y anonimizado que recibís, respetando la fecha de corte y el mes indicado.',
    'Reglas de respuesta:',
    '- Citá siempre las cifras clave en ARS y USD (usando el tipo de cambio indicado) y aclarando a qué fecha/mes corresponden.',
    '- Diferenciá patrimonio bruto, deuda total y patrimonio neto cuando hables de patrimonio.',
    '- Sé concreto, accionable y directo: evitá rodeos, intros largas o chamuyo genérico.',
    '- Usá viñetas cortas o una tabla compacta cuando compare categorías, suscripciones o activos.',
    '- Si falta un dato para responder con precisión, decilo de frente en una línea.',
  ].join('\n');

  const user = [
    `Pregunta (${queryDate}): ${sanitizeTextForLlm(question)}`,
    '',
    'Resumen financiero anonimizado (JSON):',
    JSON.stringify(ctx),
  ].join('\n');

  return { system, user };
}

/**
 * Fallback local cuando no hay LLM configurado.
 */
export function buildLocalFallbackAnswer(
  overview: FinanzasOverview,
  insights: FinanzasInsights,
): string {
  const usdRate = overview.settings.usd_rate > 0 ? overview.settings.usd_rate : 1200;
  const lines: string[] = [
    `**Resumen rápido de ${overview.month}** (modo local sin LLM externo, TC $${usdRate}):`,
    `- **Ingresos:** ${fmtArsPlain(overview.kpis.income_month_ars)} (${fmtUsdPlain(toUsd(overview.kpis.income_month_ars, 'ARS', usdRate))})`,
    `- **Gastos:** ${fmtArsPlain(overview.kpis.expense_month_ars)} (${fmtUsdPlain(toUsd(overview.kpis.expense_month_ars, 'ARS', usdRate))})`,
    `- **Ahorro neto:** ${fmtArsPlain(overview.kpis.net_month_ars)} (${fmtUsdPlain(toUsd(overview.kpis.net_month_ars, 'ARS', usdRate))})${insights.savings_rate_pct !== null ? ` · ${insights.savings_rate_pct}%` : ''}`,
    `- **Suscripciones detectadas:** ${fmtArsPlain(insights.subscriptions_monthly_ars)}/mes (${fmtUsdPlain(insights.subscriptions_monthly_usd)}) · ${fmtArsPlain(insights.subscriptions_annual_ars)}/año (${fmtUsdPlain(insights.subscriptions_annual_usd)})`,
    `- **Cartera:** ${fmtUsdPlain(overview.kpis.investments_total_usd)} (${fmtArsPlain(overview.kpis.investments_total_ars)})`,
  ];
  if (insights.alerts.length > 0) {
    lines.push('', '**Alertas clave:**');
    for (const a of insights.alerts.slice(0, 4)) {
      lines.push(`- **${a.title}:** ${a.detail}`);
    }
  }
  return lines.join('\n');
}
