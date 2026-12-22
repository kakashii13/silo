import { MailExplorer } from './MailExplorer';
import { Summary } from './Summary';
import { AnswerFeedback } from './AnswerFeedback';
import { AskExtras, CombineControls, useCombine } from './CombinedAsk';
import type { AskInsight, AskReference } from '../lib/types';
import { AskInsights } from './AskInsights';
import { spokenSummary } from '../../../src/summary';
import { useEffect, useRef, useState } from 'react';
import { Mic, Volume2 } from 'lucide-react';
import { api } from '../lib/api';
import { useApp, useAsync } from '../lib/app';

const names = { calendar: 'Agenda', gmail: 'Gmail', drive: 'Drive' };
type Service = keyof typeof names;
type Account = { calendarWrite: boolean; gmailWrite: boolean; id: string; email: string; scope: string; services: Service[] };
type Row = { title: string; date?: string; url?: string };
import { Button, Field, Panel, Pill } from './ui';
const post = <T,>(path: string, body: unknown) => api<T>(path, { method: 'POST', body });
type Recognition = {
  lang: string;
  start(): void;
  abort(): void;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: () => void;
  onend: () => void;
};

type HistoryItem = { id?:string; question:string; answer:string; at:number; channel?:'web'|'telegram' };
type MemoryState = {available:boolean; enabled:boolean; style:'normal'|'brief'|'detail'; turns:HistoryItem[]};
function Voice() {
  const [history, remember] = useState<HistoryItem[]>([]);
  const { scope } = useApp();
  const memoryUrl = '/conversation?area=' + scope;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [saved, setSaved] = useState<MemoryState>();
  const [notice, setNotice] = useState('');
  const revision = useRef(0);
  async function refreshMemory(change?:object, restore=true) {
    const id = ++revision.current;
    try {
      const data = change ? await post<MemoryState>(memoryUrl, change) : await api<MemoryState>(memoryUrl);
      if (id !== revision.current) return;
      setSaved(data);
      setNotice('');
      if (data.enabled || change) {
        remember(data.turns);
        if (restore) {
          reply(data.turns[0]?.answer ?? '');
          setSources([]);
          setExtras({});
        }
      }
    } catch {
      if (id === revision.current) setNotice('No se pudo actualizar la memoria. Volvé a intentarlo.');
    }
  }
  useEffect(() => {
    // Al cambiar de ámbito se descartan respuesta, fuentes y referencias del anterior.
    remember([]);
    reply('');
    setSources([]);
    setExtras({});
    setAllow(false);
    combine.reset();
    void refreshMemory();
    return () => { revision.current++; };
  }, [scope]);
  async function updateMemory(change:object) {
    setBusy(true);
    try { await refreshMemory(change); } finally { setBusy(false); }
  }
  const [sources, setSources] = useState<WorkspaceRow[]>([]);
  const [allow, setAllow] = useState(false);
  const combine = useCombine();
  const [extras, setExtras] = useState<{ references?: AskReference[]; warnings?: string[]; insights?: AskInsight[]; area?: 'work' | 'personal' | 'all'; feedbackId?: string }>({});
  const [text, setText] = useState('');
  const [answer, reply] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, listen] = useState(false);
  const mic = useRef<Recognition | null>(null);
  const [now, tick] = useState(new Date());
  const w = window as Window & {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  const Speech = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  useEffect(() => {
    const timer = setInterval(() => tick(new Date()), 15000);
    return () => {
      clearInterval(timer);
      mic.current?.abort();
      window.speechSynthesis?.cancel();
    };
  }, []);
  function dictate() {
    if (!Speech) return;
    const r = new Speech();
    mic.current = r;
    r.lang = 'es-AR';
    r.onresult = (e) => setText(e.results[0]?.[0]?.transcript ?? '');
    r.onerror = () => reply('No pude escuchar. Revisá el permiso del micrófono.');
    r.onend = () => listen(false);
    try {
      window.speechSynthesis?.cancel();
      r.start();
      listen(true);
      reply('');
    } catch {
      reply('No se pudo iniciar el micrófono.');
    }
  }
  async function submit(ask: boolean) {
    revision.current++;
    setBusy(true);
    reply('');
    try {
      setSources([]);
      setExtras({});
      if (ask) {
        setAllow(false);
        const askedScope = scope;
        const result = await post<{ answer: string; rows?: WorkspaceRow[]; references?: AskReference[]; warnings?: string[]; insights?: AskInsight[]; feedbackId?: string }>('/ask', {
          question: text,
          previous: history[0] && Date.now() - history[0].at < 600000 ? history[0].question : '',
          area: scope,
          googleAI: allow,
          ...(combine.payload ? { combined: combine.payload } : {}),
        });
        if (askedScope !== scopeRef.current) return;
        reply(result.answer);
        setExtras({ references: result.references, warnings: result.warnings, insights: result.insights, area: askedScope, feedbackId: result.feedbackId });
        if (saved?.enabled) await refreshMemory(undefined,false);
        else remember((old) => [{ question: text, answer: result.answer, at: Date.now() }, ...old].slice(0, 6));
        setText('');
        setSources(result.rows ?? []);
      } else {
        await post('/captures', { text });
        setText('');
        reply('Captura recibida para procesar.');
      }
    } catch (e) {
      reply((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel className="flex min-w-0 flex-col gap-3 text-sm">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-3xl font-semibold tabular-nums">
            {now.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
          </div>
          {now.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })}
        </div>
        {Speech && (
          <button
            type="button"
            className="grid min-h-11 min-w-11 place-items-center rounded-full bg-accent/15 p-3 text-accent transition-colors hover:bg-accent/25"
            aria-label={listening ? 'Cancelar dictado' : 'Dictar'}
            disabled={busy}
            onClick={() => (listening ? mic.current?.abort() : dictate())}
          >
            <Mic className="size-5" aria-hidden />
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        {[
          'Resumen del día',
          'Mails no leídos',
          'Agenda de mañana',
          '¿Cuándo estoy libre hoy?',
          'Correos sin responder esta semana',
        ].map((prompt) => (
          <button type="button" disabled={busy || listening} className="silo-chip" key={prompt} onClick={() => setText(prompt)}>
            {prompt}
          </button>
        ))}
      </div>
      <textarea
        className="input text-[16px] sm:text-sm"
        rows={2}
        maxLength={1000}
        aria-label="Consulta o captura"
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        placeholder={listening ? 'Escuchando…' : '¿Qué mails tengo sin leer? ¿Qué reuniones tengo mañana?'}
      />
      {Speech && (
        <small className="text-fg-3">
          El dictado puede enviar audio al proveedor del navegador. Revisá el texto antes de enviarlo.
        </small>
      )}
      <div className="flex flex-wrap gap-2">
        <CombineControls combine={combine} disabled={busy} />
        <label className="flex min-h-9 w-full cursor-pointer items-start gap-2 text-xs text-fg-3 sm:min-h-0">
          <input type="checkbox" aria-label="Resumir con IA esta vez" className="mt-0.5" disabled={busy} checked={allow} onChange={(e) => setAllow(e.target.checked)} />
          <span>Resumir con IA esta vez. Envía la consulta, el contexto reciente y texto de las fuentes consultadas al proveedor de IA. Esta opción se aplica a Google y a consultas combinadas. Las preguntas solo sobre notas usan IA automáticamente.</span>
        </label>
        {['Preguntar', 'Guardar'].map((label, i) => (
          <Button
            variant={i === 0 ? 'accent' : 'secondary'}
            size="sm"
            key={label}
            disabled={!text.trim() || busy || listening || (i === 0 && combine.invalid)}
            onClick={() => submit(i === 0)}
          >
            {label}
          </Button>
        ))}
      </div>
      {notice && <p role="alert">{notice}</p>}
      {saved?.available && (
        <details className="border-t border-line pt-2">
          <summary className="cursor-pointer text-sm font-medium">
            Memoria · {scope === 'all' ? 'Todo' : scope === 'work' ? 'Trabajo' : 'Personal'} · {saved.enabled ? 'Activa' : 'Desactivada'}
          </summary>
          <fieldset disabled={busy} className="mt-3 flex flex-col gap-3">
            <p className="text-xs text-fg-3">Guardá cifrados los últimos 20 intercambios de este ámbito, incluidas respuestas de Google. El perfil vinculado comparte el historial con Telegram. Las repreguntas usan contexto durante 24 horas.</p>
            <label className="flex min-h-9 cursor-pointer items-center gap-2 sm:min-h-0">
              <input
                type="checkbox"
                aria-label="Guardar conversaciones"
                checked={saved.enabled}
                onChange={e => {
                  const enabled = e.target.checked;
                  if (!enabled && !confirm('¿Desactivar la memoria y borrar el historial guardado de este ámbito?')) return;
                  void updateMemory({ action: 'preferences', enabled, style: saved.style });
                }}
              />
              Guardar conversaciones
            </label>
            {saved.enabled && <>
              <Field label="Estilo de las respuestas con IA">
                <select className="input mt-1" aria-label="Estilo de las respuestas con IA" value={saved.style} onChange={e => void updateMemory({ action: 'preferences', enabled: true, style: e.target.value })}>
                  <option value="normal">Normal</option><option value="brief">Breve</option><option value="detail">Detallado</option>
                </select>
              </Field>
              <Button size="sm" onClick={() => void refreshMemory()}>Actualizar historial</Button>
            </>}
          </fieldset>
        </details>
      )}
      {history.length > 0 && (
        <div className="flex items-start justify-between gap-2">
          <div><strong>{history[0]?.question}</strong>
            {history[0]?.id && <button disabled={busy} className="ml-2 text-xs text-accent" onClick={()=>void updateMemory({action:'forget',id:history[0]?.id})}>Olvidar</button>}
          </div>
          <button
            className="text-xs text-accent"
            onClick={() => {
              if (saved?.enabled) {
                if (confirm('¿Borrar el historial guardado de este ámbito?')) void updateMemory({action:'clear'});
                return;
              }
              remember([]);
              reply('');
              setSources([]);
              setExtras({});
            }}
          >
            Limpiar conversación
          </button>
        </div>
      )}
      {history.length > 1 && (
        <details>
          <summary>Consultas anteriores ({history.length - 1})</summary>
          {history.slice(1).map((h) => (
            <article className="border-t border-line py-3" key={h.id ?? h.at}>
              <strong>{h.question}</strong>
              {h.id && <div className="text-xs text-fg-3">{h.channel === 'telegram' ? 'Telegram' : 'Web'} · {new Date(h.at).toLocaleString('es-AR')}
                <button disabled={busy} className="ml-2 text-accent" onClick={()=>void updateMemory({action:'forget',id:h.id})}>Olvidar</button>
              </div>}
              <Summary text={h.answer} />
            </article>
          ))}
        </details>
      )}
      <div className="max-h-96 overflow-auto break-words" aria-live="polite">
        {busy ? 'Procesando…' : extras.insights?.length ? <AskInsights insights={extras.insights} area={extras.area ?? 'all'} /> : <Summary text={answer} />}
      </div>
      {!busy && answer && <AskExtras references={extras.references} warnings={extras.warnings} />}
      {!busy && answer && extras.feedbackId && <AnswerFeedback key={extras.feedbackId} feedbackId={extras.feedbackId} />}
      {sources.length > 0 && (
        <details>
          <summary className="cursor-pointer text-accent">Ver fuentes y crear tareas</summary>
          <Records rows={sources} />
        </details>
      )}
      {answer && window.speechSynthesis && (
        <Button
          size="sm"
          onClick={() => {
            const s = window.speechSynthesis;
            if (s.speaking) return s.cancel();
            const u = new SpeechSynthesisUtterance(spokenSummary(answer));
            u.lang = 'es-AR';
            s.speak(u);
          }}
        >
          <Volume2 className="inline size-4" aria-hidden /> Leer o detener
        </Button>
      )}
    </Panel>
  );
}

function Permissions({ account }: { account?: Account }) {
  const [selected, setSelected] = useState<Service[]>(account?.services ?? ['calendar', 'gmail', 'drive']);
  return (
    <div className="my-3 flex flex-col gap-2">
      {(Object.keys(names) as Service[]).map(k => (
        <div key={k} className="flex flex-wrap gap-3">
          <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 sm:min-h-0">
            <input
              type="checkbox"
              name="services"
              value={k}
              aria-label={`${names[k]} lectura`}
              checked={selected.includes(k)}
              onChange={e => setSelected(e.target.checked ? [...selected, k] : selected.filter(x => x !== k))}
            />
            {names[k]} · lectura
          </label>
          {selected.includes(k) && k !== 'drive' && (
            <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 sm:min-h-0">
              <input
                type="checkbox"
                name={k + 'Write'}
                aria-label={k === 'calendar' ? 'Crear y editar eventos' : 'Guardar borradores'}
                defaultChecked={account?.[k === 'calendar' ? 'calendarWrite' : 'gmailWrite']}
              />
              {k === 'calendar' ? 'Crear y editar eventos' : 'Guardar borradores'}
            </label>
          )}
        </div>
      ))}
      <small>El permiso de borradores también permite enviar correos en Google. Silo solo guarda borradores.</small>
      <Button type="submit" size="sm" variant="primary" disabled={!selected.length}>{account ? 'Reconectar con estos permisos' : 'Conectar con Google'}</Button>
    </div>
  );
}

function permissions(form: FormData) {
  return { services: form.getAll('services'), calendarWrite: form.has('calendarWrite'), gmailWrite: form.has('gmailWrite') };
}

function GoogleStatus({ account }: { account: Account }) {
  type Status = { service: Service; read: boolean | null; write: boolean | null };
  const { data, error, loading, reload } = useAsync(
    () => post<{ services: Status[] }>('/google/check', { id: account.id }), [account.id],
  );
  return (
    <div aria-live="polite" className="flex flex-col gap-1">
      {loading ? 'Comprobando autorización…' : error ? error.message : data?.services.map(({ service, read, write }) => (
        <div key={service}>{names[service]} · {read === null ? 'Sin verificar' : !read ? 'Reconectar' : write ? 'Lectura y escritura' : 'Lectura'}</div>
      ))}
      {!account.services.length && 'Elegí servicios para volver a conectar esta cuenta.'}
      <Button type="button" size="sm" disabled={loading} onClick={() => reload()}>Comprobar permisos</Button>
    </div>
  );
}

export function Google() {
  const { scope } = useApp();
  const [version, reload] = useState(0);
  const { data, error } = useAsync(() => api<{ enabled: boolean; accounts: Account[] }>('/google/accounts'), [version]);
  const [id, select] = useState('');
  const [service, change] = useState<Service>('calendar');
  const [query, search] = useState('');
  const [rows, show] = useState<Row[] | null>(null);
  const [message, status] = useState('');
  const [busy, lock] = useState(false);
  const accounts = data?.accounts.filter((a) => scope === 'all' || scope === a.scope) ?? [];
  const account = accounts.find((a) => a.id === id) ?? accounts[0];
  const current = account?.services.includes(service) ? service : account?.services[0];
  async function run(action: () => Promise<void>) {
    lock(true);
    status('');
    show(null);
    try {
      await action();
    } catch (e) {
      status((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <Panel className="flex min-w-0 flex-col gap-3 text-sm">
      <BriefOptions />
      <h2 className="text-base font-semibold">Google Workspace</h2>
      {error?.message}
      {data && !data.enabled && <p>Conexión pendiente de configuración en el servidor.</p>}
      {account && (
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-2">
          <select
            className="input"
            aria-label="Cuenta Google"
            value={account.id}
            onChange={(e) => {
              select(e.target.value);
              show(null);
              search('');
            }}
          >
            {accounts.map((a) => (
              <option value={a.id} key={a.id}>
                {a.email} · {a.scope === 'work' ? 'Trabajo' : 'Personal'}
              </option>
            ))}
          </select>
          <GoogleStatus key={account.id} account={account} />
          <details key={'renew-' + account.id}>
            <summary className="cursor-pointer text-accent">Permisos y reconexión</summary>
            <form onSubmit={e => {
              e.preventDefault();
              const choices = permissions(new FormData(e.currentTarget));
              void run(async () => {
                const { url } = await post<{ url: string }>('/google/renew', { id: account.id, ...choices });
                location.assign(url);
              });
            }}>
              <Permissions account={account} />
            </form>
          </details>
          {(account.calendarWrite || account.gmailWrite) && <CreateGoogle key={account.id} account={account} />}

          <div className="flex flex-wrap gap-2">
            {account.services.map((k) => (
              <Pill
                key={k}
                active={current === k}
                onClick={() => {
                  change(k);
                  show(null);
                  search('');
                }}
              >
                {names[k]}
              </Pill>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () =>
                show(
                  (await post<{ rows: Row[] }>('/google/list', { id: account.id, scope: account.scope, email: account.email, service: current, q: query })).rows,
                ),
              );
            }}
          >
            <input
              className="input min-w-0 text-[16px] sm:text-sm"
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder="Filtro opcional"
              aria-label="Buscar en Google"
            />
            <Button type="submit" size="sm" variant="primary" disabled={!current}>Consultar</Button>
          </form>
          <div className="max-h-64 overflow-auto">
            {rows?.map((r, i) => (
              <div className="border-b border-line py-2 break-words" key={i}>
                {r.date && (
                  <div className="text-xs text-fg-3">
                    {r.date.length === 10 ? r.date : new Date(r.date).toLocaleString('es-AR')}
                  </div>
                )}
                {r.url?.startsWith('https://') ? (
                  <a className="text-accent" href={r.url} target="_blank" rel="noreferrer">
                    {r.title}
                  </a>
                ) : (
                  r.title
                )}
              </div>
            ))}
            {rows?.length === 0 && 'Sin resultados'}
          </div>
          <Button
            size="sm"
            variant="danger"
            className="self-start"
            onClick={() => {
              if (
                confirm(
                  '¿Quitar ' + account.email + ' de Silo? Para revocar el acceso también eliminá el permiso en Google.',
                )
              )
                void run(async () => {
                  await post('/google/disconnect', { id: account.id });
                  select('');
                  reload((v) => v + 1);
                });
            }}
          >
            Desconectar cuenta
          </Button>
        </fieldset>
      )}
      {data?.enabled && (
        <details>
          <summary className="cursor-pointer text-accent">Agregar cuenta</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              void run(async () => {
                location.assign(
                  (
                    await post<{ url: string }>('/google/connect', {
                      scope: form.get('scope'),
                      ...permissions(form),
                    })
                  ).url,
                );
              });
            }}
          >
            <select
              name="scope"
              className="input my-2"
              aria-label="Ámbito de Google"
              defaultValue={scope === 'work' ? 'work' : 'personal'}
            >
              <option value="personal">Personal</option>
              <option value="work">Trabajo</option>
            </select>
            <Permissions />
          </form>
        </details>
      )}
      <div aria-live="polite">{busy ? 'Consultando…' : message}</div>
    </Panel>
  );
}

export function Station() {
  return (
    <>
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <Button
          size="sm"
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void document.documentElement.requestFullscreen?.();
          }}
        >
          Pantalla completa
        </Button>
        <Button
          size="sm"
          onClick={() => window.dispatchEvent(new Event('silo:google-settings'))}
        >
          Conexiones y automatizaciones
        </Button>
      </div>
      <BriefFeed />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Voice />
        <WorkspacePanel />
      </div>
    </>
  );
}

type WorkspaceRow = Row & {
  service: Service;
  account: string;
  accountId: string;
  scope: 'work' | 'personal';
  sender?: string;
  snippet?: string;
  messageId?: string;
  important?: boolean;
  editable?: boolean;
  eventId?: string;
  etag?: string;
  end?: string;
};
function Records({ rows }: { rows: WorkspaceRow[] }) {
  const { bump, projects } = useApp();
  const [project, link] = useState('');
  const [created, mark] = useState<string[]>([]);
  const [saving, lock] = useState(false);
  const [error, report] = useState('');
  async function task(r: WorkspaceRow, key: string) {
    if (project && !projects.some((p) => p.id === project && p.scope === r.scope)) {
      report('Elegí un proyecto del mismo ámbito.');
      return;
    }
    const title = prompt(
      'Nueva tarea en ' + (r.scope === 'work' ? 'Trabajo' : 'Personal') + '. Editá el título y aceptá para guardarla.',
      r.title.slice(0, 200),
    )?.trim();
    if (!title) return;
    lock(true);
    report('');
    try {
      await post('/items', {
        title,
        scope: r.scope,
        kind: 'task',
        ...(projects.some((p) => p.id === project && p.scope === r.scope) ? { project_id: project } : {}),
        ...(r.service === 'calendar' && r.date?.includes('T') && Date.parse(r.date) > Date.now()
          ? { due_at: r.date, remind_at: null }
          : {}),
        ...(r.url?.startsWith('https://') ? { body_md: r.url } : {}),
      });
      mark((old) => [...old, key]);
      bump();
    } catch (e) {
      report((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <div className="max-h-80 overflow-y-auto text-sm">
      {error}
      {rows.length > 0 && projects.length > 0 && (
        <select
          className="input mb-2"
          value={project}
          aria-label="Proyecto para nuevas tareas"
          onChange={(e) => link(e.target.value)}
        >
          <option value="">Crear tareas sin proyecto</option>
          {projects
            .filter((p) => rows.some((r) => r.scope === p.scope))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.scope === 'work' ? 'Trabajo' : 'Personal'}
              </option>
            ))}
        </select>
      )}
      {rows.map((r, i) => {
        const key = r.account + (r.url ?? r.title) + i;
        return (
          <article key={key} className="border-t border-line py-3 break-words">
            <div className="text-xs text-fg-3">
              {r.important ? '★ Importante · ' : ''}
              {names[r.service]} · {r.account}
            </div>
            {r.date && (
              <div className="text-xs font-medium text-accent">
                {r.date.length === 10
                  ? r.date
                  : new Date(r.date).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}
              </div>
            )}
            {r.url?.startsWith('https://') ? (
              <a className="font-medium hover:underline" target="_blank" rel="noreferrer" href={r.url}>
                {r.title}
              </a>
            ) : (
              r.title
            )}
            {r.messageId && <ReplyDraft row={r} />}
            {r.editable && <EditMeeting row={r} />}
            {r.sender && <p className="text-xs text-fg-3">{r.sender}</p>}
            {r.snippet && <p className="line-clamp-3 text-fg-2">{r.snippet}</p>}
            {r.service !== 'drive' && (
              <button
                className="mt-1 text-xs text-accent"
                disabled={saving || created.includes(key)}
                onClick={() => task(r, key)}
              >
                {created.includes(key) ? 'Tarea creada' : '＋ Crear tarea en Silo'}
              </button>
            )}
          </article>
        );
      })}
    </div>
  );
}
export function WorkspacePanel({ term }: { term?: string }) {
  const { scope } = useApp();
  const [service, select] = useState<Service>('calendar');
  const [open, show] = useState(false);
  const [explore, setExplore] = useState(false);
  const [important, filterImportant] = useState(false);
  const search = term !== undefined;
  return (
    <Panel className="flex min-w-0 flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{search ? 'Resultados de Google' : 'Próximos eventos y pendientes'}</strong>
        {search ? (
          <Button size="sm" onClick={() => show(!open)}>
            {open ? 'Ocultar' : 'Buscar también en Google'}
          </Button>
        ) : (
          <button
            type="button"
            className="text-xs text-accent"
            onClick={() => window.dispatchEvent(new Event('silo:google-settings'))}
          >
            Configurar
          </button>
        )}
      </div>
      {!search && (
        <div className="flex flex-wrap gap-2">
          {(['calendar', 'gmail', 'drive'] as Service[]).map((k) => (
            <Pill
              key={k}
              active={k === service}
              onClick={() => { setExplore(false); select(k); }}
            >
              {k === 'gmail' ? 'Sin leer' : names[k]}
            </Pill>
          ))}
        </div>
      )}
      {!search && (
        <Button type="button" size="sm" onClick={() => setExplore(!explore)} aria-expanded={explore}>
          {explore ? 'Volver a la vista rápida' : 'Explorar Gmail'}
        </Button>
      )}
      {!search && explore && <MailExplorer key={scope} />}
      {!search && !explore && service === 'gmail' && (
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-xs sm:min-h-0">
          <input type="checkbox" aria-label="Solo importantes según Gmail" checked={important} onChange={(e) => filterImportant(e.target.checked)} />
          Solo importantes según Gmail
        </label>
      )}
      {(!search ? !explore : open) && (
        <Feed
          key={scope + service + term}
          service={search ? 'search' : service}
          q={term ?? (service === 'gmail' ? 'is:unread in:inbox' + (important ? ' is:important' : '') : '')}
        />
      )}
    </Panel>
  );
}
function Feed({ service, q }: { service: string; q: string }) {
  const { scope } = useApp();
  const { data, error, loading, reload } = useAsync(
    () => post<{ rows: WorkspaceRow[]; warnings: string[] }>('/workspace', { area: scope, service, q }),
    [scope, service, q],
  );
  useEffect(() => {
    if (service !== 'calendar') return;
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, 900000);
    return () => clearInterval(timer);
  }, [service, reload]);
  return (
    <>
      <div className="flex justify-between text-xs text-fg-3">
        <span>
          {loading
            ? 'Consultando…'
            : (error?.message ?? (data?.rows.length ? data.rows.length + ' resultados' : 'Sin resultados'))}
        </span>
        <button disabled={loading} onClick={reload}>
          Actualizar
        </button>
      </div>
      {data?.warnings.map((w) => (
        <p key={w} className="text-xs text-warn">
          {w}
        </p>
      ))}
      {data && <Records rows={data.rows} />}
    </>
  );
}

function CreateGoogle({ account }: { account: Account }) {
  const [action, select] = useState(account.calendarWrite ? 'event' : 'draft');
  const [busy, lock] = useState(false);
  const [message, report] = useState('');
  return (
    <details>
      <summary className="cursor-pointer text-accent">Crear en Google</summary>
      <form
        className="mt-2 flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const fields = new FormData(form);
          const title = String(fields.get('title'));
          const start = fields.get('start');
          if (!confirm('¿Crear «' + title + '» en ' + account.email + '?')) return;
          lock(true);
          report('');
          try {
            await post('/google/create', {
              id: account.id, scope: account.scope, email: account.email,
              action,
              title,
              body: fields.get('body'),
              confirm: true,
              ...(start ? { start: new Date(String(start)).toISOString() } : {}),
            });
            form.reset();
            report(action === 'draft' ? 'Borrador guardado sin enviar.' : 'Guardado en Google.');
          } catch (e) {
            report((e as Error).message);
          } finally {
            lock(false);
          }
        }}
      >
        <select
          className="input"
          value={action}
          aria-label="Tipo"
          onChange={(e) => {
            select(e.target.value);
            report('');
          }}
        >
          {account.calendarWrite && <option value="event">Evento de una hora</option>}
          {account.gmailWrite && <option value="draft">Borrador sin enviar</option>}
        </select>
        <input className="input text-[16px] sm:text-sm" name="title" aria-label="Título o asunto" required maxLength={200} placeholder="Título o asunto" />
        {action === 'event' && (
          <Field label="Inicio (hora de este dispositivo)">
            <input required type="datetime-local" name="start" aria-label="Inicio (hora de este dispositivo)" className="input" />
          </Field>
        )}
        <textarea className="input text-[16px] sm:text-sm" name="body" aria-label="Contenido" maxLength={8000} placeholder="Contenido" />
        <Button type="submit" size="sm" variant="primary" disabled={busy}>
          Crear en {account.email}
        </Button>
        <p aria-live="polite">{message}</p>
      </form>
    </details>
  );
}

