// Lógica de Actividad (sin DOM ni React): cómo se reparten tareas y encargos, y la carga de encargos por ámbito.
import { api, ApiError } from './api';
import { areasFor, byUpdated, encargosPath, errorDelay, refreshDelay, STATUS_META, type EncargoArea, type EncargoStatus, type EncargoSummary } from './encargos.js';

export type ActivityGroup = 'turn' | 'running' | 'mine' | 'done' | 'cancelled';
export type ActivityFilter = 'all' | Exclude<ActivityGroup, 'cancelled'>;

export const GROUP_LABELS: Record<ActivityGroup, string> = { turn: 'Tu turno', running: 'En curso', mine: 'Mi tarea', done: 'Hecho', cancelled: 'Cancelado' };
export const FILTERS: Array<{ value: ActivityFilter; label: string }> = [
  { value: 'all', label: 'Todo' },
  { value: 'mine', label: GROUP_LABELS.mine },
  { value: 'turn', label: GROUP_LABELS.turn },
  { value: 'running', label: GROUP_LABELS.running },
  { value: 'done', label: GROUP_LABELS.done },
];
/** Primero lo que espera a la persona. Lo cancelado no está hecho: se ve sólo en "Todo". */
const ORDER: ActivityGroup[] = ['turn', 'running', 'mine', 'done', 'cancelled'];
export const groupsFor = (filter: ActivityFilter): ActivityGroup[] => (filter === 'all' ? ORDER : [filter]);

/** Fallidos y bloqueados no avanzan solos: también necesitan una decisión. */
export function encargoGroup(status: EncargoStatus): ActivityGroup {
  if (STATUS_META[status].active) return 'running';
  if (status === 'done' || status === 'cancelled') return status;
  return 'turn';
}

/** Tope de la API por ámbito (LIST_LIMIT en src/encargos/store.ts). No informa si hay más. */
export const ENCARGOS_LIMIT = 100;

export type EncargosData = {
  items: EncargoSummary[];
  failed: Array<{ area: EncargoArea; message: string; status: number }>;
  /** Ámbitos que llegaron al tope: puede haber encargos más viejos sin mostrar. */
  capped: EncargoArea[];
};

/** Un ámbito que falla no oculta al otro. Si fallan todos lanza, para conservar lo último visto. */
export async function loadEncargos(scope: EncargoArea | 'all'): Promise<EncargosData> {
  const areas = areasFor(scope);
  const results = await Promise.allSettled(areas.map((a) => api<{ items: EncargoSummary[] }>(encargosPath(a))));
  const out: EncargosData = { items: [], failed: [], capped: [] };
  results.forEach((r, i) => {
    const area = areas[i]!;
    if (r.status === 'fulfilled') {
      out.items.push(...r.value.items);
      if (r.value.items.length >= ENCARGOS_LIMIT) out.capped.push(area);
    } else {
      const e: unknown = r.reason;
      out.failed.push({ area, message: e instanceof Error && e.message ? e.message : 'Algo salió mal', status: e instanceof ApiError ? e.status : 0 });
    }
  });
  if (out.failed.length === areas.length) throw new ApiError(out.failed[0]!.message, out.failed[0]!.status);
  out.items = byUpdated(out.items);
  return out;
}

export function encargosDelay(d: EncargosData): number | null {
  const waits = [refreshDelay(d.items.map((i) => i.status)), ...d.failed.map((f) => errorDelay(f.status, 3))].filter((n) => n !== null);
  return waits.length ? Math.min(...waits) : null;
}
