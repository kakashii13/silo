// Estado global del sistema (no depende del ámbito activo). Se carga al montar y se actualiza a mano.
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { Badge, Button, ErrorBox, Loading, Meter } from './ui';

type System = {
  at: string;
  uptimeSec: number;
  cpuPercent: number | null;
  rssBytes: number;
  disk: { total: number; free: number } | null;
  dbBytes: number | null;
  queue: boolean;
  telegram: boolean;
  google: { scope: 'work' | 'personal'; services: string[]; calendarWrite: boolean; gmailWrite: boolean }[] | null;
  backups: { count: number; latest: string | null; bytes: number; retentionDays: number } | null;
  ai: { operation: string; model: string; calls: number; errors: number; input: number; output: number; unknown: number; usd: number | null }[] | null;
  aiTasks: {
    today: PeriodTaskStats;
    month: PeriodTaskStats;
    causes: { model: string; cause: string; attempts: number }[];
    ratings?: { model: string; up: number; down: number }[];
  } | null;
  aiBudget: { limitUsd: number; spent: number; uncertain: number; held: number; refused: boolean } | null;
  jobs: { name: string; state: string; at: string }[] | null;
  briefs: { kind: string; at: string; state: string; attempts: number }[] | null;
  reminders: { pending: number; sent: number; failed: number } | null;
};

type PeriodTaskStats = {
  tasks: number;
  resolved: number;
  failed: number;
  attempts: number;
  retries: number;
  usd: number;
  unknownCost: number;
  p50Ms: number | null;
  p95Ms: number | null;
};

const num = new Intl.NumberFormat('es');
const usd = new Intl.NumberFormat('es', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });

function bytes(n: number | null | undefined): string {
  if (n == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i ? 1 : 0)} ${u[i]}`;
}

function uptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

function when(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' });
}

const BAD = /fail|error|cancel/i;
const GOOD = /^(sent|completed|complete|success|ok)$/i;
function tone(state: string): 'danger' | 'ok' | 'warn' | 'neutral' {
  return BAD.test(state) ? (/cancel/i.test(state) ? 'neutral' : 'danger') : GOOD.test(state) ? 'ok' : /pending|active|retry|created/i.test(state) ? 'warn' : 'neutral';
}

const NAMES: Record<string,string> = {
  'dispatch-reminders':'Recordatorios', 'daily-backup':'Respaldo diario', 'morning-briefing':'Informe matinal',
  'evening-review':'Cierre del día', 'weekly-review':'Revisión semanal', 'process-capture':'Capturas',
  classify:'Clasificación', interpretEdit:'Correcciones', answer:'Respuestas', 'embed-document':'Indexación', 'embed-query':'Búsqueda',
  combined:'Síntesis combinada', combined_initial:'Síntesis inicial', combined_retry:'Reintento de síntesis',
};
const CAUSES: Record<string, string> = {
  timeout: 'Tiempo agotado',
  rate_limit: 'Límite de cuota',
  server: 'Error del proveedor',
  network: 'Error de red',
  auth: 'Autenticación',
  model_not_found: 'Modelo no disponible',
  bad_request: 'Pedido inválido',
  invalid_output: 'Respuesta inválida',
  budget: 'Límite de gasto',
  unknown: 'Desconocido',
};
const STATE: Record<string, string> = { created:'en cola', completed:'completado', active:'en curso', retry:'reintento', pending: 'pendiente', sent: 'enviado', cancelled: 'cancelado', failed: 'fallido' };
const KIND: Record<string, string> = { slot: 'Franja', meeting: 'Reunión' };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="silo-section-title">{title}</h3>
      {children}
    </section>
  );
}

function Stat({ label, value, hint, meter }: { label: string; value: ReactNode; hint?: string; meter?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5">
      <dt className="text-fg-2">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
      {hint ? <dd className="w-full text-xs text-fg-3 tabular-nums">{hint}</dd> : null}
      {meter ? <dd className="mt-1 w-full">{meter}</dd> : null}
    </div>
  );
}

const none = <p className="text-fg-3">Sin datos.</p>;

function rate(p: PeriodTaskStats): string {
  return p.tasks === 0 ? '—' : `${Math.round((p.resolved / p.tasks) * 100)} %`;
}

function ms(v: number | null): string {
  return v == null ? '—' : `${num.format(Math.round(v))} ms`;
}

function costLabel(p: PeriodTaskStats): string {
  return `${usd.format(p.usd)}${p.unknownCost > 0 ? ' (parcial)' : ''}`;
}

export function SystemPanel() {
  const [data, set] = useState<System | null>(null);
  const [error, fail] = useState('');
  const [busy, lock] = useState(false);
  const alive = useRef(true);
  const load = useCallback(async () => {
    lock(true);
    fail('');
    try {
      const r = await api<System>('/system');
      if (alive.current) set(r);
    } catch (e) {
      if (alive.current) fail((e as Error).message);
    } finally {
      if (alive.current) lock(false);
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  const used = data?.disk ? data.disk.total - data.disk.free : null;
  const aiTotal = data?.ai?.reduce((s, r) => (r.usd == null ? s : s + r.usd), 0);
  const aiPartial = data?.ai?.some((r) => r.usd == null || r.unknown > 0);

  return (
    <div className="flex min-w-0 flex-col gap-6 text-sm" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-fg-3" aria-live="polite">
          {data ? `Estado global · ${when(data.at)}` : 'Estado global del servidor'}
        </p>
        <Button size="sm" variant="ghost" icon={RefreshCw} loading={busy} onClick={() => void load()}>
          Actualizar
        </Button>
      </div>
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {!data && busy ? <Loading label="Leyendo estado…" /> : null}
      {data ? (
        <>
          <Section title="Servidor">
            <dl className="silo-list">
              <Stat label="Activo" value={uptime(data.uptimeSec)} />
              <Stat label="CPU proceso" value={data.cpuPercent == null ? '—' : `${data.cpuPercent.toFixed(1)} %`} hint="100 % = un núcleo" />
              <Stat label="Memoria" value={bytes(data.rssBytes)} />
              <Stat
                label="Disco"
                value={data.disk && used != null ? `${bytes(used)} / ${bytes(data.disk.total)}` : '—'}
                hint={data.disk ? `${bytes(data.disk.free)} libres` : undefined}
                meter={data.disk && used != null ? <Meter label="Disco usado" value={used} max={data.disk.total} tone={data.disk.free < data.disk.total * 0.1 ? 'danger' : 'accent'} /> : undefined}
              />
              <Stat label="Base de datos" value={bytes(data.dbBytes)} />
              <Stat
                label="Respaldos"
                value={data.backups ? `${data.backups.count} · ${bytes(data.backups.bytes)}` : '—'}
                hint={data.backups ? `Último: ${when(data.backups.latest)} · retención ${data.backups.retentionDays} d` : undefined}
              />
            </dl>
          </Section>

          <Section title="Servicios">
            <div className="flex flex-wrap gap-1.5">
              <Badge tone={data.queue ? 'ok' : 'danger'}>Cola {data.queue ? 'activa' : 'inactiva'}</Badge>
              <Badge tone={data.telegram ? 'ok' : 'neutral'}>Telegram {data.telegram ? 'configurado' : 'sin configurar'}</Badge>
              {data.reminders ? (
                <>
                  <Badge tone="warn">{num.format(data.reminders.pending)} recordatorios pendientes</Badge>
                  <Badge tone="ok">{num.format(data.reminders.sent)} enviados</Badge>
                  <Badge tone={data.reminders.failed ? 'danger' : 'neutral'}>{num.format(data.reminders.failed)} fallidos</Badge>
                </>
              ) : null}
            </div>
            {data.google?.length ? (
              <ul className="silo-list">
                {data.google.map((g, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-1.5 py-2.5">
                    <Badge tone={g.scope}>{g.scope === 'work' ? 'Trabajo' : 'Personal'}</Badge>
                    <span className="text-fg-2">{g.services.join(', ') || 'sin servicios'}</span>
                    <span className="text-[0.75rem] text-fg-3">
                      {[g.calendarWrite && 'Editar eventos', g.gmailWrite && 'Crear borradores'].filter(Boolean).join(' · ') || (g.services.length ? 'Solo lectura' : '')}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-fg-3">{data.google === null ? 'Google no disponible.' : 'Google sin vinculaciones.'}</p>
            )}
            <p className="text-[0.75rem] text-fg-3">Se muestran los permisos registrados. Para verificar su vigencia, abrí Google.</p>
          </Section>

          <Section title="IA · últimos 30 días">
            <p className="text-xs text-fg-3">Desde la activación, en días UTC. Estimación en USD a precios de referencia, sin descuentos ni cuotas gratuitas.</p>
            {data.aiBudget ? <Meter label="Límite de IA usado este mes" value={data.aiBudget.spent + data.aiBudget.uncertain} max={data.aiBudget.limitUsd} tone={data.aiBudget.refused ? 'danger' : 'accent'} /> : null}
            {data.aiBudget ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={data.aiBudget.refused ? 'danger' : data.aiBudget.spent + data.aiBudget.uncertain >= data.aiBudget.limitUsd * 0.8 ? 'warn' : 'ok'}>
                  Límite del mes: {usd.format(data.aiBudget.spent + data.aiBudget.uncertain)} de {usd.format(data.aiBudget.limitUsd)}
                </Badge>
                {data.aiBudget.uncertain ? <span className="text-xs text-fg-3">Incluye {usd.format(data.aiBudget.uncertain)} de llamadas sin consumo informado</span> : null}
                {data.aiBudget.refused ? <span className="text-xs text-danger">Este mes se pausaron llamadas por el límite</span> : null}
              </div>
            ) : null}
            {data.aiTasks ? (
              <div className="flex flex-col gap-2">
                <dl className="silo-list">
                  <Stat
                    label="Consumo hoy (UTC)"
                    value={costLabel(data.aiTasks.today)}
                    hint={`${num.format(data.aiTasks.today.tasks)} tareas · ${num.format(data.aiTasks.today.attempts)} intentos${data.aiTasks.today.unknownCost ? ` · ${num.format(data.aiTasks.today.unknownCost)} sin costo` : ''}`}
                  />
                  <Stat
                    label="Consumo mes (UTC)"
                    value={costLabel(data.aiTasks.month)}
                    hint={`${num.format(data.aiTasks.month.tasks)} tareas · ${num.format(data.aiTasks.month.attempts)} intentos${data.aiTasks.month.unknownCost ? ` · ${num.format(data.aiTasks.month.unknownCost)} sin costo` : ''}`}
                  />
                  <Stat
                    label="Tareas resueltas"
                    value={`${rate(data.aiTasks.today)} · ${rate(data.aiTasks.month)}`}
                    hint={`Hoy ${num.format(data.aiTasks.today.resolved)}/${num.format(data.aiTasks.today.tasks)} · Mes ${num.format(data.aiTasks.month.resolved)}/${num.format(data.aiTasks.month.tasks)}`}
                  />
                  <Stat
                    label="Reintentos (hoy / mes)"
                    value={`${num.format(data.aiTasks.today.retries)} / ${num.format(data.aiTasks.month.retries)}`}
                  />
                  <Stat
                    label="Latencia p50 / p95 (mes)"
                    value={`${ms(data.aiTasks.month.p50Ms)} / ${ms(data.aiTasks.month.p95Ms)}`}
                    hint={`Hoy: ${ms(data.aiTasks.today.p50Ms)} / ${ms(data.aiTasks.today.p95Ms)}`}
                  />
                </dl>
                {data.aiTasks.causes.length ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-fg-3">Fallos (7 d):</span>
                    {data.aiTasks.causes.map((c, i) => (
                      <Badge key={i} tone="danger" title={`${c.model} · ${c.cause}`}>
                        {CAUSES[c.cause] ?? c.cause} · {c.model} ({num.format(c.attempts)})
                      </Badge>
                    ))}
                  </div>
                ) : null}
                {data.aiTasks.ratings?.length ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-fg-3">Valoraciones (30 d):</span>
                    {data.aiTasks.ratings.map((r) => (
                      <Badge key={r.model} tone={r.down > r.up ? 'warn' : 'neutral'} title={`${r.model}: ${r.up} positivas, ${r.down} negativas`}>
                        {r.model} · 👍 {num.format(r.up)} / 👎 {num.format(r.down)}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {data.ai?.length ? (
              <div className="silo-table-wrap" tabIndex={0} role="region" aria-label="Uso de IA por operación">
                <table className="silo-table min-w-[28rem] tabular-nums">
                  <caption className="sr-only">Uso de IA por operación y modelo</caption>
                  <thead>
                    <tr>
                      <th scope="col">Operación</th>
                      <th scope="col">Modelo</th>
                      <th scope="col" className="!text-right">Llamadas</th>
                      <th scope="col" className="!text-right">Tokens</th>
                      <th scope="col" className="!text-right">Coste</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.ai.map((r, i) => (
                      <tr key={i}>
                        <td>{NAMES[r.operation] ?? r.operation}</td>
                        <td className="max-w-[10rem] truncate text-fg-2" title={r.model}>{r.model}</td>
                        <td className="text-right">
                          {num.format(r.calls)}
                          {r.errors ? <span className="text-danger"> · {num.format(r.errors)} err</span> : null}
                        </td>
                        <td className="text-right" title={`Entrada ${num.format(r.input)} · salida ${num.format(r.output)}${r.unknown ? ` · ${num.format(r.unknown)} llamadas sin uso` : ''}`}>
                          {num.format(r.input + r.output)}
                        </td>
                        <td className="text-right">{r.usd == null ? <span className="text-fg-3">sin estimación</span> : usd.format(r.usd)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line-strong font-medium">
                      <td colSpan={4}>Total estimado{aiPartial ? ' (parcial)' : ''}</td>
                      <td className="text-right">{data.ai.some(r => r.usd != null) ? usd.format(aiTotal ?? 0) : 'Sin estimación'}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : (
              none
            )}
          </Section>

          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <Section title="Tareas programadas">
              {data.jobs?.length ? (
                <ul className="silo-list">
                  {data.jobs.map((j, i) => (
                    <li key={i} className="flex min-w-0 flex-wrap items-center gap-2 py-2.5">
                      <span className="min-w-0 flex-1 truncate" title={j.name}>{NAMES[j.name] ?? j.name}</span>
                      <Badge tone={tone(j.state)}>{STATE[j.state] ?? j.state}</Badge>
                      <time dateTime={j.at} className="shrink-0 text-[0.75rem] text-fg-3">{when(j.at)}</time>
                    </li>
                  ))}
                </ul>
              ) : (
                none
              )}
            </Section>
            <Section title="Resúmenes">
              {data.briefs?.length ? (
                <ul className="silo-list">
                  {data.briefs.map((b, i) => (
                    <li key={i} className="flex min-w-0 flex-wrap items-center gap-2 py-2.5">
                      <span className="min-w-0 flex-1 truncate">
                        {KIND[b.kind] ?? b.kind}
                        {b.attempts > 1 ? <span className="text-fg-3"> · {b.attempts} intentos</span> : null}
                      </span>
                      <Badge tone={tone(b.state)}>{STATE[b.state] ?? b.state}</Badge>
                      <time dateTime={b.at} className="shrink-0 text-[0.75rem] text-fg-3">{when(b.at)}</time>
                    </li>
                  ))}
                </ul>
              ) : (
                none
              )}
            </Section>
          </div>
        </>
      ) : null}
    </div>
  );
}