type Brief = {
  prefs?: { times?: string[]; area?: string; weekdays?: boolean; exclude?: boolean; before?: boolean; channel?: string };
  feed?: { at: string; text: string }[];
};
function BriefOptions() {
  const { data, error } = useAsync(() => api<Brief>('/briefs'), []);
  const [status, set] = useState('');
  const p = data?.prefs;
  if (!data || !p) {
    return error || data ? <p className="text-sm text-fg-3">Automatizaciones no disponibles para este perfil.</p> : null;
  }
  const times = Array.isArray(p.times) ? p.times : [];
  return (
    <details className="rounded-xl border border-line p-3">
      <summary className="cursor-pointer font-semibold">Automatizaciones y correo</summary>
      <form
        className="mt-3 flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          try {
            await post('/briefs', {
              times: [...new Set(f.getAll('time').filter(Boolean))],
              area: f.get('area'),
              channel: f.get('channel'),
              weekdays: f.has('weekdays'),
              exclude: f.has('exclude'),
              before: f.has('before'),
            });
            set('Preferencias guardadas.');
          } catch (e) {
            set((e as Error).message);
          }
        }}
      >
        <p>
          Resúmenes de agenda, pendientes y correo sin leer. Dejá los horarios vacíos para desactivar los envíos. Se
          respeta el horario de silencio del servidor.
        </p>
        <div className="grid grid-cols-2 gap-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <input
              className="input"
              aria-label={'Horario ' + (i + 1)}
              type="time"
              name="time"
              key={i}
              defaultValue={times[i] ?? ''}
            />
          ))}
        </div>
        <select className="input" name="channel" defaultValue={p.channel ?? 'web'} aria-label="Destino">
          <option value="web">Solo en Hoy</option>
          <option value="telegram">Telegram privado</option>
          <option value="both">Hoy y Telegram</option>
        </select>
        <select className="input" name="area" defaultValue={p.area ?? 'all'} aria-label="Ámbito de automatizaciones">
          <option value="all">Todas las cuentas</option>
          <option value="personal">Personal</option>
          <option value="work">Trabajo</option>
        </select>
        <label className="flex min-h-9 cursor-pointer items-center gap-2 sm:min-h-0">
          <input type="checkbox" name="weekdays" aria-label="Solo lunes a viernes" defaultChecked={Boolean(p.weekdays)} /> Solo lunes a viernes
        </label>
        <label className="flex min-h-9 cursor-pointer items-center gap-2 sm:min-h-0">
          <input type="checkbox" name="before" aria-label="Avisar 10 a 15 minutos antes de reuniones" defaultChecked={Boolean(p.before)} /> Avisar 10 a 15 minutos antes de reuniones
        </label>
        <label className="flex min-h-9 cursor-pointer items-start gap-2 sm:min-h-0">
          <input type="checkbox" name="exclude" aria-label="Filtrar promociones, redes y listas tipo newsletter" defaultChecked={Boolean(p.exclude)} /> Filtrar promociones, redes y listas tipo
          newsletter en consultas y resúmenes
        </label>
        <Button type="submit" size="sm" variant="primary">Guardar preferencias</Button>
        <p role="status">{status}</p>
      </form>
    </details>
  );
}
function BriefFeed() {
  const { scope } = useApp();
  const { data, reload } = useAsync(() => api<Brief>('/briefs?area=' + scope), [scope]);
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) reload();
    }, 60000);
    return () => clearInterval(t);
  }, [reload]);
  if (!Array.isArray(data?.feed) || !data.feed.length) return null;
  return (
    <Panel className="flex min-w-0 flex-col gap-3 text-sm">
      <strong>Últimos avisos</strong>
      {data.feed.map((entry) => (
        <details key={entry.at + entry.text.slice(0, 40)}>
          <summary className="cursor-pointer">
            {new Date(entry.at).toLocaleString('es-AR')} ·{' '}
            {entry.text.split('\n')[0]?.replaceAll('**', '').slice(0, 80)}
          </summary>
          <Summary text={entry.text} />
        </details>
      ))}
    </Panel>
  );
}
function EditMeeting({ row }: { row: WorkspaceRow }) {
  const [message, set] = useState('');
  const [busy, lock] = useState(false);
  const date = new Date(row.date!);
  return (
    <details>
      <summary className="cursor-pointer text-xs text-accent">Editar evento</summary>
      <form
        className="grid gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          if (!confirm('¿Actualizar este evento en ' + row.account + '?')) return;
          lock(true);
          try {
            await post('/google/create', {
              id: row.accountId, scope: row.scope, email: row.account,
              action: 'event',
              eventId: row.eventId,
              etag: row.etag,
              title: f.get('title'),
              start: new Date(String(f.get('start'))).toISOString(),
              minutes: Number(f.get('minutes')),
              confirm: true,
            });
            set('Evento actualizado. Actualizá la agenda para ver el cambio.');
          } catch {
            set('No se pudo actualizar. Volvé a consultar la agenda.');
          } finally {
            lock(false);
          }
        }}
      >
        <input required name="title" className="input" defaultValue={row.title} aria-label="Nombre del evento" />
        <input
          required
          name="start"
          type="datetime-local"
          className="input"
          defaultValue={new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)}
          aria-label="Inicio"
        />
        <Field label="Duración en minutos">
          <input
            required
            name="minutes"
            type="number"
            min="5"
            max="1440"
            aria-label="Duración en minutos"
            className="input"
            defaultValue={(Date.parse(row.end!) - +date) / 60000}
          />
        </Field>
        <Button type="submit" size="sm" variant="primary" disabled={busy}>
          Guardar en Calendar
        </Button>
        {message}
      </form>
    </details>
  );
}

