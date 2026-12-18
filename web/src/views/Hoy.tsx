import { Station } from '../components/Station';
// Vista Hoy: KPIs, banner de revisión, vencidos y de hoy agrupados por ámbito.
import { ArrowRight, CheckCircle2, CircleDot, Inbox, Sun } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect } from 'react';
import { GroupedByScope } from '../components/ItemCard';
import { Empty, ErrorBox, Loading, SectionHead } from '../components/ui';
import { api, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { itemDate } from '../lib/format';
import type { Overview } from '../lib/types';

function Kpi({ icon: Icon, value, label, tone }: { icon: LucideIcon; value: number; label: string; tone: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-surface px-3 py-3 sm:px-4 sm:py-3.5">
      <div className="flex items-center gap-1.5 truncate text-[0.75rem] font-medium text-fg-3 sm:text-[0.78rem]">
        <Icon className={`hidden size-3.5 shrink-0 sm:block ${tone}`} aria-hidden />
        {label}
      </div>
      <div className="mt-1 text-[1.7rem] leading-none font-semibold tracking-tight text-fg tabular-nums">{value}</div>
    </div>
  );
}

export function Hoy() {
  const { scopeParam, version, applyOverview } = useApp();
  const { data, error, loading } = useAsync(() => api<Overview>(`/overview${qs({ scope: scopeParam })}`), [scopeParam, version]);

  useEffect(() => {
    if (data) applyOverview(data);
  }, [data, applyOverview]);

  if (error && !data) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return loading ? <Loading /> : null;

  const now = Date.now();
  const overdue = data.dueItems.filter((i) => new Date(itemDate(i) ?? 0).getTime() < now);
  const today = data.dueItems.filter((i) => new Date(itemDate(i) ?? 0).getTime() >= now);

  return (
    <div className="flex flex-col gap-7">
      <Station key={scopeParam} />
      <div className="grid grid-cols-3 gap-2.5">
        <Kpi icon={CircleDot} value={data.stats.openTasks} label="Abiertas" tone="text-accent" />
        <Kpi icon={CheckCircle2} value={data.stats.doneToday} label="Hechas hoy" tone="text-ok" />
        <Kpi icon={Inbox} value={data.stats.needsReview} label="Para revisar" tone="text-warn" />
      </div>
      {data.stats.needsReview > 0 ? (
        <a href="#revisar" className="group flex items-center gap-3 rounded-xl border border-warn/30 bg-warn/8 px-4 py-3 text-sm text-fg hover:border-warn/50">
          <Inbox className="size-4 text-warn" aria-hidden />
          <span className="flex-1">
            {data.stats.needsReview} {data.stats.needsReview === 1 ? 'captura' : 'capturas'} para revisar
          </span>
          <span className="inline-flex items-center gap-1 font-medium text-warn">
            Revisar <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
          </span>
        </a>
      ) : null}
      {!overdue.length && !today.length ? (
        <Empty icon={Sun} title="Nada vencido ni para hoy">
          ¡Día libre! Capturá algo con <kbd>N</kbd> cuando lo necesites.
        </Empty>
      ) : null}
      {overdue.length ? (
        <section>
          <SectionHead title="Vencidos" count={overdue.length} tone="danger" />
          <GroupedByScope items={overdue} />
        </section>
      ) : null}
      {today.length ? (
        <section>
          <SectionHead title="Hoy" count={today.length} />
          <GroupedByScope items={today} />
        </section>
      ) : null}
    </div>
  );
}
