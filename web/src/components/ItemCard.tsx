// Fila de ítem: check, título, resumen/extracto, metadatos y posponer discreto.
import { AlarmClock, AlertTriangle, CalendarDays, Check, Flame, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { patchItem } from '../lib/api';
import { useApp } from '../lib/app';
import { dayDiff, formatWhen, itemDate, KIND_LABELS, SCOPE_LABELS, SNOOZE_OPTIONS, snippet, truncate } from '../lib/format';
import { openItem } from '../lib/router';
import { useSelectionContext } from '../lib/selection';
import type { Item, QuickDate } from '../lib/types';
import { ProjectChip } from './KnowledgeCard';
import { useToast } from './Toast';
import { Badge, cx, KIND_ICONS, SCOPE_ICONS, SelectBox } from './ui';

export function ItemMeta({ item, showScope = true, showProject = true, showKind = true, showReview = true }: { item: Item; showScope?: boolean; showProject?: boolean; showKind?: boolean; showReview?: boolean }) {
  const { projectById } = useApp();
  const date = itemDate(item);
  const project = showProject ? projectById(item.project_id) : null;
  const KindIcon = KIND_ICONS[item.kind];
  const overdue = date ? new Date(date).getTime() < Date.now() && item.status !== 'done' : false;
  const today = date && !overdue ? dayDiff(new Date(date)) === 0 : false;
  const review = showReview && item.status === 'needs_review';
  if (!showKind && !showScope && !project && !date && item.priority !== 'high' && !review && !item.tags?.length) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.78rem] text-fg-3">
      {showKind ? (
        <span className="inline-flex items-center gap-1">
          <KindIcon className="size-3.5" aria-hidden />
          {KIND_LABELS[item.kind]}
        </span>
      ) : null}
      {showScope ? (
        <span className={cx('inline-flex items-center gap-1', item.scope === 'work' ? 'text-work' : 'text-personal')}>
          <span className={cx('size-1.5 rounded-full', item.scope === 'work' ? 'bg-work' : 'bg-personal')} aria-hidden />
          {SCOPE_LABELS[item.scope]}
        </span>
      ) : null}
      {project ? <ProjectChip project={project} className="max-w-[14rem]" /> : null}
      {date ? (
        <time dateTime={date} className={cx('inline-flex items-center gap-1 font-medium', overdue ? 'text-danger' : today ? 'text-warn' : 'text-fg-2')}>
          {overdue ? <AlertTriangle className="size-3.5" aria-hidden /> : <CalendarDays className="size-3.5" aria-hidden />}
          {formatWhen(date)}
        </time>
      ) : null}
      {item.priority === 'high' ? (
        <span className="inline-flex items-center gap-1 text-danger">
          <Flame className="size-3.5" aria-hidden />
          Alta
        </span>
      ) : null}
      {review ? <Badge tone="warn">Revisar</Badge> : null}
      {item.tags?.length ? <span className="min-w-0 truncate">{item.tags.map((t) => `#${t}`).join(' ')}</span> : null}
    </div>
  );
}

