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

/** Fallos de síntesis que el usuario debe ver; el resto son avisos técnicos agrupados. */
const isSynthesisFailure = (w: string) => /^(No se pudo|La IA)/.test(w.trim());

export function AskExtras({ references, warnings }: { references?: AskReference[]; warnings?: string[] }) {
  if (!references?.length && !warnings?.length) return null;
  const failures = warnings?.filter(isSynthesisFailure) ?? [];
  const technical = warnings?.filter((w) => !isSynthesisFailure(w)) ?? [];
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3 text-sm">
      {failures.length ? (
        <ul role="alert" className="flex flex-col gap-1 text-xs text-warn">
          {failures.map((w, i) => (
            <li key={i}>
              <span aria-hidden="true">⚠ </span>
              {w}
            </li>
          ))}
        </ul>
      ) : null}
      {technical.length ? (
        <details className="text-xs text-fg-3">
          <summary className="w-fit cursor-pointer rounded select-none hover:text-fg-2 focus-visible:outline-2 focus-visible:outline-accent">
            {technical.length === 1 ? '1 aviso técnico' : `${technical.length} avisos técnicos`}
          </summary>
          <ul aria-label="Avisos técnicos" className="mt-1 flex list-disc flex-col gap-0.5 pl-5">
            {technical.map((w, i) => (
              <li key={i} className="break-words">{w}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {references?.length ? (
        <nav aria-label="Fuentes citadas">
          <div className="mb-1 text-[0.7rem] font-semibold tracking-wider text-fg-3 uppercase">Fuentes</div>
          <ol className="flex flex-col">
            {references.map((r) => {
              const link = referenceHref(r);
              const title = r.title || 'Sin título';
              const service = LABELS[r.service] ?? r.service;
              const date = r.date ? new Date(r.date) : null;
              const dateText = date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' }) : '';
              const label = `Fuente ${r.n}: ${title}, ${service}${dateText ? `, ${dateText}` : ''}${link?.external ? ' (abre en otra pestaña)' : ''}`;
              const body = (
                <>
                  <span aria-hidden="true" className="grid h-4 min-w-4 shrink-0 place-items-center rounded bg-accent/15 px-1 text-[0.65rem] font-semibold text-accent">{r.n}</span>
                  <span className="min-w-0 flex-1 truncate">{title}</span>
                  <Badge tone={r.scope}>{service}</Badge>
                  {dateText && <span className="shrink-0 text-[0.7rem] text-fg-3">{dateText}</span>}
                  {link?.external && <span aria-hidden="true" className="shrink-0 text-fg-3">↗</span>}
                </>
              );
              const cls = 'flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs text-fg-2';
              return (
                <li key={r.n} id={`ref-${r.n}`} title={r.account ? `${title} · ${r.account}` : title}>
                  {link ? (
                    <a
                      className={cls + ' hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent'}
                      href={link.href}
                      aria-label={label}
                      {...(link.external ? { target: '_blank', rel: 'noopener noreferrer nofollow', referrerPolicy: 'no-referrer' as const } : {})}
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
        </nav>
      ) : null}
    </div>
  );
}
