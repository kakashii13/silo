import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../src/components/Toast';
import { AppProvider } from '../src/lib/app';
import { SiloProvider } from '../src/lib/silo';
import {
  asistenteRefreshDelay,
  buildOngoingEncargos,
  buildPendingDecisions,
  buildPreviousContext,
  classifyInput,
  greetingForHour,
  PREVIOUS_MAX,
  resolveWriteScope,
  type AsistenteData,
  type ConversationTurn,
} from '../src/lib/asistente';
import type { EncargoSummary } from '../src/lib/encargos';
import type { Item, Overview } from '../src/lib/types';
import { Asistente } from '../src/views/Asistente';

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeItem(patch: Partial<Item> = {}): Item {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    capture_id: null,
    scope: 'personal',
    kind: 'note',
    status: 'needs_review',
    title: 'Revisar comprobante',
    summary: null,
    body_md: null,
    project_id: null,
    tags: [],
    people: [],
    priority: 'normal',
    due_at: null,
    remind_at: null,
    confidence: 0.4,
    created_at: '2026-12-20T10:00:00Z',
    updated_at: '2026-12-21T12:00:00Z',
    ...patch,
  };
}

function makeEncargo(patch: Partial<EncargoSummary> = {}): EncargoSummary {
  return {
    id: 'enc-1',
    area: 'personal',
    kind: 'compare_prices',
    title: 'Comparar monitor 27 pulgadas',
    status: 'waiting',
    note: 'Falta confirmar resolución',
    stepsDone: 1,
    stepsTotal: 3,
    createdAt: '2026-12-21T10:00:00Z',
    updatedAt: '2026-12-21T13:00:00Z',
    ...patch,
  };
}

describe('clasificación de entrada única', () => {
  it('ignora entradas vacías', () => {
    expect(classifyInput('   ')).toBeNull();
    expect(classifyInput('Nota:   ')).toBeNull();
  });

  it('reconoce prefijos explícitos de nota, tarea, encargo y pregunta', () => {
    expect(classifyInput('Nota: comprar café')).toEqual({
      kind: 'save_note',
      text: 'comprar café',
      explicit: true,
      privateFlag: false,
    });
    expect(classifyInput('t: llamar al estudio')).toEqual({
      kind: 'save_task',
      text: 'llamar al estudio',
      explicit: true,
      privateFlag: false,
    });
    expect(classifyInput('Encargo: silla ergonómica hasta 400000')).toEqual({
      kind: 'open_encargo',
      text: 'silla ergonómica hasta 400000',
      explicit: true,
      privateFlag: false,
    });
    expect(classifyInput('Preguntar: qué vencimientos tengo')).toEqual({
      kind: 'ask',
      text: 'qué vencimientos tengo',
      explicit: true,
      privateFlag: false,
    });
  });

  it('extrae hints de ámbito w: y p:', () => {
    expect(classifyInput('w: Tarea: enviar informe')).toEqual({
      kind: 'save_task',
      text: 'enviar informe',
      explicit: true,
      privateFlag: false,
      scopeHint: 'work',
    });
    expect(classifyInput('p: Nota: idea de regalo')).toEqual({
      kind: 'save_note',
      text: 'idea de regalo',
      explicit: true,
      privateFlag: false,
      scopeHint: 'personal',
    });
  });

  it('detecta preguntas naturales y repreguntas en hilo activo', () => {
    expect(classifyInput('¿Qué tareas tengo para hoy?')).toMatchObject({ kind: 'ask', explicit: false });
    expect(classifyInput('Cómo quedó el presupuesto')).toMatchObject({ kind: 'ask', explicit: false });
    expect(classifyInput('y el segundo punto', false)?.kind).toBe('ambiguous');
    expect(classifyInput('y el segundo punto', true)).toMatchObject({ kind: 'ask', text: 'y el segundo punto' });
  });

  it('detecta intención de comparar precios como encargo', () => {
    expect(classifyInput('Comparar precios de auricular inalámbrico')).toMatchObject({
      kind: 'open_encargo',
      explicit: false,
    });
  });

  it('exige acciones explícitas ante ambigüedad o capacidades no soportadas', () => {
    const amb = classifyInput('Presupuesto diciembre');
    expect(amb).toMatchObject({
      kind: 'ambiguous',
      reason: 'unclear_intent',
      suggested: ['ask', 'save_note', 'save_task', 'open_encargo'],
    });

    const unsupported = classifyInput('Comprame un pasaje a Córdoba');
    expect(unsupported).toMatchObject({
      kind: 'ambiguous',
      reason: 'unsupported_action',
      suggested: ['save_task', 'open_encargo', 'ask'],
    });
    if (unsupported?.kind === 'ambiguous') {
      expect(unsupported.capabilityNote).toContain('no compra');
    }
  });

  it('cuida #privado evitando envío automático a IA', () => {
    for (const text of ['Pregunta: #privado ¿qué pasó?', 'Encargo: MacBook #privado.', 'w:#privado comparar precios', 'Pregunta: datos #privada']) {
      expect(classifyInput(text)).toMatchObject({ kind: 'ambiguous', suggested: ['save_note', 'save_task'] });
    }
    const priv = classifyInput('clave del router #privado');
    expect(priv).toMatchObject({
      kind: 'ambiguous',
      privateFlag: true,
      suggested: ['save_note', 'save_task'],
    });

    const explicitPriv = classifyInput('Nota: clave del router #privado');
    expect(explicitPriv).toMatchObject({
      kind: 'save_note',
      privateFlag: true,
    });
  });
});

