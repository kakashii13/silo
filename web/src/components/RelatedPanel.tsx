// Relacionados: vínculos manuales (con Deshacer), sugeridos automáticos (Fijar) y buscador para vincular.
import { Link2, Pin, Plus, Search, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, qs } from '../lib/api';
import { RELATION_LABELS, RELATION_LABELS_IN, SCOPE_LABELS, truncate } from '../lib/format';
import { openItem } from '../lib/router';
import type { Item, LinkRelation, RelatedItem } from '../lib/types';
import { useToast } from './Toast';
import { Button, cx, IconButton, KIND_ICONS } from './ui';

const REASON_FALLBACK: Record<string, string> = {
  semantic: 'Similar',
  shared_person: 'Misma persona',
  shared_tag: 'Misma etiqueta',
  project: 'Mismo proyecto',
};

function RelatedTitle({ r }: { r: RelatedItem }) {
  const Icon = KIND_ICONS[r.item.kind];
  return (
    <button type="button" onClick={() => openItem(r.item.id)} title={r.item.title} className="flex min-w-0 items-center gap-1.5 text-left text-[0.86rem] font-medium text-fg hover:text-accent">
      <Icon className="size-3.5 shrink-0 text-fg-3" aria-hidden />
      <span className="truncate">{r.item.title}</span>
    </button>
  );
}

