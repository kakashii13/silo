// Explorador de Gmail de solo lectura: búsqueda histórica paginada con filtros, pendientes de
// respuesta (estimados) y conversaciones completas bajo demanda. Nada se guarda en el navegador.
import { useEffect, useState } from 'react';
import { ExternalLink, Mail, Paperclip, Search } from 'lucide-react';
import { api } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { Badge, Button, Empty, ErrorBox, Field, Loading } from './ui';

type Account = { id: string; email: string; scope: 'work' | 'personal'; services: string[] };
type Label = { id: string; name: string; system: boolean };
type Pending = { state: 'answered' | 'likely' | 'unlikely'; reason: string };
type Row = {
  threadId: string;
  title: string;
  sender?: string;
  date?: string;
  snippet: string;
  messages: number;
  labelIds: string[];
  unread: boolean;
  important: boolean;
  attachment: boolean | null;
  pending: Pending;
  url: string;
};
type Page = { rows: Row[]; nextPageToken?: string; estimate?: number; warnings: string[]; note: string };
type Message = {
  id: string;
  from?: string;
  to?: string;
  cc?: string;
  date?: string;
  sent: boolean;
  text: string;
  truncated: boolean;
  reason?: string;
  attachments: { name: string; mimeType?: string; size?: number }[];
  url: string;
};
type Thread = { threadId: string; title: string; url: string; messages: Message[]; omitted: number; truncated: boolean; pending: Pending; note: string };
type Filters = { q: string; from: string; after: string; before: string; labelId: string; attachments: boolean; unread: boolean; pending: boolean };

