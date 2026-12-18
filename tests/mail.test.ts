import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { FakeStore } from './helpers/fakes.js';
import { googleList, googleOwner, googleRoutes, vault, type Account } from '../src/http/google.js';
import { bodyText, mailQuery, pendingState, readThread, searchInput, searchMail } from '../src/http/mail.js';

const key = Buffer.alloc(32, 7);
const identity = { method: 'cloudflare', email: 'owner@example.test' } as const;
const owner = googleOwner(identity);
const b64 = (s: string) => Buffer.from(s).toString('base64url');
const h = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ name, value }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('arma consultas saneadas con remitente, fechas, adjuntos y no leídos', () => {
  const q = mailQuery(searchInput.parse({ q: 'factura', from: 'ana"(x)', after: '2024-01-01', before: '2024-02-01', attachments: true, unread: true }));
  expect(q).toBe('factura from:"ana x" after:2024/01/01 before:2024/02/01 has:attachment is:unread');
  expect(searchInput.safeParse({ after: '2024-02-01', before: '2024-01-01' }).success).toBe(false);
  expect(searchInput.safeParse({ labelId: 'a b' }).success).toBe(false);
  expect(searchInput.safeParse({ limit: 100 }).success).toBe(false);
});

it('estima pendientes de respuesta con razón explícita', () => {
  const msg = (labels: string[], at: number, from = 'Ana <ana@x.test>', extra: Record<string, string> = {}) =>
    ({ id: String(at), labelIds: labels, internalDate: String(at), payload: { headers: h({ From: from, ...extra }) } });
  expect(pendingState([msg(['INBOX'], 1), msg(['SENT'], 2)]).state).toBe('answered');
  expect(pendingState([msg(['SENT'], 1), msg(['INBOX'], 2)])).toMatchObject({ state: 'likely', reason: expect.stringContaining('después') });
  expect(pendingState([msg(['INBOX'], 1, 'no-reply@x.test')]).state).toBe('unlikely');
  expect(pendingState([msg(['INBOX'], 1, 'a@x.test', { 'List-Unsubscribe': '<x>' })]).state).toBe('unlikely');
  expect(pendingState([msg(['INBOX'], 1), msg(['DRAFT'], 2)]).reason).toContain('borrador');
});

it('marca el recorte de cuerpos largos o no incluidos', () => {
  expect(bodyText({ mimeType: 'text/plain', body: { data: b64('hola') } })).toEqual({ text: 'hola', truncated: false });
  expect(bodyText({ mimeType: 'text/plain', body: { data: b64('x'.repeat(9000)) } }).truncated).toBe(true);
  expect(bodyText({ mimeType: 'multipart/mixed', parts: [{ mimeType: 'text/html', body: { attachmentId: 'a' } }] }).truncated).toBe(true);
});

it('busca hilos paginados, filtra pendientes y avisa', async () => {
  const get = vi.fn(async (url: string) => {
    if (url.includes('/threads?'))
      return { threads: [{ id: 't1' }, { id: 't2' }], nextPageToken: 'n2', resultSizeEstimate: 40 };
    const id = url.match(/threads\/(\w+)/)![1];
    return {
      id,
      snippet: 'hola',
      messages:
        id === 't1'
          ? [{ id: 'm1', labelIds: ['INBOX', 'UNREAD', 'Label_1'], internalDate: '1000', payload: { headers: h({ Subject: 'Turno', From: 'Ana <a@x.test>', 'Content-Type': 'multipart/mixed; b=1' }) } }]
          : [
              { id: 'm2', labelIds: ['INBOX'], internalDate: '1000', payload: { headers: h({ Subject: 'Ok', From: 'b@x.test' }) } },
              { id: 'm3', labelIds: ['SENT'], internalDate: '2000', payload: { headers: h({ From: 'yo@x.test' }) } },
            ],
    };
  });
  const r = await searchMail(get, 'yo@x.test', { from: 'Ana', labelId: 'Label_1', pending: true, pageToken: 'p1', limit: 2 });
  const list = new URL(get.mock.calls[0]![0]);
  expect(list.searchParams.get('q')).toContain('from:"Ana"');
  expect(list.searchParams.get('labelIds')).toBe('Label_1');
  expect(list.searchParams.get('pageToken')).toBe('p1');
  expect(list.searchParams.get('maxResults')).toBe('2');
  expect(r.rows).toEqual([
    expect.objectContaining({ threadId: 't1', title: 'Turno', unread: true, attachment: true, pending: expect.objectContaining({ state: 'likely' }), labelIds: ['INBOX', 'UNREAD', 'Label_1'] }),
  ]);
  expect(r.rows[0]!.url).toContain('#all/t1');
  expect(r.nextPageToken).toBe('n2');
  expect(r.warnings).toHaveLength(2);
  expect(r.note).toContain('estimación');
});

