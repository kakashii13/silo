import { useState } from 'react';
import { toLocalInput } from '../lib/format';
import { Button } from './ui';

export function useDates(initial: string) {
  const [dateField, field] = useState(initial);
  const [from, start] = useState('');
  const [through, end] = useState('');
  const [preset, choose] = useState('');
  const active = !!(from || through || preset === 'none');
  const params = active ? { dateField, from, through, missing: preset === 'none' ? '1' : '' } : {};
  function select(value: string) {
    choose(value);
    const today = Date.parse(toLocalInput(new Date().toISOString()).slice(0, 10));
    const day = (n: number) => new Date(today + n * 86400000).toISOString().slice(0, 10);
    const monday = -((new Date(today).getUTCDay() + 6) % 7);
    const ranges: Record<string, number[]> = {
      today: [0, 0],
      yesterday: [-1, -1],
      tomorrow: [1, 1],
      week: [monday, monday + 6],
      past: [-6, 0],
      next: [0, 6],
      month: [-29, 0],
      future: [0, 29],
    };
    const range = ranges[value];
    start(range ? day(range[0]!) : '');
    end(range ? day(range[1]!) : '');
    if (value === 'none') field('due_at');
  }
  const reset = () => {
    select('');
    field(initial);
  };
  const controls = (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <select
        className="input max-w-44"
        aria-label="Fecha de"
        value={dateField}
        onChange={(e) => {
          if (preset === 'none') select('');
          field(e.target.value);
        }}
      >
        <option value="created_at">Creación</option>
        <option value="updated_at">Modificación</option>
        <option value="due_at">Vencimiento</option>
      </select>
      <select className="input max-w-48" aria-label="Período" value={preset} onChange={(e) => select(e.target.value)}>
        <option value="">Cualquier fecha</option>
        <option value="today">Hoy</option>
        <option value="yesterday">Ayer</option>
        <option value="tomorrow">Mañana</option>
        <option value="week">Esta semana</option>
        <option value="past">Últimos 7 días</option>
        <option value="month">Últimos 30 días</option>
        <option value="next">Próximos 7 días</option>
        <option value="future">Próximos 30 días</option>
        <option value="none">Sin vencimiento</option>
        <option value="custom">Personalizado</option>
      </select>
      {preset === 'custom' && (
        <>
          <label>
            Desde{' '}
            <input className="input" type="date" value={from} max={through} onChange={(e) => start(e.target.value)} />
          </label>
          <label>
            Hasta{' '}
            <input className="input" type="date" value={through} min={from} onChange={(e) => end(e.target.value)} />
          </label>
        </>
      )}
      {preset && (
        <Button size="sm" variant="ghost" onClick={reset}>
          Quitar fecha
        </Button>
      )}
    </div>
  );
  return { params, active, controls, reset, key: JSON.stringify(params) };
}