function ReplyDraft({ row }: { row: WorkspaceRow }) {
  const [draft, change] = useState<{ id: string; title: string; body: string; write: boolean }>();
  const [busy, lock] = useState(false);
  const [status, report] = useState('');
  async function generate() {
    if (!confirm('¿Enviar el asunto y texto disponible del correo al proveedor de IA para preparar una respuesta?'))
      return;
    lock(true);
    report('');
    try {
      change(
        await post<NonNullable<typeof draft>>('/prepare-draft', {
          account: row.account, accountId: row.accountId, scope: row.scope,
          messageId: row.messageId,
          consent: true,
        }),
      );
    } catch (e) {
      report((e as Error).message);
    } finally {
      lock(false);
    }
  }
  async function save() {
    if (!draft || !confirm('¿Guardar un borrador sin destinatario en ' + row.account + '?')) return;
    lock(true);
    try {
      await post('/google/create', {
        id: draft.id, scope: row.scope, email: row.account,
        title: draft.title.slice(0, 200),
        body: draft.body,
        action: 'draft',
        confirm: true,
      });
      change(undefined);
      report('Borrador guardado en Gmail. No se envió.');
    } catch (e) {
      report((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <div className="my-1">
      {!draft ? (
        <button className="text-xs text-accent" disabled={busy} onClick={generate}>
          {busy ? 'Preparando…' : 'Preparar respuesta con IA'}
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          <textarea
            className="input text-[16px] sm:text-sm"
            aria-label="Borrador"
            rows={6}
            value={draft.body}
            onChange={(e) => change({ ...draft, body: e.target.value })}
          />
          <Button
            size="sm"
            onClick={() =>
              navigator.clipboard
                .writeText(draft.body)
                .then(() => report('Copiado.'))
                .catch(() => report('Seleccioná el texto para copiarlo.'))
            }
          >
            Copiar
          </Button>
          {draft.write ? (
            <Button size="sm" variant="primary" disabled={busy} onClick={save}>
              Guardar borrador en Gmail
            </Button>
          ) : (
            <small>Para guardar en Gmail, autorizá escritura en Configuración.</small>
          )}
          <Button size="sm" variant="ghost" onClick={() => change(undefined)}>Cerrar</Button>
        </div>
      )}
      <span role="status">{status}</span>
    </div>
  );
}
