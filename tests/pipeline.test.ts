import { describe, expect, it, vi } from 'vitest';
import type { ClassifiedItem } from '../src/ai/schemas.js';
import { silentLogger } from '../src/logger.js';
import { createFallbackItem, notifyCaptureRetry, processCapture, type PipelineDeps } from '../src/pipeline/process-capture.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';

const TZ = 'America/Argentina/Buenos_Aires';
const NOW = new Date('2026-12-15T13:00:00Z'); // martes 10:00 local
const CHAT = 42;

function classified(over: Partial<ClassifiedItem> = {}): ClassifiedItem {
  return {
    scope: 'work',
    kind: 'task',
    title: 'Enviar presupuesto a ACME',
    summary: 'Mandar el presupuesto actualizado',
    body_md: 'Mandar el presupuesto actualizado a ACME',
    project_slug: null,
    tags: ['ventas'],
    people: [],
    priority: 'normal',
    due_at: '2026-12-16T09:00',
    remind_at: null,
    missing_date_hint: false,
    confidence: 0.92,
    ...over,
  };
}

function setup() {
  const store = new FakeStore();
  const ai = new FakeAi();
  const messenger = new FakeMessenger();
  const files = new Map<string, Uint8Array>();
  const deps: PipelineDeps = {
    store,
    ai,
    messenger,
    logger: silentLogger,
    config: { timezone: TZ, confidenceThreshold: 0.75, dataDir: '/data', linkFetchEnabled: true },
    readFile: vi.fn(async (p: string) => {
      const f = files.get(p.replace(/\\/g, '/'));
      if (!f) throw new Error(`no existe ${p}`);
      return f;
    }),
    fetchLink: vi.fn(async (url: string) => ({
      url,
      finalUrl: url,
      title: 'Título del artículo',
      siteName: 'Blog',
      excerpt: 'Resumen',
      text: 'Cuerpo del artículo',
      contentType: 'text/html',
      truncated: false,
    })),
    extractPdf: vi.fn(async () => 'texto del pdf'),
    now: () => NOW,
  };
  return { store, ai, messenger, deps, files };
}

async function capture(store: FakeStore, text: string, extra: Parameters<FakeStore['createCapture']>[1] = [], overrides = {}) {
  return store.createCapture(
    {
      source: 'telegram',
      external_message_ids: ['1'],
      raw_text: text,
      forwarded_meta: { chat_id: CHAT, status_message_id: 777, overrides },
    },
    extra,
  );
}

