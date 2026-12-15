import { describe, expect, it } from 'vitest';
import { parseProjectCommand, parseScopeArg, parseSilenceArg, slugify } from '../src/bot/commands.js';
import { buildGcalUrl, cb, escapeHtml, parseCallback, receiptKeyboard, receiptText } from '../src/bot/format.js';
import { loadConfig } from '../src/config.js';
import { htmlToReadable } from '../src/extract/links.js';
import { buildUploadRelativePath, sanitizeFilename } from '../src/extract/files.js';
import { makeItem } from './helpers/fakes.js';

const TZ = 'America/Argentina/Buenos_Aires';
const ID = '123e4567-e89b-12d3-a456-426614174000';

describe('callback data', () => {
  it('ida y vuelta para todas las acciones y siempre ≤ 64 bytes', () => {
    const all = [
      cb.toggleScope(ID),
      cb.setScope('work', ID),
      cb.kindMenu(ID),
      cb.setKind('reminder', ID),
      cb.dateMenu(ID),
      cb.setDate('today18', ID),
      cb.snooze('p1w', ID),
      cb.done(ID),
      cb.delete(ID),
      cb.undo(ID),
      cb.confirm(ID),
      cb.back(ID),
    ];
    for (const data of all) {
      expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
      expect(parseCallback(data)?.itemId).toBe(ID);
    }
    expect(parseCallback(cb.setKind('reminder', ID))).toEqual({ action: 'setKind', kind: 'reminder', itemId: ID });
    expect(parseCallback(cb.setDate('mon9', ID))).toEqual({ action: 'setDate', option: 'mon9', itemId: ID });
  });

  it('rechaza basura', () => {
    expect(parseCallback('zz:' + ID)).toBeNull();
    expect(parseCallback('dd:nope:' + ID)).toBeNull();
    expect(parseCallback('s:not-a-uuid')).toBeNull();
    expect(parseCallback(undefined)).toBeNull();
  });
});

describe('recibos', () => {
  const opts = { timezone: TZ, confidenceThreshold: 0.75, now: new Date('2026-12-15T13:00:00Z') };

  it('escapa HTML y muestra metadatos', () => {
    const item = makeItem({ title: 'Revisar <script> & co', scope: 'work', tags: ['ventas'], people: ['Ana'], due_at: new Date('2026-12-15T21:00:00Z'), priority: 'high' });
    const text = receiptText(item, opts);
    expect(text).toContain('Revisar &lt;script&gt; &amp; co');
    expect(text).toContain('💼 Trabajo · 📌 Tarea · 🗓 hoy 18:00 · 🔥 alta');
    expect(text).toContain('#ventas · 👤 Ana');
  });

  it('sin fecha no hay botón de GCal', () => {
    const texts = receiptKeyboard(makeItem(), opts).flat().map((b) => b.text);
    expect(texts).not.toContain('📅 GCal');
  });

  it('URL de Google Calendar con fechas UTC y zona', () => {
    const url = buildGcalUrl(makeItem({ title: 'Dentista', due_at: new Date('2026-12-18T13:00:00Z') }), TZ)!;
    expect(url).toContain('action=TEMPLATE');
    expect(url).toContain('dates=20261218T130000Z%2F20261218T133000Z');
    expect(url).toContain('text=Dentista');
  });

  it('archivado ofrece deshacer', () => {
    expect(receiptKeyboard(makeItem({ status: 'archived' }), opts)).toEqual([[{ text: '↩️ Deshacer', callback_data: expect.stringMatching(/^u:/) }]]);
  });

  it('escapeHtml', () => {
    expect(escapeHtml('<a>&')).toBe('&lt;a&gt;&amp;');
  });
});

