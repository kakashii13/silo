import { messageText } from './insights.js';
import { bodyText, mailLabels, readThread, searchMail } from './mail.js';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import type { Store } from '../domain.js';
import type { AuthIdentity } from './auth.js';

const services = {
  calendar: 'calendar.events.readonly',
  gmail: 'gmail.readonly',
  drive: 'drive.metadata.readonly',
};
export type Service = keyof typeof services;
export type Account = {
  calendarWrite?: boolean;
  gmailWrite?: boolean;
  id: string;
  email: string;
  scope: 'work' | 'personal';
  services: Service[];
  refresh: string;
};
const writable = ['calendar.events', 'gmail.compose'].map((s) => 'https://www.googleapis.com/auth/' + s);
const scopes = (name: Service) => 'https://www.googleapis.com/auth/' + services[name];
const pending = new Map<
  string,
  {
    expected?: string;
    calendarWrite?: boolean;
    gmailWrite?: boolean;
    owner: string;
    verifier: string;
    expires: number;
    scope: Account['scope'];
    services: Service[];
  }
>();
const random = () => randomBytes(32).toString('base64url');

export function vault<T = Account[]>(key: Buffer, owner: string) {
  return {
    seal(accounts: T) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(owner));
      const data = Buffer.concat([cipher.update(JSON.stringify(accounts)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
    },
    open(value: string): T {
      const bytes = Buffer.from(value, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(owner));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
    },
  };
}

function normalize({ write, ...a }: Account & { write?: boolean }): Account {
  const selected = a.services.filter(k => Object.hasOwn(services, k));
  return {
    ...a, services: selected,
    calendarWrite: selected.includes('calendar') && !!(a.calendarWrite ?? write),
    gmailWrite: selected.includes('gmail') && !!(a.gmailWrite ?? write),
  };
}

export class ReconnectGoogle extends Error {}

async function request(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
  if (!res.ok) {
    if (url === 'https://oauth2.googleapis.com/token' && res.status === 400 &&
        z.object({ error: z.string() }).safeParse(await res.json().catch(() => null)).data?.error === 'invalid_grant') throw new ReconnectGoogle();
    throw new Error('Google');
  }
  return res.json() as Promise<Record<string, any>>;
}

export function googleRoutes(store: Store) {
  const app = new Hono<{ Variables: { identity: AuthIdentity } }>();
  const {
    GOOGLE_CLIENT_ID: client_id = '',
    GOOGLE_CLIENT_SECRET: client_secret = '',
    GOOGLE_VAULT_KEY = '',
    GOOGLE_REDIRECT_URI: redirect_uri = '',
  } = process.env;
  const key = Buffer.from(GOOGLE_VAULT_KEY, 'base64');
  const configured =
    !!client_id &&
    !!client_secret &&
    key.length === 32 &&
    /^https:\/\/[^/]+\/api\/google\/callback$/.test(redirect_uri);
  const token = (params: Record<string, string>) =>
    request('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({ client_id, client_secret, ...params }),
    });
  app.onError((err, c) => err instanceof ReconnectGoogle
    ? c.json({ error: 'Autorización vencida o revocada. Reconectá la cuenta de Google.' }, 409)
    : c.json({ error: 'No se pudo consultar Google. Revisá los permisos y la conexión.' }, 502));
  app.all('*', async (c) => {
    const identity = c.get('identity');
    const enabled = configured && identity.method !== 'none';
    const path = c.req.path.split('/').pop();
    if (!enabled)
      return path === 'accounts'
        ? c.json({ enabled: false, accounts: [] })
        : c.json({ error: 'Google no configurado' }, 503);
    const owner = googleOwner(identity);
    const box = vault(key, owner);
    const load = async () => {
      const value = await store.getSetting<string>(owner);
      return value ? box.open(value).map(normalize) : [];
    };
    const save = (list: Account[]) => store.setSetting(owner, box.seal(list));
    if (path === 'accounts' && c.req.method === 'GET')
      return c.json({ enabled, accounts: (await load()).map(({ refresh, ...rest }) => rest) });
    if (path === 'callback' && c.req.method === 'GET') {
      const state = c.req.query('state') ?? '';
      const flow = pending.get(state);
      if (!flow || flow.owner !== owner || flow.expires < Date.now() || getCookie(c, 'silo_google') !== state)
        return c.text('Autorización vencida. Volvé a iniciar la conexión.', 400);
      pending.delete(state);
      deleteCookie(c, 'silo_google', { path: '/api/google' });
      const code = c.req.query('code');
      if (!code) return c.redirect('/#hoy');
      const grant = await token({ grant_type: 'authorization_code', code, redirect_uri, code_verifier: flow.verifier });
      const profile = await request('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: 'Bearer ' + grant.access_token },
      });
      if (flow.expected && flow.expected !== profile.sub)
        return c.text('Seleccioná la misma cuenta para renovar permisos.', 400);
      if (!profile.email_verified || !profile.sub || !grant.refresh_token)
        return c.text('Google no autorizó el acceso persistente.', 400);
      const granted = new Set<string>(grant.scope.split(' '));
      const allowed = flow.services.filter(
        (k) => granted.has(scopes(k)) || (k === 'calendar' && granted.has(writable[0]!)),
      );
      const calendarWrite = !!flow.calendarWrite && allowed.includes('calendar') && granted.has(writable[0]!);
      const gmailWrite = !!flow.gmailWrite && allowed.includes('gmail') && granted.has(writable[1]!);
      if (!allowed.length) return c.text('No se autorizó ningún servicio.', 400);
      const accounts = await load();
      const linked = accounts.find(a => a.id === profile.sub);
      if ((flow.expected && !linked) || (linked && linked.scope !== flow.scope))
        return c.text('La vinculación cambió o pertenece a otro ámbito. Revisá la cuenta en Configuración.', 409);
      await save([
        ...accounts.filter((a) => a.id !== profile.sub),
        {
          calendarWrite, gmailWrite,
          id: profile.sub,
          email: profile.email,
          scope: flow.scope,
          services: allowed,
          refresh: grant.refresh_token,
        },
      ]);
      return c.redirect('/#hoy');
    }
    if (c.req.method !== 'POST') return c.notFound();
    const body = await c.req.json<{ id?: string; scope?: string; email?: string; action?: string; write?: boolean; service?: Service; q?: string }>().catch(() => null);
    if (path === 'renew' || path === 'connect') {
      const existing = path === 'renew' ? (await load()).find((a) => a.id === body?.id) : undefined;
      if (path === 'renew' && !existing) return c.json({ error: 'Cuenta desconocida' }, 404);
      const parsed = z
        .object({
          calendarWrite: z.boolean().default(false),
          gmailWrite: z.boolean().default(false),
          scope: z.enum(['personal', 'work']),
          services: z
            .array(z.enum(['calendar', 'gmail', 'drive']))
            .min(1)
            .max(3),
        })
        .refine(v => (!v.calendarWrite || v.services.includes('calendar')) &&
          (!v.gmailWrite || v.services.includes('gmail')) && new Set(v.services).size === v.services.length)
        .safeParse(existing ? {
          services: existing.services, calendarWrite: body?.write === false ? false : existing.calendarWrite,
          gmailWrite: body?.write === false ? false : existing.gmailWrite,
          ...body, scope: existing.scope,
        } : body);
      if (!parsed.success) return c.json({ error: 'Seleccioná los servicios' }, 400);
      for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
      const state = random(),
        verifier = random();
      pending.set(state, {
        ...(existing ? { expected: existing.id } : {}),
        ...parsed.data,
        owner,
        verifier,
        expires: Date.now() + 600000,
      });
      setCookie(c, 'silo_google', state, {
        secure: true,
        httpOnly: true,
        sameSite: 'Lax',
        path: '/api/google',
        maxAge: 600,
      });
      const params = new URLSearchParams({
        client_id,
        redirect_uri,
        response_type: 'code',
        state,
        access_type: 'offline',
        prompt: existing ? 'consent' : 'select_account consent',
        ...(existing ? { login_hint: existing.email } : {}),
        scope: [
          'openid',
          'email',
          ...parsed.data.services.map(scopes),
          ...(parsed.data.calendarWrite ? [writable[0]!] : []),
          ...(parsed.data.gmailWrite ? [writable[1]!] : []),
        ].join(' '),
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      return c.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params });
    }
    const accounts = await load();
    const account = accounts.find((a) => a.id === body?.id);
    if (!account) return c.json({ error: 'Cuenta desconocida' }, 404);
    if (path === 'check') {
      const access = await refreshAccess(account);
      const granted = new Set<string>(access.scope?.split(' ') ?? []);
      return c.json({ services: account.services.map(service => ({
        service,
        read: !access.scope ? null : granted.has(scopes(service)) ||
          (service === 'calendar' && granted.has(writable[0]!)),
        write: !access.scope ? null : service === 'calendar' ? account.calendarWrite && granted.has(writable[0]!)
          : service === 'gmail' && account.gmailWrite && granted.has(writable[1]!),
      })) });
    }
    const mail = path === 'mail-search' || path === 'mail-thread' || path === 'mail-labels';
    if ((path === 'create' || path === 'list' || mail) && (body?.scope !== account.scope || body.email !== account.email))
      return c.json({ error: 'La cuenta o el ámbito cambió. Volvé a consultar los datos.' }, 403);
    if (mail) {
      // Solo lectura y sin almacenamiento: la respuesta no se cachea ni se guarda en Silo.
      if (!account.services.includes('gmail')) return c.json({ error: 'Servicio no autorizado' }, 403);
      c.header('Cache-Control', 'no-store');
      const access = await refreshAccess(account);
      const get = (url: string) => request(url, { headers: { Authorization: 'Bearer ' + access.access_token } });
      try {
        if (path === 'mail-labels') return c.json({ labels: await mailLabels(get) });
        if (path === 'mail-thread') return c.json(await readThread(get, account.email, body));
        return c.json(await searchMail(get, account.email, body));
      } catch (err) {
        if (err instanceof z.ZodError) return c.json({ error: 'Filtros inválidos' }, 400);
        throw err;
      }
    }
    if (path === 'create') {
      if (!(body?.action === 'event' ? account.calendarWrite : body?.action === 'draft' && account.gmailWrite)) return c.json({ error: 'Primero autorizá la escritura en Configuración.' }, 403);
      const parsed = z
        .object({
          action: z.enum(['draft', 'event']),
          eventId: z
            .string()
            .regex(/^[a-zA-Z0-9_-]{1,1024}$/)
            .optional(),
          etag: z.string().max(256).optional(),
          minutes: z.number().int().min(5).max(1440).default(60),
          title: z.string().trim().min(1).max(200),
          body: z.string().max(8000).default(''),
          start: z.iso.datetime().optional(),
          confirm: z.literal(true),
        })
        .safeParse(body);
      if (!parsed.success) return c.json({ error: 'Datos incompletos' }, 400);
      const { action, title, body: notes, start } = parsed.data;
      if (action === 'event' && !start) return c.json({ error: 'Falta la hora del evento' }, 400);
      const access = await refreshAccess(account);
      const urls = {
        draft: 'https://gmail.googleapis.com/gmail/v1/users/me/drafts',

        event: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
      };
      const raw = Buffer.from(
        [
          'Subject: =?UTF-8?B?' + Buffer.from(title).toString('base64') + '?=',
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset=UTF-8',
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from(notes).toString('base64'),
        ].join('\r\n'),
      ).toString('base64url');
      if (parsed.data.eventId && action === 'event') {
        const current = await request(urls.event + '/' + parsed.data.eventId, {
          headers: { Authorization: 'Bearer ' + access.access_token },
        });
        if (
          !current.organizer?.self ||
          current.attendees?.length ||
          current.recurringEventId ||
          current.recurrence ||
          !current.start?.dateTime ||
          current.etag !== parsed.data.etag
        )
          return c.json(
            { error: 'Solo se pueden editar eventos propios individuales sin invitados. Actualizá la agenda.' },
            409,
          );
      }
      const payload =
        action === 'draft'
          ? { message: { raw } }
          : {
              summary: title,
              ...(parsed.data.eventId ? {} : { description: notes }),
              start: { dateTime: start },
              end: { dateTime: new Date(Date.parse(start!) + parsed.data.minutes * 60000).toISOString() },
            };
      const { eventId, etag } = parsed.data;
      if (eventId && (action !== 'event' || !etag)) return c.json({ error: 'Falta la versión del evento' }, 400);
      await request(urls[action] + (eventId ? '/' + eventId : ''), {
        method: eventId ? 'PATCH' : 'POST',
        headers: {
          ...(eventId ? { 'If-Match': etag! } : {}),
          Authorization: 'Bearer ' + access.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      return c.json({ ok: true });
    }
    if (path === 'disconnect') {
      await save(accounts.filter((a) => a !== account));
      await store.setSetting('brief-feed:' + owner, null);
      return c.json({ ok: true });
    }
    const service = body?.service;
    if (!service || path !== 'list' || !account.services.includes(service))
      return c.json({ error: 'Servicio no autorizado' }, 403);
    const rows = await googleList(account, service, String(body?.q ?? '').slice(0, 200));
    return c.json({ rows });
  });
  return app;
}

export function googleOwner(identity: AuthIdentity) {
  return (
    'google:v1:' +
    createHash('sha256')
      .update(identity.email ?? identity.method)
      .digest('hex')
  );
}
export async function linkedAccounts(store: Store, owner: string) {
  if (!/^google:v1:[a-f0-9]{64}$/.test(owner)) return [];
  const value = await store.getSetting<string>(owner);
  return value ? vault(Buffer.from(process.env.GOOGLE_VAULT_KEY ?? '', 'base64'), owner).open(value).map(normalize) : [];
}
export type GoogleRow = {
  messageId?: string;
  end?: string;
  free?: boolean;
  eventId?: string;
  etag?: string;
  editable?: boolean;
  important?: boolean;
  content?: string;
  threadId?: string;
  answered?: boolean;
  /** true si el cuerpo se recortó o no se leyó completo (solo en consultas detalladas). */
  truncated?: boolean;
  title: string;
  url?: string;
  date?: string;
  snippet?: string;
  sender?: string;
};
export function mailFilter(text: string) {
  return text.trim().replace(/^(?:mails? |correos? )?(?:no le[ií]dos?|sin leer)$/i, 'is:unread');
}
async function refreshAccess(account: Account) {
  return request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      grant_type: 'refresh_token',
      refresh_token: account.refresh,
    }),
  });
}

