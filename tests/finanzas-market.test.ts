import { describe, expect, it } from 'vitest';
import { refreshMarketQuotes } from '../src/finanzas/market.js';
import type { FinanzasPosition } from '../src/finanzas/types.js';

function makePos(overrides: Partial<FinanzasPosition> & Pick<FinanzasPosition, 'id' | 'symbol' | 'platform' | 'asset_type' | 'currency'>): FinanzasPosition {
  return {
    name: overrides.symbol,
    quantity: 1,
    avg_cost: 100,
    current_price: 100,
    updated_at: '2026-12-01T00:00:00Z',
    notes: null,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('finanzas market refresh', () => {
  it('updates MEP, CCL, Binance crypto, and Yahoo .BA ARS/USD positions with fault tolerance', async () => {
    const positions: FinanzasPosition[] = [
      makePos({ id: 1, platform: 'Binance', symbol: 'BTC', asset_type: 'cripto', currency: 'USD', current_price: 90000 }),
      makePos({ id: 2, platform: 'Binance', symbol: 'USDT', asset_type: 'cripto', currency: 'USDT', current_price: 1 }),
      makePos({ id: 3, platform: 'Balanz', symbol: 'SPY', asset_type: 'cedear', currency: 'ARS', current_price: 30000 }),
      makePos({ id: 4, platform: 'Bull Market', symbol: 'AAPL', asset_type: 'cedear', currency: 'USD', current_price: 10 }),
      makePos({ id: 5, platform: 'Balanz', symbol: 'YPFD', asset_type: 'accion', currency: 'USD', current_price: 25 }),
      makePos({ id: 6, platform: 'Balanz', symbol: 'BMSMMAA', asset_type: 'fci', currency: 'ARS', current_price: 15 }),
      makePos({ id: 7, platform: 'Balanz', symbol: 'FAILME', asset_type: 'accion', currency: 'ARS', current_price: 50 }),
    ];

    const calls: string[] = [];
    const mockFetcher: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url === 'https://dolarapi.com/v1/dolares/bolsa') {
        return jsonResponse({ compra: 1180, venta: 1220 }); // promedio 1200
      }
      if (url === 'https://dolarapi.com/v1/dolares/contadoconliqui') {
        return jsonResponse({ compra: 1230, venta: 1270 }); // promedio 1250
      }
      if (url === 'https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT') {
        return jsonResponse({ symbol: 'BTCUSDT', price: '101234.56' });
      }
      if (url.includes('/SPY.BA?')) {
        return jsonResponse({ chart: { result: [{ meta: { regularMarketPrice: 35000 } }] } });
      }
      if (url.includes('/AAPL.BA?')) {
        return jsonResponse({ chart: { result: [{ meta: { regularMarketPrice: 25000 } }] } }); // 25000 / 1250 CCL = 20
      }
      if (url.includes('/YPFD.BA?')) {
        return jsonResponse({ chart: { result: [{ meta: { regularMarketPrice: 36000 } }] } }); // 36000 / 1200 MEP = 30
      }
      if (url.includes('/FAILME.BA?')) {
        return jsonResponse({ error: 'not found' }, 404);
      }
      throw new Error(`Unexpected URL in mock fetcher: ${url}`);
    };

    const result = await refreshMarketQuotes(positions, { fetcher: mockFetcher });

    expect(result.usd_rate).toBe(1200);
    expect(result.ccl_rate).toBe(1250);
    expect(result.updated).toBe(4);
    expect(result.skipped).toBe(3); // USDT, BMSMMAA, FAILME
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.target).toBe('Balanz:FAILME');

    const byId = new Map(result.positions.map((p) => [p.id, p]));
    expect(byId.get(1)?.new_price).toBe(101234.56);
    expect(byId.get(1)?.source).toBe('binance');
    expect(byId.get(3)?.new_price).toBe(35000);
    expect(byId.get(3)?.source).toBe('yahoo');
    expect(byId.get(4)?.new_price).toBe(20);
    expect(byId.get(5)?.new_price).toBe(30);

    // Confirm all URLs use allowed HTTPS hosts only
    expect(calls.every((u) => u.startsWith('https://'))).toBe(true);
  });

  it('continues gracefully when dolarapi fails completely', async () => {
    const positions = [
      makePos({ id: 1, platform: 'Binance', symbol: 'ETH', asset_type: 'cripto', currency: 'USD', current_price: 2000 }),
      makePos({ id: 2, platform: 'Bull Market', symbol: 'SPY', asset_type: 'cedear', currency: 'USD', current_price: 25 }),
    ];

    const mockFetcher: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('dolarapi.com')) {
        throw new Error('timeout');
      }
      if (url.includes('binance.com')) {
        return jsonResponse({ symbol: 'ETHUSDT', price: '2500.00' });
      }
      if (url.includes('yahoo.com')) {
        return jsonResponse({ chart: { result: [{ meta: { regularMarketPrice: 30000 } }] } });
      }
      return jsonResponse({}, 404);
    };

    const result = await refreshMarketQuotes(positions, { fetcher: mockFetcher });
    expect(result.usd_rate).toBeNull();
    expect(result.ccl_rate).toBeNull();
    expect(result.updated).toBe(1); // ETH en USD sigue actualizándose
    expect(result.skipped).toBe(1); // SPY en USD requiere CCL
    expect(result.positions[0]?.new_price).toBe(2500);
    expect(result.errors.length).toBeGreaterThanOrEqual(2);
  });
});