describe('processCapture', () => {
  it('mantiene la misma tarea de telemetría cuando la cola reintenta', async () => {
    const { store, ai, deps } = setup();
    const cap = await capture(store, 'llamar mañana');
    ai.classification = new Error('503');
    await expect(processCapture(deps, cap.id)).rejects.toThrow();
    await expect(processCapture(deps, cap.id)).rejects.toThrow();
    expect(ai.classifyCalls.map((r) => r.taskId)).toEqual([cap.id, cap.id]);
  });

  it('descompone una captura compuesta en N ítems, edita el ⏳ y manda recibos extra', async () => {
    const { store, ai, messenger, deps } = setup();
    ai.classification = {
      items: [classified(), classified({ scope: 'personal', kind: 'idea', title: 'App de recetas', due_at: null, confidence: 0.8 })],
      attachment_extractions: [],
    };
    const cap = await capture(store, 'mandar presupuesto a ACME mañana 9 y se me ocurrió una app de recetas');
    const res = await processCapture(deps, cap.id);

    expect(res.items).toHaveLength(2);
    expect(res.items.map((i) => i.status)).toEqual(['open', 'open']);
    expect(store.captures.get(cap.id)?.status).toBe('processed');

    // primer recibo reemplaza al "⏳ Procesando..." (message 777), el segundo es mensaje nuevo
    expect(messenger.messages[0]).toMatchObject({ messageId: 777, edited: true });
    expect(messenger.messages[0]!.text).toContain('Enviar presupuesto a ACME');
    expect(messenger.messages[1]).toMatchObject({ edited: false });
    const stored = await store.getItemsByIds(res.items.map((i) => i.id));
    expect(stored.map((i) => i.telegram_receipt_msg_id)).toEqual([777, messenger.messages[1]!.messageId]);

    // botones del recibo limpio, con GCal porque tiene fecha
    const kb = messenger.messages[0]!.keyboard!;
    const texts = kb.flat().map((b) => b.text);
    expect(texts).toEqual(expect.arrayContaining(['💼⇄🏠', '📌 Tipo', '⏰ Fecha', '📅 GCal', '🗑️']));

    // la tarea con fecha programa recordatorio; la idea no
    expect(store.activeReminders(res.items[0]!.id)).toHaveLength(1);
    expect(store.activeReminders(res.items[0]!.id)[0]!.trigger_at.toISOString()).toBe('2026-12-16T12:00:00.000Z');
    expect(store.activeReminders(res.items[1]!.id)).toHaveLength(0);

    // embeddings guardados
    expect(store.embeddings.size).toBe(2);
  });

  it('el prompt recibe proyectos, últimas correcciones y overrides de atajos', async () => {
    const { store, ai, deps } = setup();
    await store.createProject({ scope: 'work', name: 'ACME', slug: 'acme', aliases: ['cliente acme'] });
    const old = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'Pagar expensas' });
    for (let i = 0; i < 15; i++) {
      await store.addCorrection({ item_id: old.id, raw_snippet: `snippet ${i}`, field: 'scope', old_value: 'work', new_value: 'personal' });
    }
    ai.classification = { items: [classified({ project_slug: 'acme' })], attachment_extractions: [] };
    const cap = await capture(store, 'algo', [], { scope: 'work' });
    const res = await processCapture(deps, cap.id);

    const system = ai.classifyCalls[0]!.system;
    expect(system).toContain('acme [work] "ACME" · alias: cliente acme');
    expect(system).toContain('scope = work');
    expect(system).toContain('snippet 14');
    expect(system).toContain('snippet 3');
    expect(system).not.toContain('snippet 2"'); // sólo las últimas 12
    expect(res.items[0]!.project_id).toBe(store.projects[0]!.id);
  });

  it('confianza baja → needs_review con botones rápidos de ámbito', async () => {
    const { store, ai, messenger, deps } = setup();
    ai.classification = { items: [classified({ confidence: 0.5, due_at: null, kind: 'note' })], attachment_extractions: [] };
    const cap = await capture(store, 'cosa ambigua');
    const res = await processCapture(deps, cap.id);
    expect(res.items[0]!.status).toBe('needs_review');
    const texts = messenger.messages[0]!.keyboard!.flat().map((b) => b.text);
    expect(texts).toEqual(expect.arrayContaining(['💼 Trabajo', '🏠 Personal', '👍 Así está bien']));
  });

  it('fecha ambigua → needs_review con botones Hoy 18h / Mañana 9h / Lunes 9h / Sin fecha', async () => {
    const { store, ai, messenger, deps } = setup();
    ai.classification = { items: [classified({ due_at: null, missing_date_hint: true })], attachment_extractions: [] };
    const cap = await capture(store, 'llamar a Juan la semana que viene');
    const res = await processCapture(deps, cap.id);
    expect(res.items[0]!.status).toBe('needs_review');
    const texts = messenger.messages[0]!.keyboard!.flat().map((b) => b.text);
    expect(texts).toEqual(expect.arrayContaining(['Hoy 18h', 'Mañana 9h', 'Lunes 9h', 'Sin fecha']));
  });

  it('si el embedding falla el ítem se guarda igual', async () => {
    const { store, ai, deps } = setup();
    ai.classification = { items: [classified()], attachment_extractions: [] };
    ai.embedResult = new Error('cuota agotada');
    const cap = await capture(store, 'x');
    const res = await processCapture(deps, cap.id);
    expect(res.items).toHaveLength(1);
    expect(store.embeddings.size).toBe(0);
    expect(store.captures.get(cap.id)?.status).toBe('processed');
  });

  it('extrae links (snapshot) y PDFs localmente y guarda transcripciones multimodales', async () => {
    const { store, ai, deps, files } = setup();
    files.set('/data/uploads/2026/12/a_doc.pdf', new Uint8Array([1, 2, 3]));
    files.set('/data/uploads/2026/12/b_voz.ogg', new Uint8Array([4, 5]));
    ai.classification = {
      items: [classified({ kind: 'doc', due_at: null })],
      attachment_extractions: [{ attachment_index: 2, text: 'transcripción de la nota de voz' }],
    };
    const cap = await capture(store, 'leer esto https://blog.com/post', [
      { kind: 'link', source_url: 'https://blog.com/post' },
      { kind: 'pdf', storage_path: 'uploads/2026/12/a_doc.pdf', mime_type: 'application/pdf', original_filename: 'doc.pdf' },
      { kind: 'audio', storage_path: 'uploads/2026/12/b_voz.ogg', mime_type: 'audio/ogg', original_filename: 'voz.ogg' },
    ]);
    await processCapture(deps, cap.id);
    const atts = await store.listAttachments(cap.id);
    expect(atts[0]!.extracted_text).toContain('Cuerpo del artículo');
    expect(atts[1]!.extracted_text).toBe('texto del pdf');
    expect(atts[2]!.extracted_text).toBe('transcripción de la nota de voz');
    // PDF con texto extraído va como texto; el audio va como archivo multimodal
    const req = ai.classifyCalls[0]!;
    expect(req.files?.map((f) => f.mediaType)).toEqual(['audio/ogg']);
    expect(req.user).toContain('texto del pdf');
    expect(atts.every((a) => a.item_id)).toBe(true);
  });

  it('#privado: no llama al LLM externo, guarda needs_review y no genera embeddings', async () => {
    const { store, ai, messenger, deps } = setup();
    const cap = await capture(store, 'la clave del banco es 1234', [{ kind: 'link', source_url: 'https://banco.com' }], { isPrivate: true });
    const res = await processCapture(deps, cap.id);
    expect(ai.classifyCalls).toHaveLength(0);
    expect(deps.fetchLink).not.toHaveBeenCalled();
    expect(res.items[0]).toMatchObject({ status: 'needs_review', kind: 'note', scope: 'personal', title: 'la clave del banco es 1234' });
    expect(store.embeddings.size).toBe(0);
    expect(messenger.messages[0]!.text).toContain('Privado');
  });

  it('modo no multimodal (Ollama): audio sin texto se guarda crudo como needs_review', async () => {
    const { store, ai, messenger, deps } = setup();
    ai.multimodal = false;
    ai.provider = 'ollama';
    const cap = await capture(store, '', [{ kind: 'audio', storage_path: 'uploads/x.ogg', mime_type: 'audio/ogg' }]);
    const res = await processCapture(deps, cap.id);
    expect(ai.classifyCalls).toHaveLength(0);
    expect(res.items[0]).toMatchObject({ status: 'needs_review', title: '🎙️ Nota de voz sin transcribir' });
    expect(messenger.messages[0]!.text).toContain('no procesa audio');
  });

  it('es idempotente: un reintento no duplica ítems', async () => {
    const { store, ai, deps } = setup();
    ai.classification = { items: [classified()], attachment_extractions: [] };
    const cap = await capture(store, 'x');
    await processCapture(deps, cap.id);
    const again = await processCapture(deps, cap.id);
    expect(again.skipped).toBe('already_processed');
    expect(store.items.size).toBe(1);
    expect(ai.classifyCalls).toHaveLength(1);
  });

  it('propaga el error del LLM para que pg-boss reintente', async () => {
    const { store, ai, deps } = setup();
    ai.classification = new Error('503 del proveedor');
    const cap = await capture(store, 'x');
    await expect(processCapture(deps, cap.id)).rejects.toThrow('503');
    expect(store.items.size).toBe(0);
  });
});

