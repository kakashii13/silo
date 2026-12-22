// Panel contextual de Silo. Muestra la selección registrada por la vista y responde con sus datos, sin IA ni pedidos de red.
import { ArrowRight, Sparkle, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useApp } from '../lib/app';
import { answerOf, internalHref, type SiloContext } from '../lib/contexto';
import { SCOPE_LABELS } from '../lib/format';
import { useSiloPanel, type ThreadEntry } from '../lib/silo';
import type { ScopeFilter } from '../lib/types';
import { Button, cx, IconButton } from './ui';
import './silo-panel.css';

const PANEL_ID = 'silo-panel';
const DOCKED = '(min-width: 1280px)';
const areaLabel = (a: ScopeFilter) => (a === 'all' ? 'Todo' : SCOPE_LABELS[a]);

function useDocked(): boolean {
  const [docked, setDocked] = useState(() => matchMedia(DOCKED).matches);
  useEffect(() => {
    const mq = matchMedia(DOCKED);
    const on = () => setDocked(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return docked;
}

/** Botón que abre y cierra el panel. */
export function SiloLauncher({ floating }: { floating?: boolean }) {
  const { open, setOpen } = useSiloPanel();
  // Con el panel abierto, el flotante taparía su contenido.
  if (floating && open) return null;
  return (
    <button
      type="button"
      onClick={() => setOpen(!open)}
      aria-label="Silo: consultar esta vista"
      aria-expanded={open}
      aria-controls={open ? PANEL_ID : undefined}
      title="Consultar esta vista"
      data-testid="silo-launcher"
      className={cx(
        'inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 text-[0.85rem] font-medium text-accent transition-colors md:h-9 md:min-w-0 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11',
        open ? 'border-accent/50 bg-accent/20' : 'border-accent/25 bg-accent/10 hover:bg-accent/20',
        floating && 'silo-launcher-floating silo-glass',
      )}
    >
      <Sparkle className="size-4" aria-hidden />
      <span className={floating ? undefined : 'hidden sm:inline'}>Silo</span>
    </button>
  );
}

/** Botón para poner dentro de una vista, junto a la selección. `onAsk` es `() => ask('id')` de useSiloContext. */
export function SiloAskButton({ onAsk, children }: { onAsk: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onAsk}
      className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent/10 px-3 py-1.5 text-left text-[0.85rem] font-medium text-accent transition-colors hover:bg-accent/20 md:min-h-9 [@media(pointer:coarse)]:min-h-11"
    >
      <Sparkle className="size-4 shrink-0" aria-hidden />
      {children}
    </button>
  );
}

export function SiloPanel() {
  const { open } = useSiloPanel();
  return open ? <OpenPanel /> : null;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled])';

function OpenPanel() {
  const { setOpen, resolved, threadKey, entries } = useSiloPanel();
  const { scope, setScope } = useApp();
  const docked = useDocked();
  const ref = useRef<HTMLElement>(null);
  const close = () => setOpen(false);

  // Al abrir, el foco entra al panel. Al cerrar vuelve al botón, salvo que la persona ya esté en otro lado.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const panel = ref.current;
    panel?.focus({ preventScroll: true });
    return () => {
      const at = document.activeElement;
      if (at && at !== document.body && !panel?.contains(at)) return;
      window.setTimeout(() => {
        const now = document.activeElement;
        if (now && now !== document.body) return;
        // El botón flotante se vuelve a montar al cerrar: si el original ya no está, se busca el actual.
        const back = opener !== document.body && opener?.isConnected ? opener : document.querySelector('[data-testid="silo-launcher"]');
        (back as HTMLElement | null)?.focus({ preventScroll: true });
      }, 0);
    };
  }, []);

  useEffect(() => {
    if (docked) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [docked]);

  // Como hoja o lateral tapa la vista: si se navega (enlace de un dato, atrás), se cierra.
  const route = useRef(location.hash);
  useEffect(() => {
    const onHash = () => {
      if (!docked && location.hash !== route.current) setOpen(false);
      route.current = location.hash;
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [docked, setOpen]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab' && !docked && ref.current) {
      const list = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = list[0];
      const last = list.at(-1);
      const at = document.activeElement;
      if (e.shiftKey ? at === first || at === ref.current : at === last) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }
  };

  const context = resolved.status === 'ready' ? resolved.context : null;
  const heading = context?.title ?? 'Sin contexto disponible';
  return (
    <div className={docked ? undefined : 'silo-context-panel-modal'} data-modal-open={docked ? undefined : ''}>
      {docked ? null : <button type="button" tabIndex={-1} aria-label="Cerrar Silo" className="silo-context-panel-backdrop" onClick={close} />}
      <aside
        ref={ref}
        id={PANEL_ID}
        tabIndex={-1}
        role={docked ? 'complementary' : 'dialog'}
        aria-modal={docked ? undefined : true}
        aria-label="Silo"
        data-docked={docked ? '' : undefined}
        data-testid="silo-panel"
        className="silo-context-panel"
        onKeyDown={onKeyDown}
      >
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-4">
          <Sparkle className="size-[18px] text-accent" aria-hidden />
          <h2 className="flex-1 text-base font-semibold">Silo</h2>
          <IconButton icon={X} label="Cerrar Silo (Esc)" onClick={close} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          <div aria-live="polite">
            <p className="text-[0.78rem] text-fg-3">
              {areaLabel(context?.area ?? scope)}
              {context?.detail ? ` · ${context.detail}` : ''}
            </p>
            <p className="font-medium text-fg">{heading}</p>
          </div>
          {resolved.status === 'blocked' ? (
            <div className="flex flex-col items-start gap-3 text-sm text-fg-2">
              <p>
                Lo que estás viendo no pertenece al ámbito {areaLabel(scope)}. Silo no lo usa para no mezclar ámbitos.
              </p>
              <Button size="sm" onClick={() => setScope(resolved.area)}>
                Cambiar a {areaLabel(resolved.area)}
              </Button>
            </div>
          ) : null}
          {resolved.status === 'empty' ? <p className="text-sm text-fg-2">Esta vista todavía no comparte datos con Silo o los está cargando.</p> : null}
          {context ? <Thread key={threadKey} context={context} entries={entries} /> : null}
          <Limits context={context} onNavigate={docked ? undefined : close} />
        </div>
      </aside>
    </div>
  );
}

function Thread({ context, entries }: { context: SiloContext; entries: readonly ThreadEntry[] }) {
  const { askQuestion, askText } = useSiloPanel();
  const [draft, setDraft] = useState('');
  const end = useRef<HTMLLIElement>(null);
  const last = entries.at(-1)?.n;
  useEffect(() => {
    if (last) end.current?.scrollIntoView?.({ block: 'nearest' });
  }, [last]);

  return (
    <>
      <ol role="log" aria-label="Conversación" className={cx('flex flex-col gap-3', !entries.length && 'hidden')}>
        {entries.map((e) => (
          <li key={e.n} ref={e.n === last ? end : undefined} className="flex flex-col items-start gap-2">
            <p className="silo-context-bubble silo-context-bubble-mine">
              <span className="sr-only">Vos: </span>
              {e.text}
            </p>
            <Reply entry={e} context={context} />
          </li>
        ))}
      </ol>
      {context.questions.length ? (
        <>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Preguntas sugeridas">
            {context.questions.map((q) => (
              <button
                key={q.id}
                type="button"
                onClick={() => askQuestion(q.id)}
                className="min-h-9 rounded-2xl border border-line px-3 py-1.5 text-left text-[0.82rem] text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
              >
                {q.label}
              </button>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim()) return;
              askText(draft);
              setDraft('');
            }}
          >
            <input
              className="input min-w-0 flex-1 !text-base md:!text-[0.9rem]"
              aria-label="Preguntar sobre esta selección"
              placeholder="Preguntá sobre esto"
              autoComplete="off"
              maxLength={140}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <IconButton type="submit" icon={ArrowRight} label="Enviar pregunta" className="bg-fg !text-canvas hover:bg-fg hover:opacity-90" />
          </form>
        </>
      ) : null}
    </>
  );
}

function Reply({ entry, context }: { entry: ThreadEntry; context: SiloContext }) {
  const question = context.questions.find((q) => q.id === entry.questionId);
  if (!question) return <p className="silo-context-bubble">No puedo responder eso con esta selección. Probá una de las preguntas sugeridas.</p>;
  const answer = answerOf(question);
  if (!answer) return <p className="silo-context-bubble">Los datos cargados no alcanzan para responder «{question.label}».</p>;
  return (
    <div className="silo-context-bubble flex flex-col gap-2">
      {entry.text !== question.label ? <p className="text-[0.78rem] text-fg-3">Respondo a «{question.label}»</p> : null}
      <p className="whitespace-pre-line">{answer.text}</p>
      <dl className="flex flex-col gap-1 border-t border-line pt-2 text-[0.82rem]">
        {answer.facts.map((f, i) => {
          const href = internalHref(f.href);
          return (
            <div key={i} className="flex justify-between gap-3">
              <dt className="min-w-0 text-fg-2">
                {href ? (
                  <a href={href} className="underline underline-offset-2 hover:text-fg">
                    {f.label}
                  </a>
                ) : (
                  f.label
                )}
              </dt>
              <dd className="shrink-0 font-medium tabular-nums">{f.value}</dd>
            </div>
          );
        })}
      </dl>
      <p className="text-[0.75rem] text-fg-3">
        Fuente: {answer.source}.{answer.note ? ` ${answer.note}` : ''}
      </p>
    </div>
  );
}

function Limits({ context, onNavigate }: { context: SiloContext | null; onNavigate: (() => void) | undefined }) {
  return (
    <div className="mt-auto flex flex-col gap-1.5 border-t border-line pt-3 text-[0.78rem] text-fg-3">
      {context?.limits?.map((l) => <p key={l}>{l}</p>)}
      <p>
        Este panel no usa IA ni envía datos afuera. La conversación se borra al cambiar de ámbito, vista o selección. Para una consulta abierta usá el{' '}
        <a href="#asistente" onClick={onNavigate} className="font-medium text-fg-2 underline underline-offset-2 hover:text-fg">
          Asistente
        </a>
        .
      </p>
    </div>
  );
}
