import { Wallet } from 'lucide-react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button, IconButton, Meter, monthLabel, PageHeader, PeriodPicker, Pill, Row, Segmented, shiftMonth, visibleMonths } from '../src/components/ui';

const noop = () => undefined;

describe('período', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 21, 12));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cruza años en ambos sentidos', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-03', -15)).toBe('2024-12');
  });

  it('muestra los últimos meses y se corre solo si el elegido queda afuera', () => {
    expect(visibleMonths('2026-11', '2026-12', 3)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(visibleMonths('2026-10', '2026-12', 3)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(visibleMonths('2026-09', '2026-12', 3)).toEqual(['2026-07', '2026-08', '2026-09']);
    expect(visibleMonths('2027-02', '2026-12', 3)).toEqual(['2026-12', '2027-01', '2027-02']);
  });

  it('aclara el año solo cuando no es el actual', () => {
    expect(monthLabel('2026-12', '2026')).toBe('Diciembre');
    expect(monthLabel('2025-12', '2026')).toBe('Diciembre 2025');
  });

  it('marca el mes elegido y respeta los límites', () => {
    const out = renderToStaticMarkup(<PeriodPicker value="2026-12" max="2026-12" min="2026-11" onChange={noop} />);
    expect(out).toMatch(/aria-pressed="true"[^>]*>Diciembre</);
    expect(out).toContain('>Noviembre<');
    expect(out).not.toContain('Octubre');
    expect(out).toMatch(/<button[^>]*aria-label="Mes siguiente"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Mes siguiente"/);
    expect(out).not.toContain('type="month"');
    expect(renderToStaticMarkup(<PeriodPicker value="2026-12" onChange={noop} jump />)).toContain('type="month"');
  });
});

describe('componentes V3', () => {
  it('el encabezado usa h2 salvo pedido y omite lo vacío', () => {
    expect(renderToStaticMarkup(<PageHeader title="Finanzas" />)).toMatch(/<h2[^>]*>Finanzas<\/h2>/);
    expect(renderToStaticMarkup(<PageHeader title="Finanzas" />)).not.toContain('silo-eyebrow');
    expect(renderToStaticMarkup(<PageHeader level={1} title="Finanzas" />)).toContain('<h1');
  });

  it('la fila elige el elemento según su acción', () => {
    expect(renderToStaticMarkup(<Row title="A" href="#hoy" icon={Wallet} />)).toMatch(/^<a href="#hoy"/);
    expect(renderToStaticMarkup(<Row title="A" onClick={noop} selected />)).toMatch(/^<button type="button".*aria-pressed="true"/);
    expect(renderToStaticMarkup(<Row title="A" trailing={0} />)).toMatch(/^<div.*>0<\/span>/);
  });

  it('la barra acota valores inválidos', () => {
    const now = (value: number, max: number) => /aria-valuenow="(\d+)"/.exec(renderToStaticMarkup(<Meter label="x" value={value} max={max} />))?.[1];
    expect([now(5, 10), now(20, 10), now(-1, 10), now(5, 0), now(Number.NaN, 10)]).toEqual(['50', '100', '0', '0', '0']);
  });

  it('conserva las API existentes', () => {
    expect(renderToStaticMarkup(<Button loading className="w-full">Guardar</Button>)).toMatch(/type="button" disabled="" class="silo-btn silo-btn-secondary w-full"/);
    expect(renderToStaticMarkup(<IconButton icon={Wallet} label="Abrir" active />)).toMatch(/aria-label="Abrir" data-active="true"/);
    expect(renderToStaticMarkup(<Pill active onClick={noop}>Todo</Pill>)).toContain('aria-pressed="true"');
    expect(renderToStaticMarkup(<Segmented label="Vista" value="a" onChange={noop} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />)).toMatch(/aria-pressed="true"[^>]*>A<.*aria-pressed="false"[^>]*>B</);
  });
});
