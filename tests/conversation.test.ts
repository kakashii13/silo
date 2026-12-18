import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { memory } from '../src/conversation.js';
import { googleOwner } from '../src/http/google.js';
import { FakeStore } from './helpers/fakes.js';

const owner = googleOwner({method:'token'});
const now = new Date('2026-12-18T02:00:00Z');
const enable = {action:'preferences',enabled:true,style:'brief'} as const;
beforeEach(()=>{vi.stubEnv('GOOGLE_VAULT_KEY',Buffer.alloc(32,8).toString('base64'));});
afterEach(()=>{vi.unstubAllEnvs();});

it('exige consentimiento y mantiene cifrado el contexto compartido',async()=>{
  const store = new FakeStore();
  const web = memory(store,owner,'work');
  await (await web.start('Agenda','web',now)).remember('privado','google');
  expect((await web.read()).turns).toEqual([]);
  await web.change(enable);
  await (await web.start('Agenda de hoy','web',now)).remember('Reunión privada','google');
  expect(await store.getSetting('conversation:v1:'+owner+':work')).not.toContain('Reunión');
  const telegram = memory(store,owner,'work');
  const session = await telegram.start('¿Quién participa en la segunda?', 'telegram',now);
  expect(session.previous).toBe('Agenda de hoy');
  expect(session.previousAnswer).toBe('Reunión privada');
  expect(session.style).toContain('brevemente');
  expect((await memory(store,owner,'personal').read()).turns).toEqual([]);
  expect((await memory(store,googleOwner({method:'cloudflare',email:'other@example.org'}),'work').read()).turns).toEqual([]);
  expect((await telegram.start('¿Y en personal?','telegram',now)).previous).toBe('');
  expect((await telegram.start('¿Y mañana?','telegram',new Date(+now+86400000))).previous).toBe('');
  await store.setSetting(owner,'otra-vinculacion');
  expect((await web.read()).turns).toEqual([]);
});

it('una respuesta en vuelo no restaura historial olvidado ni memoria desactivada',async()=>{
  const m=memory(new FakeStore(),owner,'personal');
  await m.change(enable);
  const active=await m.start('Notas de viaje','web',now);
  await active.remember('uno','notes');
  expect((await m.start('¿Y los pasajes?', 'telegram',now)).notesQuery).toContain('Notas de viaje');
  await m.change({action:'clear'});
  await active.remember('dos','notes');
  expect((await m.read()).turns).toHaveLength(0);
  const next=await m.start('otra','web',now);
  await m.change({...enable,enabled:false});
  await next.remember('tres','notes');
  expect((await m.read()).turns).toHaveLength(0);
});

it('limita a veinte intercambios concurrentes y permite olvido individual',async()=>{
  const m=memory(new FakeStore(),owner,'all');
  await m.change(enable);
  await Promise.all(Array.from({length:22},async(_,i)=>{
    await (await m.start('Nota '+i,'web',new Date(+now+i))).remember('dato','notes');
  }));
  const {turns}=await m.read();
  expect(turns).toHaveLength(20);
  expect(turns[0]?.question).toBe('Nota 21');
  await m.change({action:'forget',id:turns[0]!.id});
  expect((await m.read()).turns).toHaveLength(19);
  await (await m.start('#privado prueba','web',now)).remember('dato','notes');
  expect((await m.read()).turns).toHaveLength(19);
});
