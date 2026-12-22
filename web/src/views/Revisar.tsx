// Vista Revisar: triage rápido de capturas con baja confianza.
import { Archive, Check, CheckCheck, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { useDates } from '../components/Dates';
import { ClearFilters, useFilterPanel } from '../components/Filters';
import { ItemMeta } from '../components/ItemCard';
import { LoadMoreFooter } from '../components/KnowledgeCard';
import { PagedState } from '../components/LoadState';
import { useToast, type ToastAction } from '../components/Toast';
import { Button, cx, Empty, Pill } from '../components/ui';
import { patchItem } from '../lib/api';
import { useApp } from '../lib/app';
import { KIND_LABELS, REVIEW_DATES, SCOPE_LABELS } from '../lib/format';
import { usePagedItems } from '../lib/paged';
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
    <article className={cx('py-4 transition', leaving && 'card-leaving')}>
      <div role="link" tabIndex={0} className="cursor-pointer hover:text-accent" onClick={() => openItem(item.id)} onKeyDown={(e) => e.key === 'Enter' && openItem(item.id)}>
        <div className="leading-snug font-semibold break-words">{item.title}</div>
        {summary ? <div className="mt-0.5 line-clamp-2 text-[0.85rem] text-fg-2">{summary}</div> : null}
        {/* Ámbito, tipo y proyecto ya se ven en los controles de abajo. */}
        <ItemMeta item={item} showKind={false} showScope={false} showProject={false} showReview={false} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Ámbito" className="flex gap-1.5">
          {(['work', 'personal'] as const).map((sc) => (
            <Pill key={sc} active={item.scope === sc} onClick={() => void apply({ scope: sc }, SCOPE_LABELS[sc])}>
              {SCOPE_LABELS[sc]}
            </Pill>
          ))}
        </div>
        <select className="input w-auto" aria-label="Tipo" value={item.kind} onChange={(e) => void apply({ kind: e.target.value as Kind }, 'Tipo actualizado')}>
          {Object.entries(KIND_LABELS).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select className="input w-auto max-w-full sm:max-w-[14rem]" aria-label="Proyecto" value={item.project_id ?? ''} onChange={(e) => void apply({ project_id: e.target.value || null }, 'Proyecto actualizado')}>
          <option value="">Sin proyecto</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {SCOPE_LABELS[p.scope]}
            </option>
          ))}
        </select>
      </div>
      <div role="group" aria-label="Fecha" className="mt-2 flex flex-wrap gap-1.5">
        {REVIEW_DATES.map(([opt, label]) => (
          <button key={opt} type="button" className="silo-chip" onClick={() => void apply({ quickDate: opt }, opt === 'none' ? 'Sin fecha' : label)}>
            {label}
          </button>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Button size="sm" variant="tint" icon={ThumbsUp} onClick={() => void apply({ confirm: true }, 'Confirmado', { remove: true })}>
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
  const { scopeParam } = useApp();
  const dates = useDates('created_at');
  const filters = useFilterPanel(dates.active ? 1 : 0);
  const paged = usePagedItems({ ...dates.params, view: 'revisar', scope: scopeParam }, 50);
  const items = paged.items;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 basis-56 text-sm text-fg-3">Confirmá o corregí lo que la IA no tenía claro. Cada corrección le enseña a Silo.</p>
        {dates.active ? <ClearFilters onClick={dates.reset} /> : null}
        {filters.button}
      </div>
      {filters.panel(dates.controls)}
      <PagedState paged={paged} />
      {items?.length ? (
        <ul className="silo-list">
          {items.map((i) => (
            <li key={`${i.id}:${i.updated_at}`}>
              <ReviewCard initial={i} />
            </li>
          ))}
        </ul>
      ) : null}
      {items && !items.length ? <Empty icon={CheckCheck} title={dates.active ? 'Nada para revisar en esas fechas' : 'No hay nada para revisar'} /> : null}
      <LoadMoreFooter shown={items?.length ?? 0} total={paged.total} hasMore={paged.hasMore} loading={paged.loadingMore} onMore={paged.loadMore} />
    </div>
  );
}
