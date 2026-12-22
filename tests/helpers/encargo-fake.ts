import type { CompareResult, EncargoExecutor, StepContext, StepOutcome } from '../../src/encargos/types.js';

export const demoResult = (summary = 'Listo'): CompareResult => ({
  kind: 'compare_prices', demo: true, summary, groups: [], excluded: [], warnings: [],
});

type Run = (ctx: StepContext) => Promise<StepOutcome>;
/** Ejecutor simulado de dos pasos, sin red ni IA. */
export function fakeExecutor(over: { search?: Run; compare?: Run; finish?: EncargoExecutor['finish'] } = {}): EncargoExecutor {
  return {
    kind: 'compare_prices',
    steps: [
      { key: 'search', title: 'Buscar', run: over.search ?? (async () => ({ type: 'ok', output: { found: 2 }, detail: '2 ofertas' })) },
      { key: 'compare', title: 'Comparar', run: over.compare ?? (async () => ({ type: 'ok', output: null })) },
    ],
    finish: over.finish ?? (() => demoResult()),
  };
}
