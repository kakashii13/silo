// Actualización de cotizaciones de mercado (Dólar MEP/CCL, Binance cripto, Yahoo Finance .BA).
// Lista blanca estricta de hosts HTTPS (sin SSRF), timeout de 6s y fetcher inyectable para tests sin red.
import { isUsdCurrency, round2 } from './logic.js';
import type { FinanzasPosition } from './types.js';

const ALLOWED_HTTPS_HOSTS = new Set(['dolarapi.com', 'api.binance.com', 'query1.finance.yahoo.com']);
const REQUEST_TIMEOUT_MS = 6_000;
const STABLECOINS = new Set(['USDT', 'USDC', 'DAI', 'BUSD', 'FDUSD', 'TUSD']);
const SAFE_SYMBOL_RE = /^[A-Z0-9]{1,15}(?:[.-][A-Z0-9]{1,6})?$/;

export interface MarketUpdatedPosition {
  id: number;
  symbol: string;
  platform: string;
  old_price: number;
  new_price: number;
  currency: string;
  source: 'binance' | 'yahoo';
}

export interface MarketRefreshResult {
  usd_rate: number | null;
  ccl_rate: number | null;
  updated: number;
  skipped: number;
  errors: Array<{ target: string; error: string }>;
  positions: MarketUpdatedPosition[];
}

function assertAllowedHttpsUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' || !ALLOWED_HTTPS_HOSTS.has(url.hostname)) {
    throw new Error(`Host no permitido: ${url.origin}`);
  }
  return url;
}

