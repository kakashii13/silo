// Opción "Combinar fuentes" compartida por Hoy (Voice) y Buscar (Preguntar), más el listado de referencias numeradas.
import { useState } from 'react';
import type { AskReference, CombinedService } from '../lib/types';
import { Badge } from './ui';

export const COMBINED_SERVICES: Array<[CombinedService, string]> = [
  ['notes', 'Notas'],
  ['tasks', 'Tareas'],
  ['gmail', 'Gmail'],
  ['calendar', 'Agenda'],
  ['drive', 'Drive'],
];
const LABELS: Record<string, string> = Object.fromEntries(COMBINED_SERVICES);
const DEFAULT = COMBINED_SERVICES.slice(0, 4).map(([k]) => k);
export const TOPIC_MAX = 120;

export type Combine = { enabled: boolean; topic: string; services: CombinedService[] };

/** Estado de la opción; `payload` es undefined si no está activa y `invalid` si faltan fuentes. */
export function useCombine() {
  const [state, setState] = useState<Combine>({ enabled: false, topic: '', services: DEFAULT });
  const invalid = state.enabled && state.services.length < 2;
  const payload = state.enabled && !invalid ? { services: state.services, topic: state.topic.trim().slice(0, TOPIC_MAX) } : undefined;
  return { state, setState, invalid, payload, reset: () => setState({ enabled: false, topic: '', services: DEFAULT }) };
}

export function CombineControls({ combine, disabled }: { combine: ReturnType<typeof useCombine>; disabled?: boolean }) {
  const { state, setState, invalid } = combine;
  const set = (patch: Partial<Combine>) => setState((s) => ({ ...s, ...patch }));
  return (
    <fieldset disabled={disabled} className="flex w-full flex-col gap-2 text-xs text-fg-3">
      <label className="flex items-center gap-1.5">
        <input type="checkbox" checked={state.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        Combinar fuentes
      </label>
      {state.enabled && (
        <div className="flex flex-col gap-2 rounded-xl border border-line p-2">
          <label className="flex flex-col gap-1">
            Tema o proyecto (opcional)
            <input
              className="input"
              value={state.topic}
              maxLength={TOPIC_MAX}
              onChange={(e) => set({ topic: e.target.value })}
              placeholder="Ej.: lanzamiento web"
            />
          </label>
          <div role="group" aria-label="Fuentes a combinar" aria-describedby={invalid ? 'combine-min' : undefined} className="flex flex-wrap gap-x-3 gap-y-1">
            {COMBINED_SERVICES.map(([k, label]) => (
              <label key={k} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={state.services.includes(k)}
                  onChange={(e) =>
                    set({ services: e.target.checked ? COMBINED_SERVICES.map(([x]) => x).filter((x) => x === k || state.services.includes(x)) : state.services.filter((x) => x !== k) })
                  }
                />
                {label}
              </label>
            ))}
          </div>
          {invalid && <p id="combine-min" role="alert" className="text-danger">Elegí al menos 2 fuentes.</p>}
        </div>
      )}
    </fieldset>
  );
}

/** Enlace seguro: ítem interno (#item/id) o URL https externa; cualquier otra cosa no se enlaza. */
function referenceHref(r: AskReference): { href: string; external: boolean } | null {
  if (r.itemId) return { href: `#item/${encodeURIComponent(r.itemId)}`, external: false };
  if (!r.url) return null;
  try {
    const u = new URL(r.url);
    return u.protocol === 'https:' && !u.username && !u.password ? { href: u.href, external: true } : null;
  } catch {
    return null;
  }
}

export function AskExtras({ references, warnings }: { references?: AskReference[]; warnings?: string[] }) {
  if (!references?.length && !warnings?.length) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3 text-sm">
      {warnings?.length ? (
        <ul role="status" aria-label="Avisos" className="flex flex-col gap-1 text-xs text-warn">
          {warnings.map((w, i) => (
            <li key={i}>⚠ {w}</li>
          ))}
        </ul>
      ) : null}
      {references?.length ? (
        <>
          <div className="text-[0.75rem] font-semibold tracking-wider text-fg-3 uppercase">Fuentes</div>
          <ol className="flex flex-col gap-1">
            {references.map((r) => {
              const link = referenceHref(r);
              const body = (
                <>
                  <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-md bg-accent/15 px-1 text-[0.72rem] font-semibold text-accent">{r.n}</span>
                  <span className="min-w-0 flex-1 truncate">{r.title || 'Sin título'}</span>
                  <Badge tone={r.scope}>{LABELS[r.service] ?? r.service}</Badge>
                  {r.date && <span className="shrink-0 text-[0.75rem] text-fg-3">{new Date(r.date).toLocaleDateString('es-AR')}</span>}
                </>
              );
              const cls = 'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-fg-2';
              return (
                <li key={r.n} title={r.account}>
                  {link ? (
                    <a
                      className={cls + ' hover:bg-hover hover:text-fg'}
                      href={link.href}
                      {...(link.external ? { target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${r.n}. ${r.title} (abre en otra pestaña)` } : {})}
                    >
                      {body}
                    </a>
                  ) : (
                    <div className={cls}>{body}</div>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      ) : null}
    </div>
  );
}