export function RelatedPanel({ item, initial }: { item: Item; initial: RelatedItem[] }) {
  const { toast, toastError } = useToast();
  const [related, setRelated] = useState(initial);
  const [linking, setLinking] = useState(false);

  useEffect(() => setRelated(initial), [initial]);

  const refresh = async () => {
    try {
      const data = await api<{ related: RelatedItem[] }>(`/items/${item.id}/related`);
      setRelated(data.related);
    } catch (err) {
      toastError(err);
    }
  };

  const link = async (targetId: string, relation: LinkRelation = 'related', note: string | null = null) => {
    await api(`/items/${item.id}/links`, { method: 'POST', body: { targetId, relation, note } });
    await refresh();
  };

  const unlink = async (r: RelatedItem) => {
    try {
      await api(`/items/${item.id}/links/${r.item.id}`, { method: 'DELETE' });
      toast(`Desvinculado de “${truncate(r.item.title, 40)}”`, {
        label: 'Deshacer',
        run: async () => {
          try {
            // Restaura respetando la dirección original del vínculo.
            if (r.direction === 'in') await api(`/items/${r.item.id}/links`, { method: 'POST', body: { targetId: item.id, relation: r.relation, note: r.note ?? null } });
            else await api(`/items/${item.id}/links`, { method: 'POST', body: { targetId: r.item.id, relation: r.relation, note: r.note ?? null } });
            await refresh();
            toast('Vínculo restaurado');
          } catch (err) {
            toastError(err);
          }
        },
      });
      await refresh();
    } catch (err) {
      toastError(err);
    }
  };

  const manual = related.filter((r) => r.reason === 'manual');
  const auto = related.filter((r) => r.reason !== 'manual');

  return (
    <section aria-label="Relacionados">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-[0.75rem] font-semibold tracking-wider text-fg-3 uppercase">
          <Link2 className="size-3.5" aria-hidden />
          Relacionados
        </h3>
        <Button size="sm" variant="ghost" icon={linking ? X : Plus} aria-expanded={linking} onClick={() => setLinking((v) => !v)}>
          {linking ? 'Cancelar' : 'Vincular'}
        </Button>
      </div>

      {linking ? (
        <LinkPicker
          item={item}
          excluded={new Set(manual.map((r) => r.item.id))}
          onLink={async (targetId, relation, note) => {
            await link(targetId, relation, note);
            setLinking(false);
            toast('Vínculo creado');
          }}
        />
      ) : null}

      {manual.length ? (
        <ul className="flex flex-col gap-1">
          {manual.map((r) => (
            <li key={r.item.id} className="group flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-hover">
              <div className="min-w-0 flex-1">
                <span className="mb-0.5 block text-[0.7rem] font-semibold tracking-wide text-warn uppercase">
                  {r.relation ? (r.direction === 'in' ? RELATION_LABELS_IN : RELATION_LABELS)[r.relation] : 'Vínculo'}
                </span>
                <RelatedTitle r={r} />
                {r.note ? <span className="mt-0.5 block text-[0.78rem] text-fg-3">{r.note}</span> : null}
              </div>
              <IconButton size="sm" icon={X} label={`Desvincular ${r.item.title}`} onClick={() => unlink(r)} className="opacity-60 group-hover:opacity-100" />
            </li>
          ))}
        </ul>
      ) : null}

      {auto.length ? (
        <>
          <div className="mt-3 mb-1 flex items-center gap-1 px-2 text-[0.72rem] font-medium text-fg-3">
            <Sparkles className="size-3" aria-hidden />
            Sugeridos automáticamente
          </div>
          <ul className="flex flex-col gap-1">
            {auto.map((r) => (
              <li key={r.item.id} className="group flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-hover">
                <div className="min-w-0 flex-1">
                  <span className="mb-0.5 block truncate text-[0.7rem] text-fg-3">{r.detail || REASON_FALLBACK[r.reason] || ''}</span>
                  <RelatedTitle r={r} />
                </div>
                <PinButton onPin={() => link(r.item.id)} title={r.item.title} />
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {!manual.length && !auto.length && !linking ? <p className="px-2 text-[0.82rem] text-fg-3">Sin relacionados todavía. Vinculá ítems a mano o capturá más cosas sobre este tema.</p> : null}
    </section>
  );
}

function PinButton({ onPin, title }: { onPin: () => Promise<void>; title: string }) {
  const [busy, setBusy] = useState(false);
  const { toast, toastError } = useToast();
  return (
    <button
      type="button"
      disabled={busy}
      title="Fijar vínculo (convertir en manual)"
      className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[0.75rem] font-medium text-fg-3 hover:bg-surface hover:text-accent disabled:opacity-50"
      onClick={async () => {
        setBusy(true);
        try {
          await onPin();
          toast(`Vinculado con “${truncate(title, 40)}”`);
        } catch (err) {
          toastError(err);
          setBusy(false);
        }
      }}
    >
      <Pin className="size-3.5" aria-hidden />
      Fijar vínculo
    </button>
  );
}

function LinkPicker({ item, excluded, onLink }: { item: Item; excluded: Set<string>; onLink: (targetId: string, relation: LinkRelation, note: string | null) => Promise<void> }) {
  const { toastError } = useToast();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [relation, setRelation] = useState<LinkRelation>('related');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const reqToken = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const token = ++reqToken.current;
    const t = window.setTimeout(
      async () => {
        try {
          const query = q.trim();
          const data = query ? await api<{ items: Item[] }>(`/search${qs({ q: query, limit: 12 })}`) : await api<{ items: Item[] }>(`/items${qs({ view: 'recientes', limit: 12 })}`);
          if (token !== reqToken.current) return;
          setResults(data.items);
          setError(null);
        } catch (err) {
          if (token === reqToken.current) setError(err instanceof Error ? err.message : 'Error');
        }
      },
      q ? 250 : 0,
    );
    return () => window.clearTimeout(t);
  }, [q]);

  const list = (results ?? []).filter((i) => i.id !== item.id && !excluded.has(i.id)).slice(0, 8);

  return (
    <div className="mb-3 rounded-xl border border-line bg-surface-2 p-2.5">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-3" aria-hidden />
        <input
          ref={inputRef}
          type="search"
          className="input pl-8"
          placeholder="Buscar ítem para vincular…"
          aria-label="Buscar ítem para vincular"
          value={q}
          autoComplete="off"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        />
      </div>
      <div role="listbox" aria-label="Ítems candidatos" className="mt-2 flex max-h-56 flex-col gap-0.5 overflow-y-auto">
        {error ? <p className="px-1 text-[0.8rem] text-danger">{error}</p> : null}
        {results && !list.length ? <p className="px-1 text-[0.8rem] text-fg-3">Sin resultados.</p> : null}
        {list.map((i) => {
          const Icon = KIND_ICONS[i.kind];
          return (
            <button
              key={i.id}
              type="button"
              role="option"
              aria-selected={selected === i.id}
              onClick={() => setSelected(i.id)}
              className={cx('flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[0.84rem]', selected === i.id ? 'bg-accent/12 text-fg ring-1 ring-accent/40' : 'text-fg-2 hover:bg-hover')}
            >
              <Icon className="size-3.5 shrink-0 text-fg-3" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{i.title}</span>
              <small className={cx('shrink-0 text-[0.7rem]', i.scope === 'work' ? 'text-work' : 'text-personal')}>{SCOPE_LABELS[i.scope]}</small>
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex flex-col gap-2">
        <div className="flex gap-2">
          <select className="input w-auto" aria-label="Tipo de relación" value={relation} onChange={(e) => setRelation(e.target.value as LinkRelation)}>
            {Object.entries(RELATION_LABELS).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
          <input className="input min-w-0 flex-1" maxLength={200} placeholder="Nota (opcional)" aria-label="Nota del vínculo" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} />
        </div>
        <Button
          size="sm"
          variant="primary"
          disabled={!selected}
          loading={busy}
          icon={Link2}
          onClick={async () => {
            if (!selected) return;
            setBusy(true);
            try {
              await onLink(selected, relation, note.trim() || null);
            } catch (err) {
              toastError(err);
              setBusy(false);
            }
          }}
        >
          Vincular
        </Button>
      </div>
    </div>
  );
}