export async function draftSource(account: Account, id: string) {
  if (!account.services.includes('gmail')) throw new Error('Sin Gmail');
  const access = await refreshAccess(account);
  const headers = { Authorization: 'Bearer ' + access.access_token };
  const base = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/' + encodeURIComponent(id);
  const meta = await request(base + '?format=metadata&fields=sizeEstimate,snippet,payload(headers)', { headers });
  const title =
    meta.payload?.headers?.find((h: { name: string }) => h.name.toLowerCase() === 'subject')?.value ?? 'Sin asunto';
  let content = meta.snippet;
  if (meta.sizeEstimate && meta.sizeEstimate <= 750000)
    content = messageText((await request(base + '?format=full&fields=payload', { headers })).payload ?? {}) || content;
  return { title, content };
}
/** Límites del asistente: Gmail devuelve hasta 15 correos y lee el cuerpo de hasta 5. */
export const MAIL_LIMIT = 15;
export const MAIL_BODIES = 5;
export type GoogleListOptions = {
  /** Correos a listar (1–15, por defecto 5). Solo aplica a Gmail. */
  limit?: number;
  /** Recibe avisos en castellano sobre resultados omitidos o recortados. */
  warnings?: string[];
  participants?: boolean;
};
export async function googleList(
  account: Account,
  service: Service,
  q: string,
  range?: { start: string; end: string },
  detailed = false,
  options: GoogleListOptions = {},
) {
  if (!account.services.includes(service)) throw new Error('Sin permiso');
  const access = await refreshAccess(account);
  const get = (url: string) => request(url, { headers: { Authorization: 'Bearer ' + access.access_token } });

  const rows: GoogleRow[] = [];
  if (service === 'calendar') {
    const params = new URLSearchParams({
      timeMin: range?.start ?? new Date().toISOString(),
      ...(range && { timeMax: range.end }),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: range ? '250' : '20',
      q,
    });
    const data = await get('https://www.googleapis.com/calendar/v3/calendars/primary/events?' + params);
    if (data.nextPageToken && range) throw new Error('Demasiados eventos');
    for (const e of data.items ?? []) {
      if (
        e.status === 'cancelled' ||
        e.attendees?.some((a: { self: boolean; responseStatus: string }) => a.self && a.responseStatus === 'declined')
      )
        continue;
      rows.push({
        end: e.end?.dateTime ?? e.end?.date,
        free: e.transparency === 'transparent',
        eventId: e.id,
        etag: e.etag,
        editable: !!(
          account.calendarWrite &&
          e.start.dateTime &&
          e.organizer?.self &&
          !e.recurringEventId &&
          !e.attendees?.length
        ),
        ...(options.participants ? { snippet: 'Participantes visibles: ' +
          ((e.attendees ?? []).map((a: {displayName?:string;email?:string}) => a.displayName || a.email)
            .filter(Boolean).join(', ') || 'sin información') } : {}),
        title: e.summary ?? 'Ocupado',
        date: e.start.dateTime ?? e.start.date,
        url: e.htmlLink,
      });
    }
  } else if (service === 'drive') {
    const params = new URLSearchParams({
      pageSize: '15',
      fields: 'files(name,webViewLink,modifiedTime)',
      orderBy: 'modifiedTime desc',
      q: 'trashed=false' + (q ? " and name contains '" + q.replace(/[\\']/g, '\\$&') + "'" : ''),
    });
    const data = await get('https://www.googleapis.com/drive/v3/files?' + params);
    for (const f of data.files ?? []) rows.push({ title: f.name, date: f.modifiedTime, url: f.webViewLink });
  } else {
    const base = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
    const limit = Math.min(MAIL_LIMIT, Math.max(1, Math.trunc(options.limit ?? 5)));
    const data = await get(base + '?' + new URLSearchParams({ maxResults: String(limit), q: mailFilter(q) || 'in:inbox' }));
    if (data.nextPageToken)
      options.warnings?.push(`Hay más correos que coinciden; se muestran los ${limit} más recientes. Afiná la búsqueda o usá el explorador de correo.`);
    const seen = new Set<string>();
    let bodies = 0, skipped = 0;
    for (const m of data.messages ?? []) {
      if (m.threadId && seen.has(m.threadId)) continue;
      if (m.threadId) seen.add(m.threadId);
      const msg = await get(
        base +
          '/' +
          encodeURIComponent(m.id) +
          '?format=full&fields=snippet,labelIds,internalDate,sizeEstimate,payload(headers)',
      );
      let content = '',
        answered: boolean | undefined,
        truncated: boolean | undefined;
      if (detailed && msg.sizeEstimate && msg.sizeEstimate <= 750000 && bodies < MAIL_BODIES) {
        bodies++;
        const full = await get(base + '/' + encodeURIComponent(m.id) + '?format=full&fields=payload');
        ({ text: content, truncated } = bodyText(full.payload ?? {}));
      } else if (detailed) {
        truncated = true;
        skipped++;
      }
      if (detailed && m.threadId) {
        const thread = await get(
          'https://gmail.googleapis.com/gmail/v1/users/me/threads/' +
            encodeURIComponent(m.threadId) +
            '?format=metadata&metadataHeaders=Date&fields=messages(labelIds,internalDate)',
        );
        answered = !!thread.messages?.some(
          (v: { labelIds: string[]; internalDate: string }) =>
            v.labelIds?.includes('SENT') && Number(v.internalDate) > Number(msg.internalDate),
        );
      }
      rows.push({
        ...(content ? { content } : {}),
        ...(answered !== undefined ? { answered } : {}),
        ...(truncated !== undefined ? { truncated } : {}),
        messageId: m.id,
        important: msg.labelIds?.includes('IMPORTANT'),
        threadId: m.threadId,
        title:
          msg.payload?.headers?.find((h: { name: string }) => h.name.toLowerCase() === 'subject')?.value ??
          'Sin asunto',
        sender: msg.payload?.headers?.find((h: { name: string }) => h.name.toLowerCase() === 'from')?.value,
        snippet: String(msg.snippet ?? '').slice(0, 500),
        date: msg.internalDate ? new Date(Number(msg.internalDate)).toISOString() : undefined,
        url: 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(account.email) + '#all/' + m.id,
      });
    }
    if (skipped)
      options.warnings?.push(`${skipped} correo(s) se resumen solo con su extracto: no se leyó el cuerpo completo.`);
  }

  return rows;
}
