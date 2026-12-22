// Vista Asistente (#asistente): inicio real según V2 con entrada única, repregunta, desambiguación explícita,
// decisiones pendientes y encargos en curso con enlaces al detalle compartido.
import {
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Inbox,
  Loader2,
  Lock,
  MessageSquarePlus,
  RotateCcw,
  Send,
  Sparkles,
  StickyNote,
  ListTodo,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AnswerFeedback } from '../components/AnswerFeedback';
import { AskInsights } from '../components/AskInsights';
import { AskExtras } from '../components/CombinedAsk';
import { Summary } from '../components/Summary';
import { useToast } from '../components/Toast';
import { Badge, Button, cx, Empty, ErrorBox, KIND_ICONS, Loading, SCOPE_ICONS } from '../components/ui';
import { api, ApiError, qs } from '../lib/api';
import { useApp } from '../lib/app';
import {
  areasFor,
  asistenteRefreshDelay,
  buildOngoingEncargos,
  buildPendingDecisions,
  buildPreviousContext,
  classifyInput,
  encargoHref,
  encargosPath,
  greetingForHour,
  INPUT_MAX,
  resolveWriteScope,
  stripPrivateTag,
  type AsistenteActionKind,
  type AsistenteData,
  type ConversationTurn,
} from '../lib/asistente';
import { STATUS_META, type EncargoArea, type EncargoSummary } from '../lib/encargos';
import { formatWhen, SCOPE_LABELS } from '../lib/format';
import { useLive } from '../lib/live';
import { openItem } from '../lib/router';
import type { AskResult, Item, Overview, Scope } from '../lib/types';

type PendingChoice = {
  text: string;
  suggested: AsistenteActionKind[];
  chosenAction?: AsistenteActionKind;
  privateFlag: boolean;
  scopeHint?: Scope;
  capabilityNote?: string;
};

type CreatedBanner = {
  title: string;
  detail: string;
  href?: string;
  actionLabel?: string;
};

const ACTION_META: Record<AsistenteActionKind, { label: string; icon: typeof Sparkles }> = {
  ask: { label: 'Preguntar', icon: Sparkles },
  save_note: { label: 'Guardar nota', icon: StickyNote },
  save_task: { label: 'Guardar tarea', icon: ListTodo },
  open_encargo: { label: 'Comparar MacBook (demo)', icon: ClipboardCheck },
};

async function loadAsistenteData(scope: 'all' | 'personal' | 'work'): Promise<AsistenteData> {
  const scopeParam = scope === 'all' ? '' : scope;
  const areas = areasFor(scope);
  const [overview, reviewRes, encargoResults] = await Promise.all([
    api<Overview>(`/overview${qs({ scope: scopeParam })}`),
    api<{ items: Item[] }>(`/items${qs({ view: 'revisar', scope: scopeParam, limit: 15 })}`),
    Promise.allSettled(areas.map((a) => api<{ items: EncargoSummary[] }>(encargosPath(a)))),
  ]);

  const encargos: EncargoSummary[] = [];
  let failedCount = 0;
  for (const res of encargoResults) {
    if (res.status === 'fulfilled') encargos.push(...res.value.items);
    else failedCount++;
  }

  return {
    overview,
    reviewItems: reviewRes.items,
    encargos,
    encargosUnavailable: failedCount === areas.length,
  };
}

