import { SiloAskButton } from '../components/SiloPanel';
import { Summary } from '../components/Summary';
import { AnswerFeedback } from '../components/AnswerFeedback';
import { AskInsights } from '../components/AskInsights';
import { AskExtras, CombineControls, useCombine } from '../components/CombinedAsk';
import { WorkspacePanel } from '../components/Station';
import { useDates } from '../components/Dates';
// Vista Buscar: búsqueda híbrida (con extractos Deep RAG), Preguntar (RAG con citas) y Recientes.
import { Archive as Jar, Loader2, MessageSquareText, Search, SearchX, Send, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ItemList } from '../components/ItemCard';
import { Badge, Button, Empty, ErrorBox, KIND_ICONS, Loading, Panel, Pill, SectionHead, Segmented } from '../components/ui';
import { api, qs } from '../lib/api';
import { useApp } from '../lib/app';
import { formatWhen, KIND_LABELS, SCOPE_LABELS } from '../lib/format';
import { go, openItem, projectHref } from '../lib/router';
import { useSiloContext } from '../lib/silo';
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
  const { scope, scopeParam, version, projectById } = useApp();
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

  const queryTrimmed = q.trim();
  const items = results ? (scope === 'all' ? results.data.items : results.data.items.filter((i) => i.scope === scope)) : [];
  const visibleItems = mode === 'search' ? (queryTrimmed ? (results?.q === queryTrimmed ? items : null) : recent) : null;

  const { ask: askSilo } = useSiloContext(
    mode === 'search' && visibleItems
      ? {
          key: `buscar:search:${scope}:${queryTrimmed ? `q:${queryTrimmed}` : `recientes:${kind || 'all'}`}${dates.active ? `:${dates.key}` : ''}`,
          area: scope,
          title: queryTrimmed ? `Búsqueda: ${queryTrimmed}` : 'Recientes',
          detail: scope === 'all' ? 'Todo' : SCOPE_LABELS[scope],
          limits: ['Solo analizo los resultados visibles en esta búsqueda, sin consultar el resto de tus notas ni usar IA.'],
          questions: [
            {
              id: 'resumen',
              label: '¿Qué hay en estos resultados?',
              keywords: ['resumen', 'cuantos', 'resultado', 'encontre'],
              answer: () => {
                if (!visibleItems.length) {
                  return {
                    text: 'No hay resultados visibles para resumir.',
                    facts: [{ label: 'Resultados', value: '0' }],
                    source: 'Resultados visibles en Buscar',
                  };
                }
                const counts = new Map<Kind, number>();
                for (const item of visibleItems) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
                const summary = Array.from(counts.entries())
                  .map(([k, n]) => `${n} ${KIND_LABELS[k].toLowerCase()}`)
                  .join(', ');
                const [first, ...rest] = visibleItems.slice(0, 5).map((i) => ({
                  label: i.title,
                  value: KIND_LABELS[i.kind],
                  href: `#item/${encodeURIComponent(i.id)}`,
                }));
                return {
                  text: `Hay ${visibleItems.length} ${visibleItems.length === 1 ? 'resultado' : 'resultados'}: ${summary}.`,
                  facts: [first!, ...rest],
                  source: 'Resultados visibles en Buscar',
                };
              },
            },
            {
              id: 'pendientes',
              label: '¿Hay tareas o recordatorios abiertos?',
              keywords: ['tarea', 'recordatorio', 'pendiente', 'abierto'],
              answer: () => {
                const open = visibleItems.filter((i) => (i.kind === 'task' || i.kind === 'reminder') && i.status !== 'done');
                if (!open.length) {
                  return {
                    text: 'No hay tareas ni recordatorios abiertos entre estos resultados.',
                    facts: [{ label: 'Revisados', value: String(visibleItems.length) }],
                    source: 'Resultados visibles en Buscar',
                  };
                }
                const [first, ...rest] = open.slice(0, 5).map((i) => ({
                  label: i.title,
                  value: i.due_at ? formatWhen(i.due_at) : KIND_LABELS[i.kind],
                  href: `#item/${encodeURIComponent(i.id)}`,
                }));
                return {
                  text: `Hay ${open.length} ${open.length === 1 ? 'pendiente abierto' : 'pendientes abiertos'}.`,
                  facts: [first!, ...rest],
                  source: 'Resultados visibles en Buscar',
                };
              },
            },
            {
              id: 'proyectos',
              label: '¿De qué proyectos son?',
              keywords: ['proyecto', 'proyectos', 'agrupar'],
              answer: () => {
                if (!visibleItems.length) return null;
                const byProject = new Map<string, { label: string; count: number; href?: string }>();
                for (const item of visibleItems) {
                  const p = item.project_id ? projectById(item.project_id) : null;
                  const k = p ? p.id : '__none__';
                  const cur = byProject.get(k);
                  if (cur) cur.count++;
                  else
                    byProject.set(k, {
                      label: p ? p.name : 'Sin proyecto',
                      count: 1,
                      ...(p ? { href: projectHref(p.slug) } : {}),
                    });
                }
                const sorted = Array.from(byProject.values())
                  .sort((a, b) => b.count - a.count)
                  .slice(0, 5)
                  .map((x) => ({ label: x.label, value: String(x.count), ...(x.href ? { href: x.href } : {}) }));
                const [first, ...rest] = sorted;
                return first
                  ? {
                      text: `Están repartidos en ${byProject.size} ${byProject.size === 1 ? 'grupo' : 'grupos'}.`,
                      facts: [first, ...rest],
                      source: 'Resultados visibles en Buscar',
                    }
                  : null;
              },
            },
          ],
        }
      : mode === 'ask' && answer
        ? {
            key: `buscar:ask:${scope}:${answer.question}`,
            area: scope,
            title: answer.question,
            detail: 'Respuesta en Buscar',
            limits: ['Solo muestro las fuentes citadas en esta respuesta.'],
            questions: [
              {
                id: 'fuentes',
                label: '¿Qué fuentes usó la respuesta?',
                keywords: ['fuente', 'cita', 'nota', 'origen'],
                answer: () => {
                  if (!answer.sources.length) {
                    return {
                      text: 'Esta respuesta no citó ítems locales.',
                      facts: [{ label: 'Fuentes citadas', value: '0' }],
                      source: 'Respuesta en Buscar',
                    };
                  }
                  const [first, ...rest] = answer.sources.slice(0, 5).map((s) => ({
                    label: s.title,
                    value: KIND_LABELS[s.kind],
                    href: `#item/${encodeURIComponent(s.id)}`,
                  }));
                  return {
                    text: `Usó ${answer.sources.length} ${answer.sources.length === 1 ? 'fuente' : 'fuentes'}.`,
                    facts: [first!, ...rest],
                    source: 'Respuesta en Buscar',
                  };
                },
              },
            ],
          }
        : null,
  );

  return (
    <div className="flex flex-col gap-4">
      {mode !== 'ask' && dates.controls}
      <form
        role="search"
        className="silo-composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (mode === 'ask') void ask();
        }}
      >
        <div className="flex items-center gap-2.5">
          {mode === 'ask' ? (
            <MessageSquareText className="size-[18px] shrink-0 text-accent" aria-hidden />
          ) : (
            <Search className="size-[18px] shrink-0 text-fg-3" aria-hidden />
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
            className="min-w-0 flex-1 bg-transparent py-1 text-[16px] text-fg outline-none placeholder:text-fg-3"
          />
          {q ? (
            <button
              type="button"
              aria-label="Limpiar búsqueda"
              onClick={() => {
                setQ('');
                inputRef.current?.focus();
              }}
              className="rounded-lg p-1.5 text-fg-3 hover:bg-hover hover:text-fg"
            >
              <X className="size-4" aria-hidden />
            </button>
          ) : null}
          {mode === 'ask' ? (
            <Button type="submit" variant="accent" size="sm" icon={Send} loading={asking} disabled={!queryTrimmed || asking || combine.invalid}>
              Preguntar
            </Button>
          ) : null}
        </div>
      </form>
      <div className="flex flex-wrap items-center gap-2">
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
        {mode === 'search' && queryTrimmed ? (
          <Button
            size="sm"
            variant="tint"
            icon={Sparkles}
            onClick={() => {
              setMode('ask');
              void ask(queryTrimmed);
            }}
          >
            Preguntar a Silo
          </Button>
        ) : null}
        {mode === 'search' && visibleItems && visibleItems.length > 0 ? (
          <SiloAskButton onAsk={() => askSilo('resumen')}>Resumir resultados</SiloAskButton>
        ) : null}
      </div>

      {mode === 'ask' ? (
        <>
          <Panel className="flex flex-col gap-2">
            <CombineControls combine={combine} disabled={asking} />
            <label className="flex min-h-9 cursor-pointer items-start gap-2 text-xs text-fg-3 sm:min-h-0">
              <input type="checkbox" aria-label="Usar IA esta vez con fuentes externas" className="mt-0.5" checked={allow} disabled={asking} onChange={(e) => setAllow(e.target.checked)} />
              <span>Usar IA esta vez. Envía la pregunta y texto de las fuentes consultadas (incluido Google) al proveedor de IA. Esta opción se aplica a Google y a consultas combinadas. Las preguntas solo sobre notas usan IA automáticamente.</span>
            </label>
          </Panel>
          <AskPanel answer={answer} asking={asking} error={askError} area={scope} />
        </>
      ) : (
        <>
          {queryTrimmed && !dates.active && <WorkspacePanel key={q + scope} term={queryTrimmed} />}
          {error ? <ErrorBox>{error}</ErrorBox> : null}
          {!queryTrimmed ? (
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
    <Panel>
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
    </Panel>
  );
}