const empty: Filters = { q: '', from: '', after: '', before: '', labelId: '', attachments: false, unread: false, pending: false };
const post = <T,>(path: string, body: unknown) => api<T>(path, { method: 'POST', body });
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('es-AR', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const pendingLabel = { answered: 'Respondido', likely: 'Probablemente pendiente', unlikely: 'Quizá no requiere respuesta' } as const;
const pendingTone = { answered: 'ok', likely: 'warn', unlikely: 'neutral' } as const;
const kb = (n?: number) => (n ? (n < 1024 * 1024 ? Math.ceil(n / 1024) + ' KB' : (n / 1024 / 1024).toFixed(1) + ' MB') : '');

function Conversation({ account, threadId }: { account: Account; threadId: string }) {
  const { data, error, loading } = useAsync(
    () => post<Thread>('/google/mail-thread', { id: account.id, scope: account.scope, email: account.email, threadId }),
    [account.id, threadId],
  );
  if (loading && !data) return <Loading label="Abriendo conversación…" />;
  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return null;
  return (
    <div className="flex flex-col gap-3 border-l-2 border-line pl-3">
      <p className="text-[0.78rem] text-fg-3">
        <Badge tone={pendingTone[data.pending.state]} title={data.note}>{pendingLabel[data.pending.state]}</Badge>{' '}
        {data.pending.reason} <span title={data.note}>(estimación)</span>
      </p>
      {data.omitted > 0 && <Badge tone="warn">Recortado: se omiten {data.omitted} mensajes antiguos</Badge>}
      {data.messages.map((m) => (
        <article key={m.id} className="flex flex-col gap-1">
          <header className="flex flex-wrap items-center gap-2 text-[0.8rem] text-fg-2">
            <strong className="text-fg">{m.sent ? 'Vos' : m.from ?? 'Remitente desconocido'}</strong>
            <span>{when(m.date)}</span>
            {m.truncated && <Badge tone="warn" title={m.reason ?? 'El cuerpo supera el límite mostrado'}>Recortado</Badge>}
            <a className="ml-auto inline-flex items-center gap-1 hover:text-accent" href={m.url} target="_blank" rel="noreferrer noopener">
              Original <ExternalLink className="size-3" aria-hidden />
            </a>
          </header>
          {(m.to || m.cc) && (
            <p className="text-[0.75rem] text-fg-3">
              {m.to && <>Para: {m.to}</>} {m.cc && <>· CC: {m.cc}</>}
            </p>
          )}
          <p className="whitespace-pre-wrap break-words text-sm">{m.text || '(Sin texto)'}</p>
          {m.reason && <p className="text-[0.75rem] text-fg-3">{m.reason}</p>}
          {m.attachments.length > 0 && (
            <ul className="flex flex-wrap gap-2 text-[0.75rem] text-fg-2">
              {m.attachments.map((a, i) => (
                <li key={i} className="inline-flex items-center gap-1">
                  <Paperclip className="size-3" aria-hidden /> {a.name} {kb(a.size)}
                </li>
              ))}
            </ul>
          )}
        </article>
      ))}
    </div>
  );
}

export function MailExplorer() {
  const { scope } = useApp();
  const { data, error } = useAsync(() => api<{ enabled: boolean; accounts: Account[] }>('/google/accounts'), []);
  const accounts = (data?.accounts ?? []).filter((a) => a.services.includes('gmail') && (scope === 'all' || a.scope === scope));
  const [id, select] = useState('');
  const account = accounts.find((a) => a.id === id) ?? accounts[0];
  const [filters, setFilters] = useState<Filters>(empty);
  const [labels, setLabels] = useState<Label[]>([]);
  const [page, setPage] = useState<Page | null>(null);
  const [applied, setApplied] = useState<Filters | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const who = account && { id: account.id, scope: account.scope, email: account.email };

  // Al cambiar de cuenta se descarta todo lo consultado: nada queda de otra cuenta en pantalla.
  useEffect(() => {
    setPage(null);
    setApplied(null);
    setOpen(null);
    setLabels([]);
    setMessage('');
    setFilters(empty);
    if (!who) return;
    let alive = true;
    post<{ labels: Label[] }>('/google/mail-labels', who)
      .then((r) => alive && setLabels(r.labels))
      .catch(() => alive && setLabels([]));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account?.id]);

  async function run(f: Filters, token?: string) {
    if (!who) return;
    setBusy(true);
    setMessage('');
    try {
      const next = await post<Page>('/google/mail-search', {
        ...who,
        q: f.q,
        from: f.from,
        ...(f.after ? { after: f.after } : {}),
        ...(f.before ? { before: f.before } : {}),
        ...(f.labelId ? { labelId: f.labelId } : {}),
        attachments: f.attachments,
        unread: f.unread,
        pending: f.pending,
        ...(token ? { pageToken: token } : {}),
      });
      setApplied(f);
      setPage((prev) => (token && prev ? { ...next, rows: [...prev.rows, ...next.rows] } : next));
      if (!token) setOpen(null);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return <Loading />;
  if (!data.enabled || !account)
    return (
      <Empty icon={Mail} title="Sin Gmail vinculado">
        Vinculá una cuenta con Gmail en Configuración para buscar correos en este ámbito.
      </Empty>
    );
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const labelName = new Map(labels.map((l) => [l.id, l.name]));

  return (
    <section className="flex min-w-0 flex-col gap-3 text-sm" aria-label="Explorador de correo">
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(filters);
        }}
      >
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-2">
          {accounts.length > 1 && (
            <select className="input" aria-label="Cuenta de Gmail" value={account.id} onChange={(e) => select(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.email} · {a.scope === 'work' ? 'Trabajo' : 'Personal'}
                </option>
              ))}
            </select>
          )}
          <input className="input" type="search" placeholder="Buscar en todo el correo (admite operadores de Gmail)" aria-label="Buscar correo" maxLength={200} value={filters.q} onChange={(e) => set('q', e.target.value)} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Remitente">
              <input className="input" maxLength={120} placeholder="nombre o correo" value={filters.from} onChange={(e) => set('from', e.target.value)} />
            </Field>
            <Field label="Desde">
              <input className="input" type="date" value={filters.after} onChange={(e) => set('after', e.target.value)} />
            </Field>
            <Field label="Hasta (exclusive)">
              <input className="input" type="date" value={filters.before} onChange={(e) => set('before', e.target.value)} />
            </Field>
            <Field label="Etiqueta">
              <select className="input" value={filters.labelId} onChange={(e) => set('labelId', e.target.value)}>
                <option value="">Todas</option>
                {labels.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[0.82rem]">
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={filters.attachments} onChange={(e) => set('attachments', e.target.checked)} /> Con adjuntos
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={filters.unread} onChange={(e) => set('unread', e.target.checked)} /> No leídos
            </label>
            <label className="inline-flex items-center gap-1.5" title="Estimación: no ve respuestas por otra cuenta, hilo o canal">
              <input type="checkbox" checked={filters.pending} onChange={(e) => set('pending', e.target.checked)} /> Pendientes de respuesta (estimado)
            </label>
            <Button type="submit" variant="primary" size="sm" icon={Search} loading={busy && !page} className="ml-auto">Buscar</Button>
            <Button size="sm" variant="ghost" onClick={() => { setFilters(empty); setPage(null); setApplied(null); setOpen(null); }}>Limpiar</Button>
          </div>
        </fieldset>
      </form>
      {message && <ErrorBox>{message}</ErrorBox>}
      {page && (
        <>
          <p className="text-[0.75rem] text-fg-3">
            {page.rows.length} conversaciones{page.estimate ? ` · ~${page.estimate} coincidencias estimadas por Gmail` : ''}. Solo lectura; nada se guarda en Silo.
          </p>
          {page.warnings.map((w) => (
            <p key={w} className="text-[0.78rem] text-warn" role="status">{w}</p>
          ))}
          {applied?.pending && <p className="text-[0.75rem] text-fg-3">{page.note}</p>}
          {page.rows.length === 0 ? (
            <Empty icon={Mail} title="Sin resultados">Probá con otros filtros o un rango de fechas más amplio.</Empty>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {page.rows.map((r) => (
                <li key={r.threadId} className="flex flex-col gap-1.5 py-2.5">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className={r.unread ? 'font-semibold' : 'font-medium'}>{r.title}</span>
                    {r.messages > 1 && <span className="text-[0.75rem] text-fg-3">({r.messages})</span>}
                    <span className="ml-auto text-[0.75rem] text-fg-3">{when(r.date)}</span>
                  </div>
                  {r.sender && <span className="text-[0.8rem] text-fg-2">{r.sender}</span>}
                  <p className="line-clamp-2 text-[0.82rem] text-fg-2">{r.snippet}</p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {r.unread && <Badge tone="accent">No leído</Badge>}
                    {r.important && <Badge>Importante</Badge>}
                    {r.attachment && <Badge icon={Paperclip} title={applied?.attachments ? undefined : 'Indicio por formato del mensaje'}>Adjuntos</Badge>}
                    <Badge tone={pendingTone[r.pending.state]} title={r.pending.reason + ' ' + page.note}>
                      {pendingLabel[r.pending.state]}
                    </Badge>
                    {r.labelIds.filter((l) => labelName.has(l) && !['UNREAD', 'IMPORTANT'].includes(l)).slice(0, 4).map((l) => (
                      <Badge key={l}>{labelName.get(l)}</Badge>
                    ))}
                    <span className="ml-auto inline-flex gap-1">
                      <Button size="sm" variant="ghost" aria-expanded={open === r.threadId} onClick={() => setOpen(open === r.threadId ? null : r.threadId)}>
                        {open === r.threadId ? 'Cerrar' : 'Ver conversación'}
                      </Button>
                      <a className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[0.82rem] text-fg-2 hover:bg-hover hover:text-fg" href={r.url} target="_blank" rel="noreferrer noopener">
                        Abrir en Gmail <ExternalLink className="size-3" aria-hidden />
                      </a>
                    </span>
                  </div>
                  {open === r.threadId && <Conversation account={account} threadId={r.threadId} />}
                </li>
              ))}
            </ul>
          )}
          {page.nextPageToken && applied && (
            <Button size="sm" loading={busy} onClick={() => void run(applied, page.nextPageToken)}>Más resultados</Button>
          )}
        </>
      )}
    </section>
  );
}
