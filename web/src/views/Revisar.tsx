import { useDates } from '../components/Dates';
// Vista Revisar: triage rápido de capturas con baja confianza.
import { Archive, Check, CheckCheck, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { ItemMeta } from '../components/ItemCard';
import { useToast, type ToastAction } from '../components/Toast';
import { Button, cx, Empty, ErrorBox, Loading, Pill } from '../components/ui';
import { api, patchItem, qs } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { KIND_LABELS, REVIEW_DATES, SCOPE_LABELS } from '../lib/format';
import { openItem } from '../lib/router';
import type { Item, ItemPatch, Kind } from '../lib/types';

function ReviewCard({ initial }: { initial: Item }) {
  const { projects, bump } = useApp();
  const { toast, toastError } = useToast();
  const [item, setItem] = useState(initial);
  const [leaving, setLeaving] = useState(false);

  const undoTo = (status: Item['status']): ToastAction => ({
    label: 'Deshacer',
    run: async () => {
      try {
        await patchItem(item.id, { status });
        toast('Restaurado');
        bump();
      } catch (err) {
        toastError(err);
      }
    },
  });

  const apply = async (body: ItemPatch, message: string, opts: { remove?: boolean; undo?: ToastAction } = {}) => {
    try {
      const res = await patchItem(item.id, body);
      setItem(res.item);
      toast(message, opts.undo);
      if (opts.remove || res.item.status !== 'needs_review') {
        setLeaving(true);
        window.setTimeout(bump, 220);
      }
    } catch (err) {
      toastError(err);
    }
  };

  const summary = item.summary && item.summary.trim() !== item.title.trim() ? item.summary : null;

  return (
    <article className={cx('rounded-xl border border-line bg-surface p-4 transition', leaving && 'card-leaving')}>
      <div role="link" tabIndex={0} className="cursor-pointer outline-none" onClick={() => openItem(item.id)} onKeyDown={(e) => e.key === 'Enter' && openItem(item.id)}>
        <div className="leading-snug font-medium text-fg">{item.title}</div>
        {summary ? <div className="mt-0.5 line-clamp-2 text-[0.85rem] text-fg-2">{summary}</div> : null}
        <ItemMeta item={item} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {(['work', 'personal'] as const).map((sc) => (
          <Pill key={sc} active={item.scope === sc} onClick={() => void apply({ scope: sc }, SCOPE_LABELS[sc])}>
            {SCOPE_LABELS[sc]}
          </Pill>
        ))}
        <select className="input h-8 w-auto py-0 text-[0.82rem]" aria-label="Tipo" value={item.kind} onChange={(e) => void apply({ kind: e.target.value as Kind }, 'Tipo actualizado')}>
          {Object.entries(KIND_LABELS).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select className="input h-8 w-auto max-w-[14rem] py-0 text-[0.82rem]" aria-label="Proyecto" value={item.project_id ?? ''} onChange={(e) => void apply({ project_id: e.target.value || null }, 'Proyecto actualizado')}>
          <option value="">Sin proyecto</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {SCOPE_LABELS[p.scope]}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {REVIEW_DATES.map(([opt, label]) => (
          <button key={opt} type="button" className="h-7 rounded-full border border-line px-2.5 text-[0.78rem] text-fg-2 hover:border-line-strong hover:text-fg" onClick={() => void apply({ quickDate: opt }, opt === 'none' ? 'Sin fecha' : label)}>
            {label}
          </button>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2 border-t border-line pt-3">
        <Button size="sm" variant="primary" icon={ThumbsUp} onClick={() => void apply({ confirm: true }, 'Confirmado', { remove: true })}>
          Confirmar
        </Button>
        <Button size="sm" icon={Check} onClick={() => void apply({ status: 'done' }, 'Hecho', { remove: true, undo: undoTo('needs_review') })}>
          Hecho
        </Button>
        <span className="flex-1" />
        <Button size="sm" variant="danger" icon={Archive} onClick={() => void apply({ status: 'archived' }, 'Archivado', { remove: true, undo: undoTo('needs_review') })}>
          Archivar
        </Button>
      </div>
    </article>
  );
}

export function Revisar() {
  const { scopeParam, version } = useApp();
  const dates = useDates('created_at');
  const { data, error, loading } = useAsync(() => api<{ items: Item[] }>(`/items${qs({ ...dates.params, view: 'revisar', scope: scopeParam, limit: 50 })}`), [scopeParam, version, dates.key]);
  if (error && !data) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return loading ? <Loading /> : null;
  if (!data.items.length) return <>{dates.controls}<Empty icon={CheckCheck} title="No hay nada para revisar" /></>;
  return (
    <div className="flex flex-col gap-3">
      {dates.controls}
      <p className="text-sm text-fg-3">Confirmá o corregí lo que la IA no tenía claro. Cada corrección le enseña a Silo.</p>
      {data.items.map((i) => (
        <ReviewCard key={`${i.id}:${i.updated_at}`} initial={i} />
      ))}
    </div>
  );
}