export function Asistente() {
  const { scope, version, applyOverview, bump } = useApp();
  const { toast, toastError } = useToast();
  const { data, error, reload } = useLive(() => loadAsistenteData(scope), asistenteRefreshDelay, [scope, version]);

  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [asking, setAsking] = useState(false);
  const [busyWrite, setBusyWrite] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [allowGoogleAI, setAllowGoogleAI] = useState(false);
  const [pendingChoice, setPendingChoice] = useState<PendingChoice | null>(null);
  const [createdBanner, setCreatedBanner] = useState<CreatedBanner | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const askToken = useRef(0);
  const firstScope = useRef(true);

  useEffect(() => {
    if (data?.overview) applyOverview(data.overview);
  }, [data?.overview, applyOverview]);

  // Cuidar ámbito y privacidad: al cambiar de ámbito se descartan respuestas y elecciones previas.
  useEffect(() => {
    if (firstScope.current) {
      firstScope.current = false;
      return;
    }
    askToken.current++;
    setTurns([]);
    setAskError(null);
    setAsking(false);
    setAllowGoogleAI(false);
    setPendingChoice(null);
    setCreatedBanner(null);
  }, [scope]);

  const runAsk = async (question: string, privateFlag: boolean) => {
    const clean = stripPrivateTag(question);
    if (!clean || asking || privateFlag) return;
    const token = ++askToken.current;
    const previous = buildPreviousContext(turns);
    const userTurn: ConversationTurn = {
      id: `u-${Date.now()}-${token}`,
      role: 'user',
      text: clean,
      scope,
      privateMode: privateFlag,
    };
    setTurns((prev) => [...prev, userTurn]);
    setAsking(true);
    setAskError(null);
    setPendingChoice(null);

    try {
      const res = await api<AskResult>('/ask', {
        method: 'POST',
        body: {
          question: clean,
          previous,
          area: scope,
          googleAI: privateFlag ? false : allowGoogleAI,
        },
      });
      if (token !== askToken.current) return;
      const assistantTurn: ConversationTurn = {
        id: `a-${Date.now()}-${token}`,
        role: 'assistant',
        text: res.answer,
        scope,
        sources: res.sources ?? [],
        ...(res.references ? { references: res.references } : {}),
        ...(res.warnings ? { warnings: res.warnings } : {}),
        ...(res.insights ? { insights: res.insights } : {}),
        ...(res.feedbackId ? { feedbackId: res.feedbackId } : {}),
      };
      setTurns((prev) => [...prev, assistantTurn]);
    } catch (err) {
      if (token === askToken.current) {
        setAskError(err instanceof Error && err.message ? err.message : 'No se pudo consultar a Silo');
      }
    } finally {
      if (token === askToken.current) setAsking(false);
    }
  };

  const runSaveItem = async (kind: 'note' | 'task', rawText: string, targetScope: Scope, privateFlag: boolean) => {
    const clean = stripPrivateTag(rawText);
    if (!clean || busyWrite) return;
    setBusyWrite(true);
    try {
      if (privateFlag) {
        const prefix = `${targetScope === 'work' ? 'w:' : 'p:'} ${kind === 'task' ? 't:' : 'n:'} `;
        await api<{ captureId: string }>('/captures', {
          method: 'POST',
          body: { text: `${prefix}${clean} #privado` },
        });
        setPendingChoice(null);
        setInput('');
        setCreatedBanner({
          title: `${kind === 'task' ? 'Tarea' : 'Nota'} privada en proceso`,
          detail: `Guardada en ${SCOPE_LABELS[targetScope]} con #privado (sin IA externa).`,
        });
        toast('Captura privada guardada');
        bump();
      } else {
        const res = await api<{ item: Item }>('/items', {
          method: 'POST',
          body: {
            title: clean,
            kind,
            scope: targetScope,
            priority: 'normal',
            project_id: null,
            tags: [],
          },
        });
        setPendingChoice(null);
        setInput('');
        const item = res.item;
        const href = `#item/${encodeURIComponent(item.id)}`;
        setCreatedBanner({
          title: `${kind === 'task' ? 'Tarea' : 'Nota'} guardada`,
          detail: `${item.title} · ${SCOPE_LABELS[targetScope]}`,
          href,
          actionLabel: 'Abrir detalle',
        });
        toast(`${kind === 'task' ? 'Tarea' : 'Nota'} guardada`, { label: 'Abrir', run: () => openItem(item.id) });
        bump();
      }
    } catch (err) {
      toastError(err);
    } finally {
      setBusyWrite(false);
    }
  };

  const runOpenEncargo = async (rawText: string, targetArea: EncargoArea) => {
    const goal = stripPrivateTag(rawText);
    if (!goal || busyWrite) return;
    setBusyWrite(true);
    try {
      const res = await api<{ item: EncargoSummary }>(encargosPath(targetArea), {
        method: 'POST',
        body: { goal, constraints: {} },
      });
      setPendingChoice(null);
      setInput('');
      const href = encargoHref(res.item);
      setCreatedBanner({
        title: 'Encargo de demostración abierto',
        detail: `${res.item.title} · ${SCOPE_LABELS[targetArea]} · Precios ficticios`,
        href,
        actionLabel: 'Ver encargo',
      });
      toast('Encargo demo creado');
      bump();
      reload();
    } catch (err) {
      toastError(err);
    } finally {
      setBusyWrite(false);
    }
  };

  const executeAction = async (action: AsistenteActionKind, text: string, privateFlag: boolean, targetScope?: Scope) => {
    if (action === 'ask') {
      setInput('');
      await runAsk(text, privateFlag);
      return;
    }

    const resolved = targetScope ?? resolveWriteScope(scope, pendingChoice?.scopeHint);
    if (!resolved) {
      setPendingChoice((prev) => ({
        text,
        suggested: prev?.suggested ?? [action],
        chosenAction: action,
        privateFlag,
        ...(prev?.scopeHint ? { scopeHint: prev.scopeHint } : {}),
        capabilityNote: 'Elegí en qué ámbito querés guardarlo.',
      }));
      return;
    }

    if (action === 'save_note') await runSaveItem('note', text, resolved, privateFlag);
    else if (action === 'save_task') await runSaveItem('task', text, resolved, privateFlag);
    else if (action === 'open_encargo') await runOpenEncargo(text, resolved);
  };

  const handleSubmit = async () => {
    if (asking || busyWrite) return;
    const intent = classifyInput(input, turns.length > 0);
    if (!intent) return;
    if (intent.scopeHint && intent.scopeHint !== scope && (intent.kind === 'ask' || intent.kind === 'ambiguous')) {
      toast('Para esta consulta, cambiá al ámbito ' + SCOPE_LABELS[intent.scopeHint] + ' antes de continuar.');
      return;
    }

    if (intent.kind === 'ambiguous') {
      setPendingChoice({
        text: intent.text,
        suggested: intent.suggested,
        privateFlag: intent.privateFlag,
        ...(intent.scopeHint ? { scopeHint: intent.scopeHint } : {}),
        ...(intent.capabilityNote ? { capabilityNote: intent.capabilityNote } : {}),
      });
      return;
    }

    if (intent.kind === 'ask') {
      setInput('');
      await runAsk(intent.text, intent.privateFlag);
      return;
    }

    const resolved = resolveWriteScope(scope, intent.scopeHint);
    if (!resolved) {
      setPendingChoice({
        text: intent.text,
        suggested: [intent.kind],
        chosenAction: intent.kind,
        privateFlag: intent.privateFlag,
        ...(intent.scopeHint ? { scopeHint: intent.scopeHint } : {}),
        capabilityNote: 'Estás en Todo: elegí el ámbito antes de continuar.',
      });
      return;
    }

    if (intent.kind === 'save_note') await runSaveItem('note', intent.text, resolved, intent.privateFlag);
    else if (intent.kind === 'save_task') await runSaveItem('task', intent.text, resolved, intent.privateFlag);
    else await runOpenEncargo(intent.text, resolved);
  };

  const prefill = (prefix: string) => {
    setPendingChoice(null);
    setInput((prev) => {
      if (prefix === '#privado') return prev.includes('#privado') ? prev : `${prev.trim()} #privado`.trimStart();
      return prefix;
    });
    inputRef.current?.focus();
  };

  const clearThread = () => {
    askToken.current++;
    setTurns([]);
    setAskError(null);
    setAsking(false);
    setPendingChoice(null);
    inputRef.current?.focus();
  };

  if (error && !data) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return <Loading label="Cargando asistente…" />;

  const nowDate = new Date(data.overview.now || Date.now());
  const greeting = greetingForHour(nowDate.getHours());
  const scopeLabel = scope === 'all' ? 'Todo' : SCOPE_LABELS[scope];
  const pendingDecisions = buildPendingDecisions(data.reviewItems, data.encargos);
  const ongoingEncargos = buildOngoingEncargos(data.encargos);

  const summaryText =
    pendingDecisions.length === 0
      ? 'Estás al día.'
      : pendingDecisions.length === 1
        ? 'Hay 1 decisión pendiente.'
        : `Hay ${pendingDecisions.length} decisiones pendientes.`;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-4">
      {/* Cabecera minimalista V2 */}
      <header className="flex flex-col gap-1">
        <div className="flex items-center gap-2 text-[0.72rem] font-semibold tracking-[0.12em] text-accent uppercase">
          <span>{scopeLabel}</span>
          <span aria-hidden>/</span>
          <span>Asistente</span>
        </div>
        <h1 className="text-[1.65rem] leading-tight font-semibold tracking-tight text-fg sm:text-[1.85rem]">{greeting}</h1>
        <p className="text-sm text-fg-3">
          {summaryText}
          {ongoingEncargos.length > 0 ? ` · ${ongoingEncargos.length} en curso` : ''}
        </p>
      </header>

      {/* Entrada única con acento menta */}
      <section aria-label="Entrada única" className="flex flex-col gap-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
          style={{
            background: 'linear-gradient(115deg, color-mix(in srgb, var(--accent) 9%, transparent), transparent 72%)',
            borderColor: 'color-mix(in srgb, var(--accent) 34%, var(--border))',
          }}
          className="silo-glass rounded-2xl border p-3.5 transition-colors focus-within:border-accent"
        >
          <input
            ref={inputRef}
            id="asistente-input"
            type="text"
            maxLength={INPUT_MAX}
            autoComplete="off"
            enterKeyHint="send"
            aria-label="Pedir, preguntar o guardar"
            placeholder={turns.length ? 'Seguir la conversación o escribir un comando…' : 'Preguntá, guardá una nota/tarea o abrí un encargo…'}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              if (pendingChoice) setPendingChoice(null);
            }}
            className="w-full bg-transparent px-1 pt-0.5 pb-3 text-[16px] text-fg outline-none placeholder:text-fg-3"
          />
          <div className="flex flex-wrap items-center gap-2 border-t border-line/70 pt-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-2">
              <Sparkles className="size-3.5 text-accent" aria-hidden />
              {scopeLabel}
            </span>
            <label
              className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-fg-3 select-none hover:text-fg-2"
              title="Permite usar IA con Google si la consulta combina fuentes externas. Las capturas #privado nunca se envían."
            >
              <input
                type="checkbox"
                checked={allowGoogleAI}
                disabled={asking}
                onChange={(e) => setAllowGoogleAI(e.target.checked)}
              />
              IA Google
            </label>
            <div className="ml-auto flex items-center gap-1.5">
              {turns.length > 0 ? (
                <Button size="sm" variant="ghost" icon={RotateCcw} onClick={clearThread} disabled={asking}>
                  Nueva
                </Button>
              ) : null}
              <button
                type="submit"
                disabled={asking || busyWrite || !input.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-sm font-semibold text-accent-fg transition-opacity hover:opacity-90 disabled:opacity-45"
              >
                {asking || busyWrite ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Send className="size-3.5" aria-hidden />}
                Enviar
              </button>
            </div>
          </div>
        </form>

        {/* Atajos reales de capacidades (sin ejemplos ficticios) */}
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Atajos de entrada">
          <button
            type="button"
            onClick={() => prefill('Preguntar: ')}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-xs font-medium text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
          >
            <Sparkles className="size-3 text-accent" aria-hidden />
            Preguntar
          </button>
          <button
            type="button"
            onClick={() => prefill('Nota: ')}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-xs font-medium text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
          >
            <StickyNote className="size-3 text-fg-3" aria-hidden />
            Guardar nota
          </button>
          <button
            type="button"
            onClick={() => prefill('Tarea: ')}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-xs font-medium text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
          >
            <ListTodo className="size-3 text-fg-3" aria-hidden />
            Guardar tarea
          </button>
          <button
            type="button"
            onClick={() => prefill('Encargo: ')}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-xs font-medium text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
          >
            <ClipboardCheck className="size-3 text-fg-3" aria-hidden />
            Comparar precios
          </button>
          <button
            type="button"
            onClick={() => prefill('#privado')}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-xs font-medium text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
            title="Marcar captura como privada (sin IA externa)"
          >
            <Lock className="size-3 text-fg-3" aria-hidden />
            #privado
          </button>
        </div>
      </section>

      {/* Desambiguación explícita ante ambigüedad o falta de ámbito */}
      {pendingChoice ? (
        <section aria-label="Elegir acción" className="silo-card rounded-2xl border-accent/35 p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold tracking-wider text-accent uppercase">Confirmá qué querés hacer</div>
              <p className="mt-1 truncate text-sm font-medium text-fg">“{pendingChoice.text}”</p>
              {pendingChoice.capabilityNote ? <p className="mt-1 text-xs text-fg-2">{pendingChoice.capabilityNote}</p> : null}
            </div>
            <button
              type="button"
              aria-label="Cerrar opciones"
              onClick={() => setPendingChoice(null)}
              className="rounded-lg p-1 text-fg-3 hover:bg-hover hover:text-fg"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>

          {!pendingChoice.chosenAction ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {pendingChoice.suggested.map((act) => {
                const meta = ACTION_META[act];
                const Icon = meta.icon;
                return (
                  <Button
                    key={act}
                    size="sm"
                    variant={act === 'ask' ? 'primary' : 'secondary'}
                    icon={Icon}
                    disabled={asking || busyWrite}
                    onClick={() => void executeAction(act, pendingChoice.text, pendingChoice.privateFlag)}
                  >
                    {meta.label}
                  </Button>
                );
              })}
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-fg-2">Ámbito para {ACTION_META[pendingChoice.chosenAction].label.toLowerCase()}:</span>
              {(['personal', 'work'] as const).map((sc) => {
                const Icon = SCOPE_ICONS[sc];
                return (
                  <Button
                    key={sc}
                    size="sm"
                    variant="secondary"
                    icon={Icon}
                    disabled={busyWrite}
                    onClick={() => void executeAction(pendingChoice.chosenAction!, pendingChoice.text, pendingChoice.privateFlag, sc)}
                  >
                    {SCOPE_LABELS[sc]}
                  </Button>
                );
              })}
              <Button size="sm" variant="ghost" onClick={() => setPendingChoice((p) => (p ? { ...p, chosenAction: undefined } : null))}>
                Cambiar acción
              </Button>
            </div>
          )}
        </section>
      ) : null}

      {/* Confirmación de creación reciente */}
      {createdBanner ? (
        <div role="status" className="silo-glass flex flex-wrap items-center justify-between gap-3 rounded-2xl border-ok/35 bg-ok/10 px-4 py-3 text-sm">
          <div className="flex min-w-0 items-center gap-2.5">
            <CheckCircle2 className="size-4 shrink-0 text-ok" aria-hidden />
            <div className="min-w-0">
              <div className="font-medium text-fg">{createdBanner.title}</div>
              <div className="truncate text-xs text-fg-2">{createdBanner.detail}</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {createdBanner.href ? (
              <a
                href={createdBanner.href}
                className="inline-flex items-center gap-1 rounded-xl bg-surface px-3 py-1.5 text-xs font-semibold text-accent hover:bg-hover"
              >
                {createdBanner.actionLabel ?? 'Abrir'}
                <ArrowRight className="size-3.5" aria-hidden />
              </a>
            ) : null}
            <button
              type="button"
              aria-label="Cerrar confirmación"
              onClick={() => setCreatedBanner(null)}
              className="rounded-lg p-1 text-fg-3 hover:text-fg"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </div>
        </div>
      ) : null}

      {/* Hilo de pregunta y repregunta */}
      {(turns.length > 0 || asking || askError) ? (
        <section aria-label="Conversación" className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
              <MessageSquarePlus className="size-4 text-accent" aria-hidden />
              Conversación
            </h2>
            <span className="text-xs text-fg-3">Podés repreguntar arriba</span>
          </div>
          <div className="flex flex-col gap-2.5">
            {turns.map((turn) =>
              turn.role === 'user' ? (
                <div
                  key={turn.id}
                  style={{ background: 'color-mix(in srgb, var(--accent) 12%, transparent)' }}
                  className="ml-auto max-w-[90%] rounded-2xl rounded-br-sm border border-accent/25 px-4 py-2.5 text-sm whitespace-pre-wrap text-fg"
                >
                  {turn.text}
                </div>
              ) : (
                <AssistantTurnCard key={turn.id} turn={turn} />
              ),
            )}
            {asking ? (
              <div className="silo-card flex items-center gap-2 self-start rounded-2xl px-4 py-3 text-sm text-fg-2">
                <Loader2 className="size-4 animate-spin text-accent" aria-hidden />
                Consultando tus fuentes…
              </div>
            ) : null}
            {askError ? <ErrorBox>{askError}</ErrorBox> : null}
          </div>
        </section>
      ) : null}

      {/* Decisiones pendientes: encargos en espera/error + capturas para revisar */}
      <section aria-label="Necesitan tu atención" className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
            Necesitan tu atención
            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[0.72rem] font-medium text-fg-2 tabular-nums">
              {pendingDecisions.length}
            </span>
          </h2>
          {data.reviewItems.length > 0 ? (
            <a href="#revisar" className="text-xs font-medium text-accent hover:underline">
              Ir a revisar
            </a>
          ) : null}
        </div>

        {pendingDecisions.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {pendingDecisions.map((d) => (
              <li key={`${d.kind}-${d.area}-${d.id}`}>
                <a
                  href={d.href}
                  className="silo-card group flex items-center gap-3 rounded-2xl px-3.5 py-3 transition-colors hover:border-line-strong"
                >
                  <span
                    className={cx(
                      'grid size-9 shrink-0 place-items-center rounded-xl',
                      d.tone === 'danger' ? 'bg-danger/12 text-danger' : 'bg-warn/12 text-warn',
                    )}
                  >
                    {d.kind === 'encargo' ? <ClipboardCheck className="size-4" aria-hidden /> : <Inbox className="size-4" aria-hidden />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-fg">{d.title}</span>
                    <span className="mt-0.5 block truncate text-xs text-fg-3">
                      {SCOPE_LABELS[d.area]} · {d.subtitle}
                    </span>
                  </span>
                  <Badge tone={d.tone}>{d.statusLabel}</Badge>
                  <ArrowRight className="size-4 shrink-0 text-fg-3 transition-transform group-hover:translate-x-0.5 group-hover:text-fg" aria-hidden />
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <Empty icon={CheckCircle2} title="Sin decisiones pendientes">
            No tenés encargos esperando respuesta ni capturas por confirmar en {scopeLabel.toLowerCase()}.
          </Empty>
        )}
      </section>

      {/* Encargos en curso */}
      <section aria-label="En manos de Silo" className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
            En manos de Silo
            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[0.72rem] font-medium text-fg-2 tabular-nums">
              {ongoingEncargos.length}
            </span>
          </h2>
          <a href="#encargos" className="text-xs font-medium text-accent hover:underline">
            Ver encargos
          </a>
        </div>

        {data.encargosUnavailable ? (
          <p className="rounded-2xl border border-line bg-surface px-4 py-3 text-xs text-fg-3">
            El servicio de encargos no está disponible en este momento.
          </p>
        ) : ongoingEncargos.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {ongoingEncargos.map((e) => {
              const meta = STATUS_META[e.status];
              return (
                <li key={`${e.area}-${e.id}`}>
                  <a
                    href={encargoHref(e)}
                    className="silo-card group flex items-center gap-3 rounded-2xl px-3.5 py-3 transition-colors hover:border-line-strong"
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/12 text-accent">
                      <Sparkles className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-fg">{e.title}</span>
                      <span className="mt-0.5 block truncate text-xs text-fg-3">
                        {SCOPE_LABELS[e.area]} · {meta.label}
                        {e.stepsTotal > 0 ? ` · ${e.stepsDone}/${e.stepsTotal} pasos` : ''}
                        {e.note ? ` · ${e.note}` : ''}
                      </span>
                    </span>
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                    <ArrowRight className="size-4 shrink-0 text-fg-3 transition-transform group-hover:translate-x-0.5 group-hover:text-fg" aria-hidden />
                  </a>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-2xl border border-dashed border-line px-4 py-3 text-xs text-fg-3">
            No hay encargos en curso en {scopeLabel.toLowerCase()}.
          </p>
        )}
      </section>
    </div>
  );
}

function AssistantTurnCard({ turn }: { turn: ConversationTurn }) {
  const sources = turn.sources ?? [];
  const byN = new Map(sources.map((s) => [s.n, s]));
  const parts = turn.text.split(/(\[\d+\])/g);

  return (
    <article className="silo-card flex flex-col gap-3 rounded-2xl rounded-bl-sm p-4">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-accent">
        <Sparkles className="size-3.5" aria-hidden />
        <span>Silo</span>
      </div>

      {turn.insights?.length ? (
        <AskInsights insights={turn.insights} area={turn.scope} />
      ) : !sources.length ? (
        <Summary text={turn.text} />
      ) : (
        <div className="text-[0.95rem] leading-relaxed whitespace-pre-wrap text-fg">
          {parts.map((part, i) => {
            const m = /^\[(\d+)\]$/.exec(part);
            const src = m ? byN.get(Number(m[1])) : undefined;
            if (src) {
              return (
                <button
                  key={i}
                  type="button"
                  title={src.title}
                  onClick={() => openItem(src.id)}
                  className="mx-0.5 inline-grid h-5 min-w-5 place-items-center rounded-md bg-accent/15 px-1 align-[0.1em] text-[0.72rem] font-semibold text-accent hover:bg-accent/25"
                >
                  {m![1]}
                </button>
              );
            }
            return part ? <span key={i}>{part}</span> : null;
          })}
        </div>
      )}

      <AskExtras references={turn.references} warnings={turn.warnings} />
      <AnswerFeedback key={turn.feedbackId} feedbackId={turn.feedbackId} />

      {sources.length > 0 ? (
        <div className="border-t border-line pt-3">
          <div className="mb-1.5 text-[0.7rem] font-semibold tracking-wider text-fg-3 uppercase">Fuentes</div>
          <ul className="flex flex-col gap-1">
            {sources.map((s) => {
              const Icon = KIND_ICONS[s.kind];
              return (
                <li key={s.n}>
                  <a
                    href={`#item/${encodeURIComponent(s.id)}`}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-fg-2 hover:bg-hover hover:text-fg"
                  >
                    <span className="grid h-4 min-w-4 place-items-center rounded bg-accent/15 px-1 text-[0.68rem] font-semibold text-accent">
                      {s.n}
                    </span>
                    <Icon className="size-3.5 shrink-0 text-fg-3" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{s.title}</span>
                    {s.due_at ? <span className="shrink-0 text-fg-3">{formatWhen(s.due_at)}</span> : null}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </article>
  );
}
