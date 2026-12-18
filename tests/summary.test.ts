import { expect, it } from 'vitest';
import { normalizeSummary, spokenSummary, telegramSummary } from '../src/summary.js';

it('normaliza los títulos de los resúmenes y limpia la lectura', () => {
  expect(normalizeSummary('**resumen  ** y ** otro **')).toBe('**resumen** y **otro**');
  expect(spokenSummary('**Resumen**\n- Revisar [1]')).toBe('Resumen\nRevisar ');
});
it('escapa HTML de los correos en Telegram', () => {
  expect(telegramSummary('**Resumen  **\n- <b> &')).toEqual(['<b>Resumen</b>\n• &lt;b&gt; &amp;']);
  expect(telegramSummary('&'.repeat(5000)).every(part => part.length < 4096)).toBe(true);
});