it('abre conversaciones completas con adjuntos y recorte', async () => {
  const get = vi.fn(async (_url: string) => ({
    messages: [
      { id: 'a', labelIds: ['INBOX'], internalDate: '1', sizeEstimate: 900000, snippet: 'enorme', payload: { headers: h({ From: 'x@x.test', Subject: 'Hilo' }) } },
      {
        id: 'b', labelIds: ['SENT'], internalDate: '2', sizeEstimate: 100,
        payload: { mimeType: 'multipart/mixed', headers: h({ From: 'yo@x.test' }), parts: [
          { mimeType: 'text/plain', body: { data: b64('respuesta') } },
          { mimeType: 'application/pdf', filename: 'f.pdf', body: { size: 2048, attachmentId: 'z' } },
        ] },
      },
      { id: 'c', labelIds: ['DRAFT'], internalDate: '3' },
    ],
  }));
  const t = await readThread(get, 'yo@x.test', { threadId: 'T1' });
  expect(get.mock.calls[0]![0]).toContain('threads/T1?format=full');
  expect(t.title).toBe('Hilo');
  expect(t.messages).toHaveLength(2);
  expect(t.messages[0]).toMatchObject({ text: 'enorme', truncated: true, reason: expect.any(String) });
  expect(t.messages[1]).toMatchObject({ text: 'respuesta', sent: true, truncated: false, attachments: [{ name: 'f.pdf', size: 2048 }] });
  expect(t.truncated).toBe(true);
  expect(t.pending.state).toBe('answered');
  await expect(readThread(get, 'yo@x.test', { threadId: '../x' })).rejects.toThrow();
});

async function app(accounts: Account[]) {
  vi.stubEnv('GOOGLE_VAULT_KEY', key.toString('base64'));
  vi.stubEnv('GOOGLE_CLIENT_ID', 'c');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 's');
  vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://silo.test/api/google/callback');
  const store = new FakeStore();
  await store.setSetting(owner, vault(key, owner).seal(accounts));
  const root = new Hono<{ Variables: { identity: typeof identity } }>();
  root.use(async (c, next) => { c.set('identity', identity); await next(); });
  root.route('/google', googleRoutes(store));
  return root;
}
const call = (a: Hono<any>, path: string, body: unknown) =>
  a.request('/google/' + path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });

it('las rutas de correo exigen cuenta, email, ámbito y Gmail, y no se cachean', async () => {
  const a = await app([
    { id: 'g', email: 'w@x.test', scope: 'work', services: ['gmail'], refresh: 'r' },
    { id: 'c', email: 'p@x.test', scope: 'personal', services: ['calendar'], refresh: 'r2' },
  ]);
  const fetcher = vi.fn(async (url: string) =>
    Response.json(url.includes('token') ? { access_token: 't' } : url.includes('/labels') ? { labels: [{ id: 'Label_9', name: 'Clientes', type: 'user' }, { id: 'SPAM', name: 'SPAM', type: 'system' }] } : { threads: [] }),
  );
  vi.stubGlobal('fetch', fetcher);
  expect((await call(a, 'mail-search', { id: 'g', email: 'w@x.test', scope: 'personal' })).status).toBe(403);
  expect((await call(a, 'mail-search', { id: 'g', email: 'otro@x.test', scope: 'work' })).status).toBe(403);
  expect((await call(a, 'mail-thread', { id: 'c', email: 'p@x.test', scope: 'personal', threadId: 'a' })).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
  expect((await call(a, 'mail-search', { id: 'g', email: 'w@x.test', scope: 'work', after: 'ayer' })).status).toBe(400);
  const ok = await call(a, 'mail-labels', { id: 'g', email: 'w@x.test', scope: 'work' });
  expect(ok.headers.get('cache-control')).toBe('no-store');
  expect(await ok.json()).toEqual({ labels: [{ id: 'Label_9', name: 'Clientes', system: false }] });
  for (const [url, init] of fetcher.mock.calls as unknown as [string, RequestInit][])
    expect(url.includes('token') || !init.method || init.method === 'GET').toBe(true);
});

it('googleList para el asistente respeta límites y avisa omisiones', async () => {
  vi.stubEnv('GOOGLE_CLIENT_ID', 'c');
  const ids = Array.from({ length: 20 }, (_, i) => ({ id: 'm' + i, threadId: 't' + i }));
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes('token')) return Response.json({ access_token: 't' });
    if (url.includes('/messages?')) return Response.json({ messages: ids.slice(0, Number(new URL(url).searchParams.get('maxResults'))), nextPageToken: 'x' });
    if (url.includes('fields=payload')) return Response.json({ payload: { mimeType: 'text/plain', body: { data: b64('cuerpo') } } });
    if (url.includes('/threads/')) return Response.json({ messages: [] });
    return Response.json({ snippet: 's', internalDate: '1', sizeEstimate: 10, payload: { headers: [] } });
  });
  vi.stubGlobal('fetch', fetcher);
  const account: Account = { id: 'g', email: 'w@x.test', scope: 'work', services: ['gmail'], refresh: 'r' };
  const warnings: string[] = [];
  const rows = await googleList(account, 'gmail', '', undefined, true, { limit: 50, warnings });
  expect(rows).toHaveLength(15);
  expect(rows.filter((r) => r.content === 'cuerpo')).toHaveLength(5);
  expect(rows.filter((r) => r.truncated)).toHaveLength(10);
  expect(warnings).toHaveLength(2);
  expect((await googleList(account, 'gmail', '')).length).toBe(5);
});
