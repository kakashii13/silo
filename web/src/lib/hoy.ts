// Datos de Hoy. Los contadores de /overview suman los dos ámbitos: con un ámbito elegido se piden los suyos aparte,
// para no presentar como propios números del otro.
import { api, qs } from './api';
import { setTimezone, toLocalInput } from './format';
import type { ItemsPage, Overview, Stats } from './types';

/** null = no se pudo saber. No se muestra un cero que podría ser falso. */
export type DayStats = { [K in keyof Stats]: number | null };
export type Day = { overview: Overview; stats: DayStats };

export async function loadDay(scopeParam: string): Promise<Day> {
  const overview = await api<Overview>(`/overview${qs({ scope: scopeParam })}`);
  if (!scopeParam) return { overview, stats: overview.stats };
  setTimezone(overview.timezone);
  const today = toLocalInput(overview.dayStart).slice(0, 10);
  const total = (query: Record<string, string>) =>
    api<ItemsPage>(`/items${qs({ ...query, scope: scopeParam, limit: 1 })}`).then(
      (r) => r.total,
      () => null,
    );
  const [openTasks, needsReview, doneToday, totalActive] = await Promise.all([
    total({ view: 'tareas', status: 'open' }),
    total({ view: 'revisar' }),
    total({ status: 'done', dateField: 'updated_at', from: today }),
    total({ status: 'active' }),
  ]);
  return { overview, stats: { openTasks, needsReview, doneToday, totalActive } };
}
