import { buildDemoMacbookOffers } from './compare-catalog.js';
import { parseCompareRequest, type ParsedCompareRequest } from './compare-parser.js';
import { evaluateOffers, verifyCompareResult } from './compare-ranker.js';
import type { CompareResult, EncargoExecutor, Offer, StepContext } from './types.js';

type ReadyRequest = Extract<ParsedCompareRequest, { status: 'ready' }>;

function assertNotAborted(signal: AbortSignal): void {
  signal.throwIfAborted();
}

function readReadyRequest(ctx: StepContext): ReadyRequest {
  const fromOutput = ctx.outputs.parse_request as ParsedCompareRequest | undefined;
  const parsed = fromOutput ?? parseCompareRequest(ctx);
  if (parsed.status === 'block') {
    throw new Error(parsed.reason);
  }
  if (parsed.status === 'ask') {
    throw new Error(`Falta aclaración del usuario: ${parsed.question}`);
  }
  return parsed;
}

/** Ejecutor demo de comparación de precios de MacBook (sin red ni IA). */
export const compareExecutor: EncargoExecutor = {
  kind: 'compare_prices',
  steps: [
    {
      key: 'parse_request',
      title: 'Analizar pedido y restricciones',
      async run(ctx) {
        assertNotAborted(ctx.signal);
        const parsed = parseCompareRequest(ctx);

        if (parsed.status === 'ask') {
          return { type: 'ask', question: parsed.question };
        }
        if (parsed.status === 'block') {
          return { type: 'block', reason: parsed.reason };
        }

        const specCount = Object.keys(parsed.required).length;
        const detailParts = [
          parsed.currency ? `moneda ${parsed.currency}` : 'ARS y USD',
          parsed.maxPrice !== null ? `tope ${parsed.maxPrice}` : null,
          specCount > 0 ? `${specCount} restricción(es)` : null,
        ].filter((part): part is string => part !== null);

        return {
          type: 'ok',
          output: parsed,
          detail: `MacBook (${detailParts.join(', ')})`,
        };
      },
    },
    {
      key: 'collect_offers',
      title: 'Reunir ofertas demo de MacBook',
      async run(ctx) {
        assertNotAborted(ctx.signal);
        readReadyRequest(ctx);

        const offers = buildDemoMacbookOffers(ctx.now);
        assertNotAborted(ctx.signal);

        return {
          type: 'ok',
          output: { demo: true, offers },
          detail: `${offers.length} ofertas demo cargadas`,
        };
      },
    },
    {
      key: 'filter_and_rank',
      title: 'Filtrar, agrupar variantes y ordenar precios',
      async run(ctx) {
        assertNotAborted(ctx.signal);
        const parsed = readReadyRequest(ctx);

        const collected = ctx.outputs.collect_offers as { offers?: Offer[] } | undefined;
        const offers = collected?.offers ?? buildDemoMacbookOffers(ctx.now);

        const result = evaluateOffers(offers, parsed, ctx.now);
        assertNotAborted(ctx.signal);

        return {
          type: 'ok',
          output: result,
          detail: result.summary,
        };
      },
    },
    {
      key: 'verify_result',
      title: 'Verificar coherencia del resultado',
      async run(ctx) {
        assertNotAborted(ctx.signal);
        const result = ctx.outputs.filter_and_rank as CompareResult | undefined;
        if (!result) {
          throw new Error('Falta el resultado de filter_and_rank para verificar.');
        }

        verifyCompareResult(result);
        assertNotAborted(ctx.signal);

        return {
          type: 'ok',
          output: {
            verified: true,
            demo: result.demo,
            groupCount: result.groups.length,
            excludedCount: result.excluded.length,
          },
          detail: `${result.groups.length} grupo(s) verificado(s)`,
        };
      },
    },
  ],

  finish(ctx) {
    assertNotAborted(ctx.signal);
    const parsed = readReadyRequest(ctx);

    const fromOutput = ctx.outputs.filter_and_rank as CompareResult | undefined;
    const result = fromOutput ?? evaluateOffers(buildDemoMacbookOffers(ctx.now), parsed, ctx.now);

    verifyCompareResult(result);
    assertNotAborted(ctx.signal);
    return result;
  },
};
