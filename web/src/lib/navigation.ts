// Mapa de navegación compartido por el sidebar, la barra móvil, las pestañas y la paleta de comandos.
import {
  Activity,
  BookOpen,
  CalendarCheck,
  ClipboardCheck,
  Inbox,
  ListTodo,
  Network,
  Search,
  ShoppingCart,
  Sparkle,
  Sun,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { ViewKey } from './parseHash.js';
import type { ScopeFilter } from './types';

/** `label`: nombre en la navegación. `title`: encabezado de la página, si es distinto. */
export const VIEWS: Record<ViewKey, { label: string; title?: string; icon: LucideIcon; personalOnly?: boolean }> = {
  asistente: { label: 'Asistente', icon: Sparkle },
  hoy: { label: 'Hoy', icon: Sun },
  actividad: { label: 'Actividad', icon: Activity },
  biblioteca: { label: 'Memoria', icon: BookOpen },
  tareas: { label: 'Tareas', icon: ListTodo },
  encargos: { label: 'Encargos', icon: ClipboardCheck },
  compras: { label: 'Compras', icon: ShoppingCart, personalOnly: true },
  finanzas: { label: 'Finanzas', icon: Wallet, personalOnly: true },
  revisar: { label: 'Revisar', icon: Inbox },
  semanal: { label: 'Semanal', title: 'Revisión semanal', icon: CalendarCheck },
  mapa: { label: 'Mapa', icon: Network },
  buscar: { label: 'Buscar', icon: Search },
};

export const DESTINATIONS = ['asistente', 'hoy', 'actividad', 'biblioteca'] as const satisfies readonly ViewKey[];
const SPACES = ['finanzas', 'compras'] as const satisfies readonly ViewKey[];

/** Vistas agrupadas dentro de un destino: se muestran como pestañas de esa página. */
const TABS: Partial<Record<ViewKey, Array<{ key: ViewKey; label: string }>>> = {
  hoy: [
    { key: 'hoy', label: 'Agenda' },
    { key: 'revisar', label: 'Revisar' },
    { key: 'semanal', label: 'Semanal' },
  ],
  actividad: [
    { key: 'actividad', label: 'Todo' },
    { key: 'tareas', label: 'Tareas' },
    { key: 'encargos', label: 'Encargos' },
  ],
  biblioteca: [
    { key: 'biblioteca', label: 'Notas y documentos' },
    { key: 'mapa', label: 'Mapa' },
  ],
};

/** Atajos numéricos históricos (1–9) más el 0 para el inicio. No reordenar: es memoria muscular. */
const SHORTCUTS: Record<string, ViewKey> = {
  0: 'asistente',
  1: 'hoy',
  2: 'tareas',
  3: 'biblioteca',
  4: 'buscar',
  5: 'revisar',
  6: 'mapa',
  7: 'semanal',
  8: 'compras',
  9: 'finanzas',
};

export function isAvailable(key: ViewKey, scope: ScopeFilter): boolean {
  return !(VIEWS[key].personalOnly && scope === 'work');
}

/** Espacios del ámbito actual. En Trabajo todavía no hay ninguno. */
export function spacesFor(scope: ScopeFilter): ViewKey[] {
  return SPACES.filter((k) => isAvailable(k, scope));
}

/** Todas las vistas del ámbito, una sola vez cada una: destinos, sus pestañas, espacios y búsqueda. */
export function allViews(scope: ScopeFilter): ViewKey[] {
  return [...new Set<ViewKey>([...DESTINATIONS, ...DESTINATIONS.flatMap((d) => tabsFor(d).map((t) => t.key)), ...spacesFor(scope), 'buscar'])];
}

/** Destino o espacio que se marca como activo para una vista (Mapa → Memoria, Tareas → Actividad). */
export function sectionOf(key: ViewKey): ViewKey {
  for (const [parent, tabs] of Object.entries(TABS)) if (tabs.some((t) => t.key === key)) return parent as ViewKey;
  return key;
}

export function tabsFor(key: ViewKey) {
  return TABS[sectionOf(key)] ?? [];
}

export function titleOf(key: ViewKey): string {
  return VIEWS[key].title ?? VIEWS[key].label;
}

/** Vista de una tecla 0–9, o null si no existe o no aplica al ámbito. */
export function shortcutTarget(key: string, scope: ScopeFilter): ViewKey | null {
  const target = SHORTCUTS[key];
  return target && isAvailable(target, scope) ? target : null;
}

export function shortcutOf(key: ViewKey): string | undefined {
  return Object.keys(SHORTCUTS).find((k) => SHORTCUTS[k] === key);
}