describe('createFallbackItem', () => {
  it('tras el último intento crea un ítem needs_review con el texto original y avisa', async () => {
    const { store, messenger, deps } = setup();
    const cap = await capture(store, 'texto importante que no se puede perder', [], { scope: 'work' });
    const item = await createFallbackItem(deps, cap.id, 'timeout');
    expect(item).toMatchObject({ status: 'needs_review', scope: 'work', body_md: 'texto importante que no se puede perder' });
    expect(item!.title).toContain('⚠️');
    expect(store.captures.get(cap.id)).toMatchObject({ status: 'failed', error_message: 'timeout' });
    expect(messenger.messages[0]).toMatchObject({ messageId: 777, edited: true });
    expect(messenger.messages[0]!.text).toContain('No pude procesarlo con IA');
  });

  it('no duplica si ya había ítems', async () => {
    const { store, ai, deps } = setup();
    ai.classification = { items: [classified()], attachment_extractions: [] };
    const cap = await capture(store, 'x');
    await processCapture(deps, cap.id);
    await createFallbackItem(deps, cap.id, 'err');
    expect(store.items.size).toBe(1);
  });
});

describe('anclaje temporal y feedback de reintentos', () => {
  it('usa capture.created_at (no deps.now()) como hora de referencia del prompt en un reintento', async () => {
    const { store, ai, deps } = setup();
    deps.now = () => new Date('2026-12-15T14:08:00Z'); // 11:08 ART, el reintento
    ai.classification = { items: [classified({ kind: 'reminder', due_at: null, remind_at: '2026-12-15T11:09' })], attachment_extractions: [] };
    const cap = await capture(store, 'avisame en 5 minutos que tengo que ir a la verduleria');
    store.captures.get(cap.id)!.created_at = new Date('2026-12-15T14:04:00Z'); // 11:04 ART, la captura original

    await processCapture(deps, cap.id);

    const system = ai.classifyCalls[0]!.system;
    expect(system).toContain('2026-12-15 11:04');
    expect(system).not.toContain('11:08');
  });

  it('notifyCaptureRetry edita el ⏳ con el número de intento', async () => {
    const { store, messenger, deps } = setup();
    const cap = await capture(store, 'algo');
    await notifyCaptureRetry(deps, cap.id, 2, 3);
    expect(messenger.messages).toHaveLength(1);
    expect(messenger.messages[0]).toMatchObject({
      chatId: CHAT,
      messageId: 777,
      edited: true,
      text: '⏳ La IA está demorada, reintentando (2/3)...',
    });
  });

  it('notifyCaptureRetry no hace nada si no hay status_message_id', async () => {
    const { store, messenger, deps } = setup();
    const cap = await store.createCapture(
      { source: 'telegram', external_message_ids: ['9'], raw_text: 'x', forwarded_meta: { chat_id: CHAT, overrides: {} } },
      [],
    );
    await notifyCaptureRetry(deps, cap.id, 2, 3);
    expect(messenger.messages).toHaveLength(0);
  });
});
