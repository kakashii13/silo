import { expect, it, vi, afterEach } from 'vitest';
import { period, calendarInsights, messageText } from '../src/http/insights.js';
import { runBriefs, readFeed } from '../src/reminders/briefs.js';
import { FakeStore, FakeMessenger } from './helpers/fakes.js';
import { silentLogger } from '../src/logger.js';
import { googleOwner } from '../src/http/google.js';
const zone = 'America/Argentina/Buenos_Aires';
const now = new Date('2026-12-16T12:00:00Z');
afterEach(() => vi.unstubAllEnvs());
it('maneja semanas locales y fechas explícitas', () => {
  expect(period('esta semana', now, zone)?.start).toBe('2026-12-14T00:00:00.000-03:00');
  expect(period('últimos 7 días', now, zone)?.start).toContain('2026-12-10');
  expect(period('2026-12-01 a 2026-12-03', now, zone)?.end).toContain('2026-12-04');
  expect(period('2026-02-30', now, zone)).toBeUndefined();
});
it('evita doble conteo y no considera eventos transparentes', () => {
  const at = (h: number) => '2026-12-16T' + h + ':00:00-03:00';
  const data = calendarInsights(
    [
      { title: 'A', date: at(10), end: at(12) },
      { title: 'B', date: at(11), end: at(13) },
      { title: 'C', date: at(12), end: at(15), free: true },
    ],
    period('hoy', now, zone, 0)!,
    zone,
  );
  expect(data.conflicts).toHaveLength(1);
  expect(data.slots).toEqual(['16/12 09:00–10:00', '16/12 13:00–18:00']);
});
it('lee partes MIME anidadas sin adjuntos', () => {
  const body = { data: Buffer.from('Confirmar la reunión').toString('base64url') };
  expect(
    messageText({
      parts: [{ mimeType: 'text/plain', filename: 'privado.txt', body }, { parts: [{ mimeType: 'text/plain', body }] }],
    }),
  ).toBe('Confirmar la reunión');
  expect(
    messageText({
      mimeType: 'text/html',
      body: { data: Buffer.from('<script>alert(1)</script><b>Hola</b>').toString('base64url') },
    }),
  ).toBe('Hola');
});
it('resumen solo web cifrado, optativo y sin duplicación', async () => {
  const owner = googleOwner({ method: 'token' });
  vi.stubEnv('GOOGLE_TELEGRAM_OWNER', owner);
  vi.stubEnv('GOOGLE_VAULT_KEY', Buffer.alloc(32, 2).toString('base64'));
  const store = new FakeStore(),
    messenger = new FakeMessenger();
  const deps = {
    store,
    messenger,
    logger: silentLogger,
    chatId: 1,
    now: () => now,
    schedule: {
      timezone: zone,
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00',
      workHoursStart: '08:00',
      workHoursEnd: '18:00',
      workDays: [1, 2, 3, 4, 5],
    },
  };
  const send = vi.spyOn(messenger, 'send');
  await runBriefs(deps);
  expect(await readFeed(store, owner)).toHaveLength(0);
  await store.insertItem({scope:'personal',kind:'task',status:'open',title:'PendientePersonal',due_at:now});
  await store.insertItem({scope:'work',kind:'task',status:'open',title:'PendienteTrabajo',due_at:now});
  await store.setSetting('brief:' + owner, { times: ['09:00'], area:'work' });
  await runBriefs(deps);
  await runBriefs(deps);
  expect(await readFeed(store, owner)).toHaveLength(1);
  const [entry] = await readFeed(store, owner);
  expect(entry?.area).toBe('work');
  expect(entry?.text).toContain('PendienteTrabajo');
  expect(entry?.text).not.toContain('PendientePersonal');
  expect(await store.getSetting('brief-feed:' + owner)).not.toContain('Google');
  expect(send).not.toHaveBeenCalled();
});
