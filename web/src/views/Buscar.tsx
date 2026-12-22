import { Summary } from '../components/Summary';
import { AnswerFeedback } from '../components/AnswerFeedback';
import { AskInsights } from '../components/AskInsights';
import { AskExtras, CombineControls, useCombine } from '../components/CombinedAsk';
import {WorkspacePanel} from '../components/Station';
import { useDates } from '../components/Dates';
// Vista Buscar: búsqueda híbrida (con extractos Deep RAG), Preguntar (RAG con citas) y Recientes.
import { Loader2, MessageSquareText, Search, SearchX, Sparkles, Archive as Jar } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ItemList } from '../components/ItemCard';
import { Badge, Empty, ErrorBox, Loading, Pill, SectionHead, Segmented, KIND_ICONS } from '../components/ui';
import { api, qs } from '../lib/api';
import { useApp } from '../lib/app';
import { formatWhen } from '../lib/format';
import { go, openItem } from '../lib/router';
import type { AskResult, Item, Kind, SearchResult } from '../lib/types';

type Mode = 'search' | 'ask';
// Estado que sobrevive al cambiar de vista (no a recargar).
const initial: { q: string; mode: Mode; kind: Kind | ''; answer: (AskResult & { question: string }) | null } = { q: '', mode: 'search', kind: '', answer: null };

const SEARCH_EVENT = 'silo:search';
/** Pregunta pendiente (lanzada desde la paleta de comandos) que Buscar ejecuta al montarse. */
const searches = { all: { ...initial }, work: { ...initial }, personal: { ...initial } };
type SearchScope = keyof typeof searches;
const pending = new Map<SearchScope, string>();

/** Abre #buscar con el texto y el modo dados; en modo "ask" dispara la pregunta (RAG) directamente. */
export function requestSearch(q: string, mode: Mode, scope: SearchScope): void {
  const mem = searches[scope];
  mem.q = q;
  mem.mode = mode;
  if (mode === 'ask') pending.set(scope, q);
  else pending.delete(scope);
  window.dispatchEvent(new CustomEvent(SEARCH_EVENT));
  go('#buscar');
}

const KIND_FILTERS: Array<[Kind | '', string]> = [
  ['', 'Todos'],
  ['note', 'Notas'],
  ['idea', 'Ideas'],
  ['doc', 'Docs'],
  ['task', 'Tareas'],
  ['reminder', 'Recordatorios'],
];

