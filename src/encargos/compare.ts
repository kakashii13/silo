import { buildDemoMacbookOffers } from './compare-catalog.js';
import { parseCompareRequest, type ParsedCompareRequest } from './compare-parser.js';
import { evaluateOffers, verifyCompareResult } from './compare-ranker.js';
import type { OfferSource } from './compare-sources.js';
import type { CompareResult, EncargoExecutor, Offer, StepContext } from './types.js';

type ReadyRequest = Extract<ParsedCompareRequest, { status: 'ready' }>;

type CollectedOutput = {
  demo?: boolean;
  offers?: Offer[];
  sourceWarnings?: string[];
};

const DEMO_SOURCE: OfferSource = {
  id: 'demo-catalog',
  demo: true,
  async collect({ now }) {
    return { offers: buildDemoMacbookOffers(now), warnings: [] };
  },
};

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

/** Construye un ejecutor de comparación de precios de MacBook usando la fuente indicada (demo por defecto). */
export function createCompareExecutor(options: { source?: OfferSource } = {}): EncargoExecutor {
  const source = options.source ?? DEMO_SOURCE;

  return {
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
        title: source.demo ? 'Reunir ofertas demo de MacBook' : 'Consultar ofertas reales de MacBook en Argentina',
        async run(ctx) {
          assertNotAborted(ctx.signal);
          readReadyRequest(ctx);

          const { offers, warnings } = await source.collect({ now: ctx.now, signal: ctx.signal });
          assertNotAborted(ctx.signal);

          const label = source.demo ? 'demo cargadas' : 'reales obtenidas';
          return {
            type: 'ok',
            output: { demo: source.demo, offers, sourceWarnings: warnings },
            detail: `${offers.length} ofertas ${label}`,
          };
        },
      },
      {
        key: 'filter_and_rank',
        title: 'Filtrar, agrupar variantes y ordenar precios',
        async run(ctx) {
          assertNotAborted(ctx.signal);
          const parsed = readReadyRequest(ctx);

          const collected = ctx.outputs.collect_offers as CollectedOutput | undefined;
          const demo = collected?.demo === false ? false : source.demo;
          if (!collected?.offers && !source.demo) {
            throw new Error('Faltan las ofertas reales recolectadas en collect_offers.');
          }
          const offers = collected?.offers ?? buildDemoMacbookOffers(ctx.now);
          const sourceWarnings = collected?.sourceWarnings ?? [];

          const result = evaluateOffers(offers, parsed, ctx.now, { demo, sourceWarnings });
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
      if (!fromOutput && !source.demo) {
        throw new Error('Falta el resultado de filter_and_rank para fuente real.');
      }
      const result = fromOutput ?? evaluateOffers(buildDemoMacbookOffers(ctx.now), parsed, ctx.now, { demo: true });

      verifyCompareResult(result);
      assertNotAborted(ctx.signal);
      return result;
    },
  };
}

/** Ejecutor demo de comparación de precios de MacBook (sin red ni IA). */
export const compareExecutor: EncargoExecutor = createCompareExecutor();