export function SnoozeMenu({ item, onDone }: { item: Item; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { toast, toastError } = useToast();
  const { bump } = useApp();

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const run = async (opt: QuickDate, label: string) => {
    setOpen(false);
    try {
      await patchItem(item.id, { snooze: opt });
      toast(`Pospuesto · ${label}`);
      bump();
      onDone();
    } catch (err) {
      toastError(err);
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        title="Posponer"
        aria-label="Posponer"
        aria-haspopup="menu"
        aria-expanded={open}
        data-snooze-trigger
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={cx(
          'grid size-11 place-items-center rounded-lg text-fg-3 transition hover:bg-hover hover:text-fg md:size-9 [@media(pointer:coarse)]:size-11',
          open ? 'bg-hover text-fg' : 'md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100',
        )}
      >
        <AlarmClock className="size-4" aria-hidden />
      </button>
      {open ? (
        <div role="menu" className="absolute top-9 right-0 z-30 w-44 rounded-xl border border-line bg-surface p-1 shadow-pop" onClick={(e) => e.stopPropagation()}>
          <div className="px-2.5 pt-1.5 pb-1 text-[0.72rem] font-semibold tracking-wide text-fg-3 uppercase">Posponer</div>
          {SNOOZE_OPTIONS.map(([opt, label]) => (
            <button key={opt} type="button" role="menuitem" className="flex min-h-11 w-full items-center rounded-lg px-2.5 py-2.5 text-left text-sm text-fg-2 hover:bg-hover hover:text-fg md:min-h-0 md:py-1.5 [@media(pointer:coarse)]:min-h-11" onClick={() => run(opt, label)}>
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Fila de lista con acciones propias. Dentro de un `silo-list`, que pone los separadores. */
export const ITEM_ROW = 'group relative flex min-w-0 gap-3 rounded-[9px] py-3 transition-colors md:px-1.5 hover:bg-hover';

export function ItemCard({ item, snooze = true, showScope = true, showProject = true, excerpt = null }: { item: Item; snooze?: boolean; showScope?: boolean; showProject?: boolean; excerpt?: string | null }) {
  const { bump } = useApp();
  const { toast, toastError } = useToast();
  const [leaving, setLeaving] = useState(false);
  const [checked, setChecked] = useState(item.status === 'done');
  const selection = useSelectionContext();
  const selecting = Boolean(selection?.active);
  const selected = selection?.has(item.id) ?? false;
  const actionable = item.status === 'open' || item.status === 'needs_review';
  const canSnooze = !selecting && snooze && actionable && (item.kind === 'task' || item.kind === 'reminder' || Boolean(itemDate(item)));

  const toggle = async () => {
    if (item.status === 'done') {
      try {
        await patchItem(item.id, { status: 'open' });
        toast('Reabierto');
        bump();
      } catch (err) {
        toastError(err);
      }
      return;
    }
    const prev = item.status;
    setChecked(true);
    setLeaving(true);
    try {
      await patchItem(item.id, { status: 'done' });
      toast(`Hecho · ${truncate(item.title, 40)}`, {
        label: 'Deshacer',
        run: async () => {
          try {
            await patchItem(item.id, { status: prev });
            toast('Restaurado');
            bump();
          } catch (err) {
            toastError(err);
          }
        },
      });
      window.setTimeout(bump, 200);
    } catch (err) {
      setChecked(false);
      setLeaving(false);
      toastError(err);
    }
  };

  const summary = item.summary && item.summary.trim() !== item.title.trim() ? item.summary : null;

  return (
    <article
      data-id={item.id}
      data-selected={selecting ? String(selected) : undefined}
      className={cx(
        ITEM_ROW,
        'items-start',
        selected && 'bg-wash max-md:px-1.5',
        leaving && 'card-leaving',
      )}
    >
      {selecting ? (
        <SelectBox checked={selected} label={item.title} onToggle={() => selection?.toggle(item.id)} />
      ) : (
      <button
        type="button"
        onClick={toggle}
        title={checked ? 'Reabrir' : 'Marcar hecho'}
        aria-label={checked ? 'Reabrir' : 'Marcar hecho'}
        className="relative grid shrink-0 place-items-center max-md:-my-3 max-md:-ml-2.5 max-md:size-11 md:mt-0.5 md:size-5 [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:-ml-2.5 [@media(pointer:coarse)]:size-11"
      >
        <span
          className={cx(
            'grid size-5 place-items-center rounded-full border-[1.5px] transition-colors',
            checked ? 'border-ok bg-ok text-canvas' : 'border-line-strong text-transparent hover:border-ok hover:text-ok',
          )}
        >
          {checked && item.status === 'done' ? <RotateCcw className="size-3" aria-hidden /> : <Check className="size-3" strokeWidth={3} aria-hidden />}
        </span>
      </button>
      )}
      <div
        role="link"
        tabIndex={0}
        className="min-w-0 flex-1 cursor-pointer outline-none"
        onClick={() => (selecting ? selection?.toggle(item.id) : openItem(item.id))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (selecting ? selection?.toggle(item.id) : openItem(item.id));
        }}
      >
        <div className={cx('leading-snug font-medium text-fg', item.status === 'done' && 'text-fg-3 line-through decoration-fg-3/50')}>{item.title}</div>
        {excerpt ? (
          <div className="mt-1.5 line-clamp-2 border-l-2 border-accent/50 pl-2.5 text-[0.82rem] text-fg-2 italic" title="Fragmento donde coincidió la búsqueda">
            {snippet(excerpt)}
          </div>
        ) : null}
        {summary ? <div className="mt-0.5 line-clamp-2 text-[0.85rem] text-fg-2">{summary}</div> : null}
        <ItemMeta item={item} showScope={showScope} showProject={showProject} />
      </div>
      {canSnooze ? <SnoozeMenu item={item} onDone={() => undefined} /> : null}
    </article>
  );
}

export function ItemList({ items, ...opts }: { items: Item[]; snooze?: boolean; showScope?: boolean; showProject?: boolean; excerpts?: Record<string, string[]> }) {
  const { excerpts, ...rest } = opts;
  return (
    <ul className="silo-list">
      {items.map((i) => (
        <li key={i.id}>
          <ItemCard item={i} {...rest} excerpt={excerpts?.[i.id]?.[0] ?? null} />
        </li>
      ))}
    </ul>
  );
}

/** Agrupa por ámbito cuando el filtro global es "Todo". */
export function GroupedByScope({ items, snooze = true }: { items: Item[]; snooze?: boolean }) {
  const { scope } = useApp();
  if (scope !== 'all') return <ItemList items={items} snooze={snooze} showScope={false} />;
  return (
    <div className="flex flex-col gap-4">
      {(['work', 'personal'] as const).map((sc) => {
        const list = items.filter((i) => i.scope === sc);
        if (!list.length) return null;
        const Icon = SCOPE_ICONS[sc];
        return (
          <div key={sc}>
            <div className={cx('flex items-center gap-1.5 text-[0.8rem] font-medium', sc === 'work' ? 'text-work' : 'text-personal')}>
              <Icon className="size-3.5" aria-hidden />
              {SCOPE_LABELS[sc]}
            </div>
            <ItemList items={list} snooze={snooze} showScope={false} />
          </div>
        );
      })}
    </div>
  );
}