export function Buscar() {
  const dates = useDates('created_at');
  const { scope, scopeParam, version } = useApp();
  const mem = searches[scope];
  const [q, setQState] = useState(mem.q);
  const [mode, setModeState] = useState<Mode>(mem.mode);
  const [kind, setKindState] = useState<Kind | ''>(mem.kind);
  const [answer, setAnswerState] = useState<typeof initial.answer>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [results, setResults] = useState<{ q: string; data: SearchResult } | null>(null);
  const [recent, setRecent] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const reqToken = useRef(0);
  const askToken = useRef(0);
  const [allow, setAllow] = useState(false);
  const combine = useCombine();

  // Al cambiar de ámbito se descarta la respuesta y sus referencias (sólo viven en memoria del componente).
  const firstScope = useRef(true);
  useEffect(() => {
    if (firstScope.current) {
      firstScope.current = false;
      return;
    }
    askToken.current++;
    setAnswerState(null);
    setAskError(null);
    setAsking(false);
    setAllow(false);
    combine.reset();
  }, [scope]);

  const setQ = (v: string) => setQState((mem.q = v));
  const setMode = (v: Mode) => setModeState((mem.mode = v));
  const setKind = (v: Kind | '') => setKindState((mem.kind = v));
  const setAnswer = (v: typeof initial.answer) => setAnswerState(v);

  // Búsqueda en vivo (sólo en modo Buscar).
  useEffect(() => {
    if (mode !== 'search') return;
    const token = ++reqToken.current;
    const query = q.trim();
    const t = window.setTimeout(
      async () => {
        try {
          if (!query || dates.active) {
            const data = await api<{ items: Item[] }>(`/items${qs({ ...dates.params, view: 'recientes', q: query, scope: scopeParam, kind: query ? "" : kind, limit: 40 })}`);
            if (token !== reqToken.current) return;
            setRecent(data.items);
            setResults(query ? { q: query, data: { items: data.items, mode: "text" } } : null);
          } else {
            const data = await api<SearchResult>(`/search${qs({ q: query, limit: 25, scope: scopeParam })}`);
            if (token !== reqToken.current) return;
            setResults({ q: query, data });
          }
          setError(null);
        } catch (err) {
          if (token === reqToken.current) setError(err instanceof Error ? err.message : 'Error');
        }
      },
      query ? 220 : 0,
    );
    return () => window.clearTimeout(t);
  }, [q, mode, kind, scopeParam, version, dates.key]);

  const ask = async (text?: string) => {
    const question = (text ?? q).trim();
    if (!question || asking || combine.invalid) return;
    const token = ++askToken.current;
    setAsking(true);
    setAllow(false);
    setAskError(null);
    setAnswer(null);
    try {
      const data = await api<AskResult>('/ask', {
        method: 'POST',
        body: { question, area: scope, googleAI: allow, ...(combine.payload ? { combined: combine.payload } : {}) },
      });
      if (token !== askToken.current) return;
      setAnswer({ question, ...data, sources: data.sources ?? [] });
    } catch (err) {
      if (token === askToken.current) setAskError(err instanceof Error ? err.message : 'Error');
    } finally {
      if (token === askToken.current) setAsking(false);
    }
  };

  // Pedidos desde la paleta: sincroniza texto/modo y ejecuta la pregunta pendiente.
  const askRef = useRef(ask);
  askRef.current = ask;
  useEffect(() => {
    const sync = () => {
      setQState(mem.q);
      setModeState(mem.mode);
      const question = pending.get(scope);
      if (question) {
        pending.delete(scope);
        void askRef.current(question);
      }
    };
    sync();
    window.addEventListener(SEARCH_EVENT, sync);
    return () => window.removeEventListener(SEARCH_EVENT, sync);
  }, []);

  const items = results ? (scope === 'all' ? results.data.items : results.data.items.filter((i) => i.scope === scope)) : [];

  return (
    <div className="flex flex-col gap-4">
      {mode !== 'ask' && dates.controls}
      <form
        role="search"
        className="relative"
        onSubmit={(e) => {
          e.preventDefault();
          if (mode === 'ask') void ask();
        }}
      >
        {mode === 'ask' ? (
          <MessageSquareText className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-fg-3" aria-hidden />
        ) : (
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-fg-3" aria-hidden />
        )}
        <input
          ref={inputRef}
          id="search-input"
          type="search"
          autoComplete="off"
          enterKeyHint={mode === 'ask' ? 'send' : 'search'}
          aria-label={mode === 'ask' ? 'Pregunta' : 'Buscar'}
          placeholder={mode === 'ask' ? 'Preguntale a tus notas… (Enter)' : 'Buscar en todo…'}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="h-12 w-full rounded-xl border border-line bg-surface pr-4 pl-11 text-[1rem] outline-none placeholder:text-fg-3 focus:border-accent focus:ring-3 focus:ring-accent/20"
        />
      </form>
      <div className="flex items-center gap-2">
        <Segmented<Mode>
          label="Modo"
          value={mode}
          onChange={(m) => {
            setMode(m);
            inputRef.current?.focus();
          }}
          options={[
            { value: 'search', label: <><Search className="size-3.5" aria-hidden />Buscar</> },
            { value: 'ask', label: <><Sparkles className="size-3.5" aria-hidden />Preguntar (RAG)</> },
          ]}
        />
      </div>

      {mode === 'ask' ? (
        <>
          <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3">
            <CombineControls combine={combine} disabled={asking} />
            <label className="flex items-start gap-1.5 text-xs text-fg-3">
              <input type="checkbox" className="mt-0.5" checked={allow} disabled={asking} onChange={(e) => setAllow(e.target.checked)} />
              <span>Usar IA esta vez. Envía la pregunta y texto de las fuentes consultadas (incluido Google) al proveedor de IA. Esta opción se aplica a Google y a consultas combinadas. Las preguntas solo sobre notas usan IA automáticamente.</span>
            </label>
          </div>
          <AskPanel answer={answer} asking={asking} error={askError} area={scope} />
        </>
      ) : (
        <>
          {q.trim() && !dates.active && <WorkspacePanel key={q+scope} term={q.trim()}/>}
          {error ? <ErrorBox>{error}</ErrorBox> : null}
          {!q.trim() ? (
            <>
              <div className="scroll-x">
                {KIND_FILTERS.map(([k, label]) => (
                  <Pill key={k || 'all'} active={kind === k} onClick={() => setKind(k)}>
                    {label}
                  </Pill>
                ))}
              </div>
              <section>
                <SectionHead title="Recientes" />
                {recent === null ? <Loading /> : recent.length ? <ItemList items={recent} snooze={false} /> : <Empty icon={Jar} title="Todavía no hay nada acá" />}
              </section>
            </>
          ) : results ? (
            <section>
              <SectionHead title="Resultados" count={items.length}>
                <Badge tone={results.data.mode === 'hybrid' ? 'accent' : 'neutral'}>{results.data.mode === 'hybrid' ? 'híbrida' : 'texto'}</Badge>
              </SectionHead>
              {items.length ? <ItemList items={items} snooze={false} excerpts={results.data.excerpts ?? {}} /> : <Empty icon={SearchX} title={`Nada para “${results.q}”`} />}
            </section>
          ) : (
            <Loading label="Buscando…" />
          )}
        </>
      )}
    </div>
  );
}