describe('ámbito y contexto de repregunta', () => {
  it('exige ámbito concreto para escrituras cuando está en Todo', () => {
    expect(resolveWriteScope('all')).toBeNull();
    expect(resolveWriteScope('all', 'work')).toBe('work');
    expect(resolveWriteScope('personal')).toBe('personal');
    expect(resolveWriteScope('work', 'personal')).toBe('personal');
  });

  it('arma contexto previo acotado a PREVIOUS_MAX caracteres', () => {
    expect(buildPreviousContext([])).toBe('');
    const turns: ConversationTurn[] = [
      { id: '1', role: 'user', text: '¿Qué gastos tuve?', scope: 'personal' },
      { id: '2', role: 'assistant', text: 'A'.repeat(1200), scope: 'personal' },
    ];
    const prev = buildPreviousContext(turns);
    expect(prev.length).toBeLessThanOrEqual(PREVIOUS_MAX);
    expect(prev.length).toBe(PREVIOUS_MAX);
  });

  it('saluda según la hora', () => {
    expect(greetingForHour(8)).toBe('Buenos días');
    expect(greetingForHour(15)).toBe('Buenas tardes');
    expect(greetingForHour(22)).toBe('Buenas noches');
  });
});

describe('decisiones pendientes y encargos en curso', () => {
  it('ordena decisiones pendientes y genera enlaces al detalle compartido', () => {
    const review = makeItem({ id: '22222222-2222-4222-8222-222222222222', updated_at: '2026-12-21T14:00:00Z' });
    const waiting = makeEncargo({ id: 'enc-wait', area: 'work', status: 'waiting', updatedAt: '2026-12-21T13:00:00Z' });
    const running = makeEncargo({ id: 'enc-run', area: 'personal', status: 'running', updatedAt: '2026-12-21T15:00:00Z' });

    const decisions = buildPendingDecisions([review], [waiting, running]);
    expect(decisions).toHaveLength(2);
    expect(decisions[0]).toMatchObject({ kind: 'review', href: '#item/22222222-2222-4222-8222-222222222222' });
    expect(decisions[1]).toMatchObject({ kind: 'encargo', href: '#encargos/work/enc-wait', area: 'work' });

    const ongoing = buildOngoingEncargos([waiting, running]);
    expect(ongoing.map((e) => e.id)).toEqual(['enc-run']);
  });

  it('calcula refresco automático según estado de encargos', () => {
    const overview: Overview = {
      timezone: 'America/Argentina/Buenos_Aires',
      now: '2026-12-21T15:00:00Z',
      dayStart: '2026-12-21T03:00:00Z',
      mutedUntil: null,
      stats: { openTasks: 0, needsReview: 0, doneToday: 0, totalActive: 0 },
      dueItems: [],
      projects: [],
    };
    const data = (statuses: EncargoSummary['status'][]): AsistenteData => ({
      overview,
      reviewItems: [],
      encargos: statuses.map((status, i) => makeEncargo({ id: `e-${i}`, status })),
      encargosUnavailable: false,
    });
    expect(asistenteRefreshDelay(data(['running']))).toBe(3000);
    expect(asistenteRefreshDelay(data(['waiting']))).toBe(15000);
    expect(asistenteRefreshDelay(data(['done']))).toBeNull();
  });
});

describe('render de Asistente', () => {
  it('monta sin props dentro de AppProvider sin ejecutar proveedores reales', () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const html = renderToStaticMarkup(
      <ToastProvider>
        <AppProvider auth={{ mode: 'off', authenticated: true }} onLogout={() => undefined}>
          <SiloProvider routeKey="asistente" scope="all" base={null}>
            <Asistente />
          </SiloProvider>
        </AppProvider>
      </ToastProvider>,
    );

    expect(html).toContain('Cargando asistente');
    expect(html).not.toMatch(/Martín|MacBook Air M4|Vacaciones en Brasil|Mati\b/);
    // En SSR (renderToStaticMarkup) no corren efectos ni llamadas a proveedores.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
