import { afterEach, expect, it, vi } from 'vitest';
import { FakeStore, FakeAi } from './helpers/fakes.js';
import { askGoogle, intent } from '../src/http/workspace.js';
import { googleOwner, vault, mailFilter, linkedAccounts } from '../src/http/google.js';

const key = Buffer.alloc(32, 4);
const owner = googleOwner({ method: 'cloudflare', email: 'owner@example.test' });
const now = new Date('2026-12-17T01:00:00Z');
const zone = 'America/Argentina/Buenos_Aires';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
async function setup() {
  vi.stubEnv('GOOGLE_VAULT_KEY', key.toString('base64'));
  const store = new FakeStore();
  await store.setSetting(
    owner,
    vault(key, owner).seal([
      { scope: 'personal', email: 'a@example.test', id: 'a', refresh: 'one', services: ['gmail', 'calendar'] },
      { scope: 'work', email: 'b@example.test', id: 'b', refresh: 'two', services: ['gmail', 'calendar'] },
    ]),
  );
  return store;
}
it('interpreta filtros y respeta preguntas sobre notas', () => {
  expect(mailFilter('no leídos')).toBe('is:unread');
  expect(mailFilter('NO LEIDOS')).toBe('is:unread');
  expect(mailFilter('from:alguien')).toBe('from:alguien');
  expect(intent('Buscá mis notas sobre correos')).toBeUndefined();
  expect(intent('¿Qué reuniones tengo mañana?')).toMatchObject({ service: 'calendar', offset: 1 });
});
it('consulta solo la cuenta elegida sin invocar IA por defecto', async () => {
  const store = await setup();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: 'test' }))
    .mockResolvedValueOnce(Response.json({ messages: [{ id: 'm' }] }))
    .mockResolvedValueOnce(
      Response.json({ snippet: 'Confirmar turno', payload: { headers: [{ name: 'Subject', value: 'Consulta' }] } }),
    );
  vi.stubGlobal('fetch', fetcher);
  const result = await askGoogle(store, owner, 'work', 'Haceme un resumen de los mails no leídos', now, zone);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls[0]![1].body.get('refresh_token')).toBe('two');
  expect(new URL(fetcher.mock.calls[1]![0]).searchParams.get('q')).toBe('is:unread');
  expect(result?.answer).toContain('Confirmar turno');
  expect(result?.answer).not.toContain('a@example.test');
  expect(JSON.stringify(result)).not.toContain('refresh');
});
it('bloquea consultas cruzadas y avisa si falta Tasks', async () => {
  const store = await setup();
  vi.stubGlobal('fetch', vi.fn());
  expect((await askGoogle(store, owner, 'work', 'mails personales', now, zone))?.answer).toContain('ámbito');
  expect(intent('Google Tasks')).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});
it('consulta mañana en hora local, combina las cuentas y permite IA explícita', async () => {
  const store = await setup();
  const fetcher = vi.fn(async (url: string) =>
    Response.json(
      url.includes('token')
        ? { access_token: 'test' }
        : { items: [{ summary: 'Reunión', start: { date: '2026-12-17' } }] },
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const ai = new FakeAi();
  const answer = vi.spyOn(ai, 'answer').mockResolvedValue('Dos reuniones');
  const result = await askGoogle(store, owner, 'all', 'Agenda de mañana', now, zone, ai);
  expect(result?.rows.length).toBe(2);
  expect(answer).toHaveBeenCalledOnce();
  expect(new URL(fetcher.mock.calls[1]![0]).searchParams.get('timeMin')).toBe('2026-12-17T00:00:00.000-03:00');
  expect(result?.answer).toBe('Dos reuniones');
});

it('mantiene los permisos anteriores sin habilitar servicios nuevos al retirar Tasks', async () => {
  const store = await setup();
  const old = vault<unknown[]>(key, owner).seal([
    { id:'a', scope:'personal', services:['tasks','calendar'], write:true, refresh:'one' },
    { id:'b', scope:'work', services:['gmail','drive'], refresh:'two' },
  ]);
  await store.setSetting(owner,old);
  expect(await linkedAccounts(store,owner)).toMatchObject([
    { id:'a', services:['calendar'], calendarWrite:true, gmailWrite:false },
    { id:'b', services:['gmail','drive'], calendarWrite:false, gmailWrite:false },
  ]);
  expect(await store.getSetting(owner)).toBe(old);
});

it('una repregunta personal conserva el servicio sin copiar el término laboral', async () => {
  const store = await setup();
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({access_token:'test'}))
    .mockResolvedValueOnce(Response.json({messages:[]}));
  vi.stubGlobal('fetch',fetcher);
  await askGoogle(store,owner,'all','¿Y los personales?',now,zone,undefined,'Correos de trabajo sobre "Interno"');
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0]![1].body.get('refresh_token')).toBe('one');
  expect(fetcher.mock.calls[1]![0]).not.toContain('Interno');
});

it('resuelve una referencia ordinal en la agenda del mismo ámbito sin IA', async()=>{
  const store=await setup();
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url.includes('token')?{access_token:'tmp'}:{
    items:['Uno','Dos'].map((summary,i)=>({summary,start:{dateTime:'2026-12-17T1'+i+':00:00-03:00'},attendees:[{displayName:'Invitado '+i}]}))
  })));
  const result=await askGoogle(store,owner,'work','¿Quién participa en la segunda?',now,zone,undefined,'Agenda de mañana');
  expect(result?.answer).toContain('Invitado 1');
  expect(result?.answer).not.toContain('Invitado 0');
  expect(result?.rows).toHaveLength(1);
});

it('combina Gmail y notas solo de la cuenta del ámbito',async()=>{
 const {combinedAnswer}=await import('../src/combined.js');
 const store=await setup();
 await store.insertItem({scope:'work',kind:'note',status:'open',title:'Atlas'});
 const fetcher=vi.fn().mockResolvedValueOnce(Response.json({access_token:'tmp'}))
 .mockResolvedValueOnce(Response.json({messages:[{id:'m'}]}))
 .mockResolvedValueOnce(Response.json({snippet:'Confirmado',payload:{headers:[{name:'Subject',value:'Atlas'}]}}));
 vi.stubGlobal('fetch',fetcher);
 const result=await combinedAnswer(store,owner,'work','Estado',{services:['notes','gmail'],topic:'Atlas'},now,zone);
 expect(result.references.map(r=>r.service)).toEqual(['notes','gmail']);
 expect(fetcher.mock.calls[0]![1].body.get('refresh_token')).toBe('two');
 expect(result.answer).toContain('Confirmado');
});
