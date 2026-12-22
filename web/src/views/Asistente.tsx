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
import { SiloAskButton } from '../components/SiloPanel';
import { Summary } from '../components/Summary';
import { useToast } from '../components/Toast';
import { Badge, Button, Empty, ErrorBox, KIND_ICONS, Loading, Notice, PageHeader, Panel, Row, SCOPE_ICONS, SectionHead } from '../components/ui';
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
import { createEncargoRequestGuard, type EncargoRequestGuard } from '../lib/encargoRequest';
import { formatWhen, SCOPE_LABELS } from '../lib/format';
import { useLive } from '../lib/live';
import { openItem } from '../lib/router';
import { useSiloContext } from '../lib/silo';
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
  const [writeError, setWriteError] = useState<string | null>(null);
  const [allowGoogleAI, setAllowGoogleAI] = useState(false);
  const [pendingChoice, setPendingChoice] = useState<PendingChoice | null>(null);
  const [createdBanner, setCreatedBanner] = useState<CreatedBanner | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const askToken = useRef(0);
  const firstScope = useRef(true);
  const encargoGuardRef = useRef<EncargoRequestGuard | null>(null);
  if (!encargoGuardRef.current) encargoGuardRef.current = createEncargoRequestGuard();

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
    setWriteError(null);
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
    const requestId = encargoGuardRef.current!.begin({ area: targetArea, goal, constraints: {} });
    if (!requestId) return;
    setBusyWrite(true);
    setWriteError(null);
    try {
      const res = await api<{ item: EncargoSummary }>(encargosPath(targetArea), {
        method: 'POST',
        body: { goal, constraints: {}, requestId },
      });
      encargoGuardRef.current!.succeed();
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
      encargoGuardRef.current!.fail();
      const msg =
        err instanceof ApiError && err.status === 0
          ? 'Se cortó la conexión. Conservamos tu pedido: podés reintentar sin duplicarlo.'
          : err instanceof Error && err.message
            ? err.message
            : 'No se pudo abrir el encargo';
      setWriteError(msg);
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
    setWriteError(null);
    setAsking(false);
    setPendingChoice(null);
    inputRef.current?.focus();
  };

  const nowDate = data ? new Date(data.overview.now || Date.now()) : null;
  const greeting = nowDate ? greetingForHour(nowDate.getHours()) : '';
  const scopeLabel = scope === 'all' ? 'Todo' : SCOPE_LABELS[scope];
  const pendingDecisions = data ? buildPendingDecisions(data.reviewItems, data.encargos) : [];
  const ongoingEncargos = data ? buildOngoingEncargos(data.encargos) : [];

  const { ask: askSilo } = useSiloContext(
    data
      ? {
          key: `asistente:${scope}`,
          area: scope,
          title: 'Asistente',
          detail: scopeLabel,
          limits: ['Solo leo decisiones pendientes y encargos visibles en esta pantalla, sin enviar datos a IA.'],
          questions: [
            {
              id: 'atencion',
              label: '¿Qué necesita mi atención?',
              keywords: ['atencion', 'pendiente', 'decision', 'revisar'],
              answer: () => {
                if (!pendingDecisions.length) {
                  return {
                    text: 'No tenés decisiones pendientes en este ámbito.',
                    facts: [{ label: 'Pendientes', value: '0' }],
                    source: 'Vista Asistente',
                  };
                }
                const [first, ...rest] = pendingDecisions.slice(0, 5).map((d) => ({
                  label: d.title,
                  value: d.statusLabel,
                  href: d.href,
                }));
                return {
                  text: `Hay ${pendingDecisions.length} ${pendingDecisions.length === 1 ? 'decisión pendiente' : 'decisiones pendientes'}.`,
                  facts: [first!, ...rest],
                  source: 'Vista Asistente',
                };
              },
            },
            {
              id: 'encargos',
              label: '¿Qué encargos están en curso?',
              keywords: ['encargo', 'curso', 'silo', 'progreso'],
              answer: () => {
                if (data.encargosUnavailable) return null;
                if (!ongoingEncargos.length) {
                  return {
                    text: 'No hay encargos en curso en este ámbito.',
                    facts: [{ label: 'En curso', value: '0' }],
                    source: 'Vista Asistente',
                  };
                }
                const [first, ...rest] = ongoingEncargos.slice(0, 5).map((e) => ({
                  label: e.title,
                  value: STATUS_META[e.status].label,
                  href: encargoHref(e),
                }));
                return {
                  text: `Tenés ${ongoingEncargos.length} ${ongoingEncargos.length === 1 ? 'encargo en curso' : 'encargos en curso'}.`,
                  facts: [first!, ...rest],
                  source: 'Vista Asistente',
                };
              },
            },
          ],
        }
      : null,
  );

  if (error && !data) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return <Loading label="Cargando asistente…" />;

  const summaryText =
    pendingDecisions.length === 0
      ? 'Estás al día.'
      : pendingDecisions.length === 1
        ? 'Hay 1 decisión pendiente.'
        : `Hay ${pendingDecisions.length} decisiones pendientes.`;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-4">
      <PageHeader
        level={2}
        eyebrow={`${scopeLabel} / Asistente`}
        title={greeting}
        description={`${summaryText}${ongoingEncargos.length > 0 ? ` · ${ongoingEncargos.length} en curso` : ''}`}
      />

      {/* Entrada única con acento menta */}
      <section aria-label="Entrada única" className="flex flex-col gap-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
          className="silo-composer"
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
              if (writeError) setWriteError(null);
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
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 text-xs text-fg-3 select-none hover:text-fg-2 sm:min-h-0"
              title="Permite usar IA con Google si la consulta combina fuentes externas. Las capturas #privado nunca se envían."
            >
              <input
                type="checkbox"
                aria-label="Permitir usar IA con Google"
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
              <Button type="submit" variant="accent" icon={Send} loading={asking || busyWrite} disabled={asking || busyWrite || !input.trim()}>
                Enviar
              </Button>
            </div>
          </div>
        </form>

        {/* Atajos reales de capacidades (sin ejemplos ficticios) */}
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Atajos de entrada">
          <button type="button" onClick={() => prefill('Preguntar: ')} className="silo-chip">
            <Sparkles className="size-3 text-accent" aria-hidden />
            Preguntar
          </button>
          <button type="button" onClick={() => prefill('Nota: ')} className="silo-chip">
            <StickyNote className="size-3 text-fg-3" aria-hidden />
            Guardar nota
          </button>
          <button type="button" onClick={() => prefill('Tarea: ')} className="silo-chip">
            <ListTodo className="size-3 text-fg-3" aria-hidden />
            Guardar tarea
          </button>
          <button type="button" onClick={() => prefill('Encargo: ')} className="silo-chip">
            <ClipboardCheck className="size-3 text-fg-3" aria-hidden />
            Comparar precios
          </button>
          <button
            type="button"
            onClick={() => prefill('#privado')}
            className="silo-chip"
            title="Marcar captura como privada (sin IA externa)"
          >
            <Lock className="size-3 text-fg-3" aria-hidden />
            #privado
          </button>
          <SiloAskButton onAsk={() => askSilo('atencion')}>¿Qué necesita atención?</SiloAskButton>
        </div>
      </section>

      {writeError ? (
        <div role="alert">
          <ErrorBox>{writeError}</ErrorBox>
        </div>
      ) : null}

      {/* Desambiguación explícita ante ambigüedad o falta de ámbito */}
      {pendingChoice ? (
        <Panel className="border-accent/35">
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
              className="rounded-lg p-1.5 text-fg-3 hover:bg-hover hover:text-fg"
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
        </Panel>
      ) : null}

      {/* Confirmación de creación reciente */}
      {createdBanner ? (
        <Notice tone="ok" icon={CheckCircle2}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="font-medium text-fg">{createdBanner.title}</div>
              <div className="truncate text-xs text-fg-2">{createdBanner.detail}</div>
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
        </Notice>
      ) : null}

      {/* Hilo de pregunta y repregunta */}
      {(turns.length > 0 || asking || askError) ? (
        <section aria-label="Conversación" className="flex flex-col gap-3">
          <SectionHead title="Conversación">
            <span className="ml-auto text-xs text-fg-3">Podés repreguntar arriba</span>
          </SectionHead>
          <div className="silo-thread">
            {turns.map((turn) =>
              turn.role === 'user' ? (
                <div key={turn.id} className="silo-bubble silo-bubble-mine text-sm whitespace-pre-wrap">
                  {turn.text}
                </div>
              ) : (
                <AssistantTurnCard key={turn.id} turn={turn} />
              ),
            )}
            {asking ? (
              <div className="silo-bubble flex items-center gap-2 text-sm text-fg-2">
                <Loader2 className="size-4 animate-spin text-accent" aria-hidden />
                Consultando tus fuentes…
              </div>
            ) : null}
            {askError ? <ErrorBox>{askError}</ErrorBox> : null}
          </div>
        </section>
      ) : null}

      {/* Decisiones pendientes: encargos en espera/error + capturas para revisar */}
      <section aria-label="Necesitan tu atención" className="flex flex-col gap-2">
        <SectionHead title="Necesitan tu atención" count={pendingDecisions.length}>
          {data.reviewItems.length > 0 ? (
            <a href="#revisar" className="ml-auto text-xs font-medium text-accent hover:underline">
              Ir a revisar
            </a>
          ) : null}
        </SectionHead>

        {pendingDecisions.length > 0 ? (
          <ul className="silo-list">
            {pendingDecisions.map((d) => (
              <li key={`${d.kind}-${d.area}-${d.id}`}>
                <Row
                  href={d.href}
                  icon={d.kind === 'encargo' ? ClipboardCheck : Inbox}
                  tone={d.tone === 'danger' ? 'danger' : 'amber'}
                  title={d.title}
                  meta={`${SCOPE_LABELS[d.area]} · ${d.subtitle}`}
                  trailing={<Badge tone={d.tone}>{d.statusLabel}</Badge>}
                />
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
      <section aria-label="En manos de Silo" className="flex flex-col gap-2">
        <SectionHead title="En manos de Silo" count={ongoingEncargos.length}>
          <a href="#encargos" className="ml-auto text-xs font-medium text-accent hover:underline">
            Ver encargos
          </a>
        </SectionHead>

        {data.encargosUnavailable ? (
          <Panel className="text-xs text-fg-3">El servicio de encargos no está disponible en este momento.</Panel>
        ) : ongoingEncargos.length > 0 ? (
          <ul className="silo-list">
            {ongoingEncargos.map((e) => {
              const meta = STATUS_META[e.status];
              return (
                <li key={`${e.area}-${e.id}`}>
                  <Row
                    href={encargoHref(e)}
                    icon={Sparkles}
                    tone="accent"
                    title={e.title}
                    meta={`${SCOPE_LABELS[e.area]} · ${meta.label}${e.stepsTotal > 0 ? ` · ${e.stepsDone}/${e.stepsTotal} pasos` : ''}${e.note ? ` · ${e.note}` : ''}`}
                    trailing={<Badge tone={meta.tone}>{meta.label}</Badge>}
                  />
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty icon={Sparkles} title="Sin encargos en curso">
            No hay encargos en curso en {scopeLabel.toLowerCase()}.
          </Empty>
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
    <article className="silo-bubble flex w-full max-w-full flex-col gap-3">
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