describe('comandos', () => {
  it('/proyecto nuevo con alias entre corchetes o separados por coma', () => {
    expect(parseProjectCommand('nuevo trabajo Migración ERP [erp, SAP]')).toEqual({ scope: 'work', name: 'Migración ERP', slug: 'migracion-erp', aliases: ['erp', 'sap'] });
    expect(parseProjectCommand('nuevo personal Casa nueva mudanza,depto')).toEqual({ scope: 'personal', name: 'Casa nueva', slug: 'casa-nueva', aliases: ['mudanza', 'depto'] });
    expect(parseProjectCommand('nuevo work Huerta')).toEqual({ scope: 'work', name: 'Huerta', slug: 'huerta', aliases: [] });
    expect(parseProjectCommand('nuevo marte X')).toHaveProperty('error');
    expect(parseProjectCommand('borrar x')).toHaveProperty('error');
  });

  it('/silencio', () => {
    expect(parseSilenceArg('2')).toEqual({ hours: 2 });
    expect(parseSilenceArg('0')).toEqual({ hours: 0 });
    expect(parseSilenceArg('1,5h')).toEqual({ hours: 1.5 });
    expect(parseSilenceArg('90m')).toEqual({ hours: 1.5 });
    expect(parseSilenceArg('mucho')).toHaveProperty('error');
    expect(parseSilenceArg('')).toHaveProperty('error');
  });

  it('ámbitos y slugs', () => {
    expect(parseScopeArg('Trabajo')).toBe('work');
    expect(parseScopeArg('personal')).toBe('personal');
    expect(parseScopeArg('x')).toBeNull();
    expect(slugify('  Ñandú & Cía. 2027 ')).toBe('nandu-cia-2027');
  });
});

describe('archivos y links', () => {
  it('sanitiza nombres y arma rutas uploads/YYYY/MM/<id>_<nombre>', () => {
    expect(sanitizeFilename('../../etc/pass wd.pdf')).toBe('pass_wd.pdf');
    expect(sanitizeFilename('Factura Diciembre ñ.pdf')).toBe('Factura_Diciembre_n.pdf');
    expect(sanitizeFilename('')).toBe('archivo');
    expect(buildUploadRelativePath('a b.ogg', new Date('2026-03-05T00:00:00Z'), 'abcdef12-xxxx')).toBe('uploads/2026/03/abcdef12_a_b.ogg');
  });

  it('extrae texto legible de HTML con linkedom + Readability', () => {
    const paragraph = 'Este es un párrafo largo del artículo sobre productividad personal y segundo cerebro. '.repeat(8);
    const html = `<html><head><title>Mi post</title><meta name="description" content="desc"></head>
      <body><nav>menú</nav><article><h1>Mi post</h1><p>${paragraph}</p><p>${paragraph}</p></article><footer>pie</footer></body></html>`;
    const r = htmlToReadable(html);
    expect(r.title).toBe('Mi post');
    expect(r.text).toContain('segundo cerebro');
  });
});

describe('config', () => {
  const base = { TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJ', ALLOWED_TELEGRAM_USER_ID: '99', DATABASE_URL: 'postgres://x', GEMINI_API_KEY: 'k' };

  it('aplica defaults', () => {
    const cfg = loadConfig(base);
    expect(cfg).toMatchObject({ LLM_PROVIDER: 'gemini', PORT: 3100, BURST_WINDOW_MS: 8000, TIMEZONE: TZ, WORK_DAYS: [1, 2, 3, 4, 5], CONFIDENCE_THRESHOLD: 0.75, GEMINI_MODEL: 'gemini-3.5-flash' });
  });

  it('exige GEMINI_API_KEY con gemini pero no con ollama', () => {
    expect(() => loadConfig({ ...base, GEMINI_API_KEY: '' })).toThrow(/GEMINI_API_KEY/);
    expect(loadConfig({ ...base, GEMINI_API_KEY: '', LLM_PROVIDER: 'ollama' }).LLM_PROVIDER).toBe('ollama');
  });

  it('exige URL en modo webhook', () => {
    expect(() => loadConfig({ ...base, TELEGRAM_MODE: 'webhook' })).toThrow(/TELEGRAM_WEBHOOK_URL/);
  });
});