async function safeFetchJson(
  rawUrl: string,
  fetcher: typeof fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<unknown> {
  const url = assertAllowedHttpsUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Silo-Finanzas/1.0',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function extractDollarRate(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const rec = payload as { compra?: unknown; venta?: unknown };
  const compra = Number(rec.compra);
  const venta = Number(rec.venta);
  if (Number.isFinite(compra) && compra > 0 && Number.isFinite(venta) && venta > 0) {
    return round2((compra + venta) / 2);
  }
  if (Number.isFinite(venta) && venta > 0) {
    return round2(venta);
  }
  return null;
}

function extractBinancePrice(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const price = Number((payload as { price?: unknown }).price);
  return Number.isFinite(price) && price > 0 ? price : null;
}

function extractYahooPrice(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const chart = (payload as { chart?: { result?: Array<{ meta?: { regularMarketPrice?: unknown } }> } }).chart;
  const raw = chart?.result?.[0]?.meta?.regularMarketPrice;
  const price = Number(raw);
  return Number.isFinite(price) && price > 0 ? price : null;
}

function roundPrice(n: number): number {
  if (n >= 1) return Math.round(n * 10_000) / 10_000;
  return Math.round(n * 100_000_000) / 100_000_000;
}

export async function refreshMarketQuotes(
  positions: FinanzasPosition[],
  options: { fetcher?: typeof fetch; timeoutMs?: number } = {},
): Promise<MarketRefreshResult> {
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const errors: Array<{ target: string; error: string }> = [];
  const updatedPositions: MarketUpdatedPosition[] = [];
  let skipped = 0;

  let usd_rate: number | null = null;
  let ccl_rate: number | null = null;

  // 1. Dólar MEP y CCL desde dolarapi.com
  const [mepRes, cclRes] = await Promise.allSettled([
    safeFetchJson('https://dolarapi.com/v1/dolares/bolsa', fetcher, timeoutMs),
    safeFetchJson('https://dolarapi.com/v1/dolares/contadoconliqui', fetcher, timeoutMs),
  ]);

  if (mepRes.status === 'fulfilled') {
    usd_rate = extractDollarRate(mepRes.value);
    if (usd_rate === null) errors.push({ target: 'MEP', error: 'Respuesta sin cotización válida' });
  } else {
    errors.push({ target: 'MEP', error: mepRes.reason instanceof Error ? mepRes.reason.message : 'Error consultando MEP' });
  }

  if (cclRes.status === 'fulfilled') {
    ccl_rate = extractDollarRate(cclRes.value);
    if (ccl_rate === null) errors.push({ target: 'CCL', error: 'Respuesta sin cotización válida' });
  } else {
    errors.push({ target: 'CCL', error: cclRes.reason instanceof Error ? cclRes.reason.message : 'Error consultando CCL' });
  }

  // 2. Cripto (Binance) y Acciones/CEDEARs (Yahoo Finance .BA) con caché por símbolo
  const binanceCache = new Map<string, number | null>();
  const yahooCache = new Map<string, number | null>();

  for (const pos of positions) {
    const symbol = pos.symbol.trim().toUpperCase();
    if (!SAFE_SYMBOL_RE.test(symbol)) {
      skipped++;
      continue;
    }

    const isCrypto = pos.asset_type === 'cripto' || pos.platform === 'Binance';
    const isEquity = pos.asset_type === 'cedear' || pos.asset_type === 'accion';

    if (isCrypto) {
      if (STABLECOINS.has(symbol)) {
        skipped++;
        continue;
      }
      let priceUsd: number | null = null;
      if (binanceCache.has(symbol)) {
        priceUsd = binanceCache.get(symbol) ?? null;
      } else {
        try {
          const url = `https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(`${symbol}USDT`)}`;
          const data = await safeFetchJson(url, fetcher, timeoutMs);
          priceUsd = extractBinancePrice(data);
          binanceCache.set(symbol, priceUsd);
          if (priceUsd === null) {
            errors.push({ target: `${pos.platform}:${symbol}`, error: 'Sin precio válido en Binance' });
          }
        } catch (err) {
          binanceCache.set(symbol, null);
          errors.push({
            target: `${pos.platform}:${symbol}`,
            error: err instanceof Error ? err.message : 'Error consultando Binance',
          });
        }
      }

      if (priceUsd === null || priceUsd <= 0) {
        skipped++;
        continue;
      }

      let finalPrice = priceUsd;
      if (!isUsdCurrency(pos.currency)) {
        if (!usd_rate || usd_rate <= 0) {
          errors.push({ target: `${pos.platform}:${symbol}`, error: 'Sin tipo de cambio MEP para convertir a ARS' });
          skipped++;
          continue;
        }
        finalPrice = round2(priceUsd * usd_rate);
      } else {
        finalPrice = roundPrice(priceUsd);
      }

      if (!Number.isFinite(finalPrice) || finalPrice <= 0) {
        skipped++;
        continue;
      }

      updatedPositions.push({
        id: pos.id,
        symbol,
        platform: pos.platform,
        old_price: pos.current_price,
        new_price: finalPrice,
        currency: pos.currency,
        source: 'binance',
      });
      continue;
    }

    if (isEquity) {
      const yahooSym = symbol.endsWith('.BA') ? symbol : `${symbol}.BA`;
      let priceArs: number | null = null;
      if (yahooCache.has(yahooSym)) {
        priceArs = yahooCache.get(yahooSym) ?? null;
      } else {
        try {
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1d&range=1d`;
          const data = await safeFetchJson(url, fetcher, timeoutMs);
          priceArs = extractYahooPrice(data);
          yahooCache.set(yahooSym, priceArs);
          if (priceArs === null) {
            errors.push({ target: `${pos.platform}:${symbol}`, error: 'Sin precio válido en Yahoo Finance' });
          }
        } catch (err) {
          yahooCache.set(yahooSym, null);
          errors.push({
            target: `${pos.platform}:${symbol}`,
            error: err instanceof Error ? err.message : 'Error consultando Yahoo Finance',
          });
        }
      }

      if (priceArs === null || priceArs <= 0) {
        skipped++;
        continue;
      }

      let finalPrice = priceArs;
      if (isUsdCurrency(pos.currency)) {
        const fx = pos.asset_type === 'cedear' ? ccl_rate : usd_rate;
        if (!fx || fx <= 0) {
          errors.push({
            target: `${pos.platform}:${symbol}`,
            error: `Sin tipo de cambio ${pos.asset_type === 'cedear' ? 'CCL' : 'MEP'} para convertir a USD`,
          });
          skipped++;
          continue;
        }
        finalPrice = roundPrice(priceArs / fx);
      } else {
        finalPrice = roundPrice(priceArs);
      }

      if (!Number.isFinite(finalPrice) || finalPrice <= 0) {
        skipped++;
        continue;
      }

      updatedPositions.push({
        id: pos.id,
        symbol,
        platform: pos.platform,
        old_price: pos.current_price,
        new_price: finalPrice,
        currency: pos.currency,
        source: 'yahoo',
      });
      continue;
    }

    // Otros activos (FCI, plazo fijo, bonos sin ticker .BA, etc.): se omiten sin error.
    skipped++;
  }

  return {
    usd_rate,
    ccl_rate,
    updated: updatedPositions.length,
    skipped,
    errors,
    positions: updatedPositions,
  };
}
