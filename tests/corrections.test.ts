import { describe, expect, it } from 'vitest';
import { parseCallback } from '../src/bot/format.js';
import { silentLogger } from '../src/logger.js';
import { applyReplyEdit, editPatchToItemPatch, handleCallbackAction, type CorrectionDeps } from '../src/pipeline/corrections.js';
import { emptyPatch, FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';

const TZ = 'America/Argentina/Buenos_Aires';
const NOW = new Date('2026-12-15T13:00:00Z'); // martes 10:00 local

async function setup() {
  const store = new FakeStore();
  const messenger = new FakeMessenger();
  const deps: CorrectionDeps = { store, messenger, logger: silentLogger, config: { timezone: TZ, confidenceThreshold: 0.75 }, now: () => NOW };
  const cap = await store.createCapture({ source: 'telegram', external_message_ids: ['1'], raw_text: 'llamar a juan por el auto', forwarded_meta: {} }, []);
  const item = await store.insertItem({ capture_id: cap.id, scope: 'work', kind: 'task', status: 'open', title: 'Llamar a Juan', confidence: 0.8, telegram_chat_id: 42 });
  await store.setItemReceipt(item.id, 42, 500);
  return { store, messenger, deps, itemId: item.id };
}

describe('callbacks de corrección en 1 toque', () => {
  it('cambiar ámbito persiste corrección con el texto crudo como ejemplo', async () => {
    const { store, deps, itemId } = await setup();
    const out = await handleCallbackAction(deps, parseCallback(`s:${itemId}`)!, { messageId: 500 });
    expect(out.render).toMatchObject({ type: 'receipt' });
    expect((await store.getItem(itemId))!.scope).toBe('personal');
    expect(store.corrections).toHaveLength(1);
    expect(store.corrections[0]).toMatchObject({ field: 'scope', old_value: 'work', new_value: 'personal', raw_snippet: 'llamar a juan por el auto' });
  });

  it('submenú de tipo y elección de tipo', async () => {
    const { store, deps, itemId } = await setup();
    const menu = await handleCallbackAction(deps, parseCallback(`k:${itemId}`)!);
    expect(menu.render?.type).toBe('keyboard');
    await handleCallbackAction(deps, parseCallback(`kk:i:${itemId}`)!);
    expect((await store.getItem(itemId))!.kind).toBe('idea');
    expect(store.corrections.at(-1)).toMatchObject({ field: 'kind', old_value: 'task', new_value: 'idea' });
  });

  it('elegir fecha programa recordatorio y registra la corrección', async () => {
    const { store, deps, itemId } = await setup();
    await handleCallbackAction(deps, parseCallback(`dd:tom9:${itemId}`)!);
    const item = (await store.getItem(itemId))!;
    expect(item.due_at?.toISOString()).toBe('2026-12-16T12:00:00.000Z');
    expect(store.activeReminders(itemId)).toHaveLength(1);
    expect(store.corrections.map((c) => c.field).sort()).toEqual(['due_at', 'remind_at']);
  });

  it('"Sin fecha" cancela recordatorios', async () => {
    const { store, deps, itemId } = await setup();
    await handleCallbackAction(deps, parseCallback(`dd:tom9:${itemId}`)!);
    await handleCallbackAction(deps, parseCallback(`dd:none:${itemId}`)!);
    expect((await store.getItem(itemId))!.due_at).toBeNull();
    expect(store.activeReminders(itemId)).toHaveLength(0);
  });

  it('resolver un needs_review con un botón lo pasa a open', async () => {
    const { store, deps, itemId } = await setup();
    await store.updateItem(itemId, { status: 'needs_review', confidence: 0.4 });
    await handleCallbackAction(deps, parseCallback(`sc:p:${itemId}`)!);
    expect(await store.getItem(itemId)).toMatchObject({ status: 'open', scope: 'personal', confidence: 1 });
  });

  it('hecho, eliminar y deshacer', async () => {
    const { store, deps, itemId } = await setup();
    await handleCallbackAction(deps, parseCallback(`dd:tom9:${itemId}`)!);
    await handleCallbackAction(deps, parseCallback(`ok:${itemId}`)!, { messageId: 500 });
    expect((await store.getItem(itemId))!.status).toBe('done');
    expect(store.activeReminders(itemId)).toHaveLength(0);

    await handleCallbackAction(deps, parseCallback(`u:${itemId}`)!);
    expect((await store.getItem(itemId))!.status).toBe('open');
    expect(store.activeReminders(itemId)).toHaveLength(1); // se reprograma al reabrir

    const del = await handleCallbackAction(deps, parseCallback(`x:${itemId}`)!, { messageId: 500 });
    expect((await store.getItem(itemId))!.status).toBe('archived');
    expect(store.activeReminders(itemId)).toHaveLength(0);
    expect(del.render).toMatchObject({ type: 'receipt' });
  });

  it('posponer desde un mensaje de recordatorio reprograma como snoozed y marca la fila', async () => {
    const { store, deps, itemId } = await setup();
    const out = await handleCallbackAction(deps, parseCallback(`sz:p2h:${itemId}`)!, { messageId: 999 });
    expect(out.render).toMatchObject({ type: 'reminderResolved' });
    expect(store.activeReminders(itemId)[0]).toMatchObject({ status: 'snoozed' });
    expect(store.activeReminders(itemId)[0]!.trigger_at.toISOString()).toBe('2026-12-15T15:00:00.000Z');
  });

  it('sin cambios reales no registra correcciones', async () => {
    const { store, deps, itemId } = await setup();
    await handleCallbackAction(deps, parseCallback(`kk:t:${itemId}`)!);
    expect(store.corrections).toHaveLength(0);
  });

  it('ítem inexistente responde con aviso', async () => {
    const { deps } = await setup();
    const out = await handleCallbackAction(deps, parseCallback('ok:00000000-0000-0000-0000-000000000000')!);
    expect(out.toast).toMatch(/no existe/);
  });
});

describe('edición conversacional por reply', () => {
  it('"es personal y pasalo al viernes 10hs" actualiza, registra, reprograma y edita el recibo', async () => {
    const { store, messenger, deps, itemId } = await setup();
    const ai = new FakeAi();
    ai.editPatch = { ...emptyPatch(), scope: 'personal', due_at: '2026-12-18T10:00' };
    const item = (await store.getItem(itemId))!;
    const { item: updated, changed } = await applyReplyEdit({ ...deps, ai }, item, 'es personal y pasalo al viernes 10hs');

    expect(ai.editCalls[0]!.user).toContain('pasalo al viernes 10hs');
    expect(updated.scope).toBe('personal');
    expect(updated.due_at?.toISOString()).toBe('2026-12-18T13:00:00.000Z');
    expect(updated.remind_at?.toISOString()).toBe('2026-12-18T13:00:00.000Z');
    expect(changed).toEqual(expect.arrayContaining(['scope', 'due_at', 'remind_at']));
    expect(store.corrections.find((c) => c.field === 'scope')).toMatchObject({ raw_snippet: 'es personal y pasalo al viernes 10hs', new_value: 'personal' });
    expect(store.activeReminders(itemId)[0]!.trigger_at.toISOString()).toBe('2026-12-18T13:00:00.000Z');
    expect(messenger.messages.at(-1)).toMatchObject({ messageId: 500, edited: true });
    expect(messenger.messages.at(-1)!.text).toContain('🏠 Personal');
  });

  it('editPatchToItemPatch: "none" quita fechas, nota se agrega y revisión se resuelve', () => {
    const item = { id: 'x', kind: 'task', status: 'needs_review', body_md: 'original' } as Parameters<typeof editPatchToItemPatch>[1];
    const patch = editPatchToItemPatch({ ...emptyPatch(), due_at: 'none', note: 'traer papeles' }, item, { timezone: TZ, projects: [] });
    expect(patch).toMatchObject({ due_at: null, remind_at: null, body_md: 'original\n\ntraer papeles', status: 'open', confidence: 1 });
  });

  it('editPatchToItemPatch ignora fechas inválidas', () => {
    const item = { id: 'x', kind: 'note', status: 'open', body_md: null } as Parameters<typeof editPatchToItemPatch>[1];
    expect(editPatchToItemPatch({ ...emptyPatch(), due_at: 'el viernes' }, item, { timezone: TZ, projects: [] })).toEqual({});
  });
});