function AskPanel({ answer, asking, error, area }: { answer: typeof initial.answer; asking: boolean; error: string | null; area: 'work' | 'personal' | 'all' }) {
  if (asking)
    return (
      <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-4 text-sm text-fg-2">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Buscando…
      </div>
    );
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!answer) return <p className="text-sm text-fg-3">Consultá tus notas o pedí extractos de Gmail, Agenda y Drive. Las capturas #privado no se envían a IA externa.</p>;
  const byN = new Map(answer.sources.map((s) => [s.n, s]));
  const parts = answer.answer.split(/(\[\d+\])/g);
  return (
    <div className="rounded-2xl border border-line bg-surface p-5">
      <div className="mb-3 text-[0.8rem] font-medium text-fg-3">{answer.question}</div>
      {answer.insights?.length ? <AskInsights insights={answer.insights} area={area} /> : !answer.sources.length ? <Summary text={answer.answer} /> : <div className="text-[0.98rem] leading-relaxed whitespace-pre-wrap text-fg">
        {parts.map((part, i) => {
          const m = /^\[(\d+)\]$/.exec(part);
          const src = m ? byN.get(Number(m[1])) : undefined;
          if (src)
            return (
              <button key={i} type="button" title={src.title} onClick={() => openItem(src.id)} className="mx-0.5 inline-grid h-5 min-w-5 place-items-center rounded-md bg-accent/15 px-1 align-[0.1em] text-[0.72rem] font-semibold text-accent hover:bg-accent/25">
                {m![1]}
              </button>
            );
          return part ? <span key={i}>{part}</span> : null;
        })}
      </div>}
      <div className="mt-4"><AskExtras references={answer.references} warnings={answer.warnings} /></div>
      <AnswerFeedback key={answer.feedbackId} feedbackId={answer.feedbackId} />
      {answer.sources.length ? (
        <div className="mt-5 border-t border-line pt-4">
          <div className="mb-2 text-[0.75rem] font-semibold tracking-wider text-fg-3 uppercase">Fuentes</div>
          <ul className="flex flex-col gap-1">
            {answer.sources.map((s) => {
              const Icon = KIND_ICONS[s.kind];
              return (
                <li key={s.n}>
                  <button type="button" onClick={() => openItem(s.id)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-fg-2 hover:bg-hover hover:text-fg">
                    <span className="grid h-5 min-w-5 place-items-center rounded-md bg-accent/15 px-1 text-[0.72rem] font-semibold text-accent">{s.n}</span>
                    <Icon className="size-3.5 shrink-0 text-fg-3" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{s.title}</span>
                    {s.due_at ? <span className="shrink-0 text-[0.75rem] text-fg-3">{formatWhen(s.due_at)}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
