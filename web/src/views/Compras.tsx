// Vista personal de Compras (#compras): paridad funcional completa con Nutrify.
// Lista, Catálogo (precios manuales, cotizaciones online, candidatos), Despensa/Stock, Tickets (preview/import/delete) y Ajustes/Comercios.
import {
  AlertTriangle,
  ArrowLeftRight,
  Boxes,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Home,
  Lock,
  Package,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Store,
  Tag,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, Button, cx, Empty, ErrorBox, Loading, Pill, SectionHead, Segmented } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import type {
  ComprasAlternativeItem,
  ComprasAlternativesResponse,
  ComprasFamily,
  ComprasListItem,
  ComprasOverview,
  ComprasProduct,
  ComprasQuotesResponse,
  ComprasStockItem,
  ComprasStore,
  ComprasTicketDetail,
  ComprasTicketPreviewItem,
  ComprasTicketSummary,
} from '../lib/types';

type Tab = 'lista' | 'catalogo' | 'despensa' | 'tickets' | 'ajustes';

const MONEY_FMT = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function money(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return MONEY_FMT.format(n);
}

function qtyText(qty: number, unit: 'kg' | 'u'): string {
  const formatted = Number.isInteger(qty) ? String(qty) : qty.toLocaleString('es-AR', { maximumFractionDigits: 3 });
  return `${formatted} ${unit}`;
}

function sizeText(p: Pick<ComprasProduct, 'weighted' | 'size_value' | 'size_unit'>): string | null {
  if (p.weighted) return 'por kg';
  if (!p.size_value || !p.size_unit) return null;
  if (p.size_unit === 'g' && p.size_value >= 1000) return `${+(p.size_value / 1000).toFixed(2)} kg`;
  if (p.size_unit === 'ml' && p.size_value >= 1000) return `${+(p.size_value / 1000).toFixed(2)} l`;
  return `${p.size_value} ${p.size_unit}`;
}

function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

const inputCls =
  'h-9 rounded-xl border border-line bg-surface-2 px-3 text-sm text-fg outline-none focus:border-accent placeholder:text-fg-3';
const labelCls = 'block text-[0.75rem] font-medium text-fg-2 mb-1';

export function Compras() {
  const { scope, setScope } = useApp();
  const [tab, setTab] = useState<Tab>('lista');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [storeFilter, setStoreFilter] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [ticketCache, setTicketCache] = useState<Record<number, ComprasTicketDetail>>({});
  const [ticketLoading, setTicketLoading] = useState<number | null>(null);
  const [ticketError, setTicketError] = useState<string | null>(null);

  const [editingProductId, setEditingProductId] = useState<number | null>(null);
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [altItem, setAltItem] = useState<ComprasListItem | null>(null);

  const isWorkScope = scope === 'work';

  const { data, error, loading, reload } = useAsync<ComprasOverview | null>(
    () => (isWorkScope ? Promise.resolve(null) : api<ComprasOverview>('/compras?scope=personal')),
    [isWorkScope],
  );

  const { data: families } = useAsync<ComprasFamily[]>(
    () => (isWorkScope ? Promise.resolve([]) : api<ComprasFamily[]>('/compras/families?scope=personal')),
    [isWorkScope],
  );

  const notify = (msg: string) => {
    setActionError(null);
    setActionMsg(msg);
  };

  const fail = (err: unknown) => {
    setActionMsg(null);
    setActionError(err instanceof Error ? err.message : 'Ocurrió un error');
  };

  const filteredCatalog = useMemo(() => {
    if (!data) return [];
    const tokens = norm(q).split(/\s+/).filter(Boolean);
    return data.catalog.items.filter((p) => {
      if (category && p.category !== category) return false;
      if (storeFilter && p.store_lock !== storeFilter && !(storeFilter in p.prices)) return false;
      if (!tokens.length) return true;
      const hay = norm(`${p.name} ${p.category} ${p.brand ?? ''} ${p.family ?? ''} ${p.ean ?? ''}`);
      return tokens.every((t) => hay.includes(t));
    });
  }, [data, q, category, storeFilter]);

  const toggleTicket = async (t: ComprasTicketSummary) => {
    if (selectedTicketId === t.id) {
      setSelectedTicketId(null);
      return;
    }
    setSelectedTicketId(t.id);
    setTicketError(null);
    if (ticketCache[t.id]) return;
    setTicketLoading(t.id);
    try {
      const res = await api<{ ticket: ComprasTicketDetail }>(`/compras/tickets/${t.id}?scope=personal`);
      setTicketCache((prev) => ({ ...prev, [t.id]: res.ticket }));
    } catch (err) {
      setTicketError(err instanceof Error ? err.message : 'No se pudo cargar el detalle del ticket');
    } finally {
      setTicketLoading(null);
    }
  };

  if (isWorkScope) {
    return (
      <Empty icon={Home} title="Compras es solo para el ámbito personal">
        <p className="mb-3">Los tickets, precios y listas del hogar quedan ocultos en el ámbito laboral.</p>
        <Button variant="primary" size="sm" icon={Home} onClick={() => setScope('personal')}>
          Cambiar a Personal
        </Button>
      </Empty>
    );
  }

  if (loading && !data) return <Loading label="Cargando Compras…" />;

  if (error) {
    const blocked = error instanceof ApiError && (error.status === 403 || error.status === 404);
    if (blocked) {
      return (
        <Empty icon={ShieldAlert} title="Compras no disponible para esta sesión">
          <p>{error.message}</p>
        </Empty>
      );
    }
    return (
      <div className="space-y-3">
        <ErrorBox>{error.message}</ErrorBox>
        <Button size="sm" icon={RefreshCw} onClick={reload}>
          Reintentar
        </Button>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-5" data-testid="compras-view">
      {/* Cabecera */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="personal" icon={Home}>
            Personal
          </Badge>
          {data.summary.staleCount > 0 ? (
            <Badge tone="warn" icon={AlertTriangle}>
              {data.summary.staleCount} precio{data.summary.staleCount === 1 ? '' : 's'} &gt;30 días
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented<Tab>
            label="Secciones de Compras"
            size="sm"
            value={tab}
            onChange={(next) => {
              setTab(next);
              setActionError(null);
              setActionMsg(null);
            }}
            options={[
              { value: 'lista', label: `Lista (${data.summary.listItems})` },
              { value: 'catalogo', label: `Catálogo (${data.summary.products})` },
              { value: 'despensa', label: 'Despensa' },
              { value: 'tickets', label: `Tickets (${data.summary.tickets})` },
              { value: 'ajustes', label: 'Ajustes' },
            ]}
          />
          <Button size="sm" variant="ghost" icon={RefreshCw} loading={loading} onClick={reload}>
            Actualizar
          </Button>
        </div>
      </div>

      {actionError ? <ErrorBox>{actionError}</ErrorBox> : null}
      {actionMsg ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-ok/30 bg-ok/10 px-3.5 py-2 text-sm text-ok">
          <span>{actionMsg}</span>
          <button type="button" onClick={() => setActionMsg(null)} aria-label="Cerrar aviso">
            <X className="size-4" />
          </button>
        </div>
      ) : null}

      {/* Tarjetas resumen */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatCard label="En lista" value={String(data.summary.listItems)} hint={data.list.comparison.best ? money(data.list.comparison.best.total) : 'Sin cotizar'} />
        <StatCard label="Catálogo" value={String(data.summary.products)} hint={`${data.categories.length} categorías`} />
        <StatCard label="Tickets" value={String(data.summary.tickets)} hint={money(data.summary.ticketsTotal)} />
        <StatCard label="Tiendas" value={String(data.summary.stores)} hint={data.list.comparison.best?.label ?? 'Sin escenario'} />
      </div>

      {tab === 'lista' ? (
        <ListaPanel
          data={data}
          onReload={reload}
          onNotify={notify}
          onError={fail}
          onOpenAlternatives={setAltItem}
        />
      ) : null}

      {tab === 'catalogo' ? (
        <CatalogoPanel
          data={data}
          items={filteredCatalog}
          q={q}
          setQ={setQ}
          category={category}
          setCategory={setCategory}
          storeFilter={storeFilter}
          setStoreFilter={setStoreFilter}
          onCreate={() => setCreatingProduct(true)}
          onEdit={(p) => setEditingProductId(p.id)}
          onAddToList={async (p) => {
            try {
              await api('/compras/list', { method: 'POST', body: { product_id: p.id, qty: 1 } });
              notify(`Agregado "${p.name}" a la lista`);
              reload();
            } catch (err) {
              fail(err);
            }
          }}
        />
      ) : null}

      {tab === 'despensa' ? (
        <DespensaPanel onReload={reload} onNotify={notify} onError={fail} />
      ) : null}

      {tab === 'tickets' ? (
        <TicketsPanel
          tickets={data.tickets}
          stores={data.stores}
          selectedId={selectedTicketId}
          cache={ticketCache}
          loadingId={ticketLoading}
          error={ticketError}
          onToggle={(t) => void toggleTicket(t)}
          onReload={() => {
            setTicketCache({});
            reload();
          }}
          onNotify={notify}
          onError={fail}
        />
      ) : null}

      {tab === 'ajustes' ? (
        <AjustesPanel
          settings={data.settings}
          stores={data.stores}
          onReload={reload}
          onNotify={notify}
          onError={fail}
        />
      ) : null}

      {creatingProduct ? (
        <CreateProductModal
          stores={data.stores}
          families={families ?? []}
          onClose={() => setCreatingProduct(false)}
          onCreated={() => {
            setCreatingProduct(false);
            notify('Producto creado');
            reload();
          }}
          onError={fail}
        />
      ) : null}

      {editingProductId != null ? (
        <ProductDetailModal
          productId={editingProductId}
          stores={data.stores}
          families={families ?? []}
          onClose={() => setEditingProductId(null)}
          onChanged={() => reload()}
          onNotify={notify}
          onError={fail}
        />
      ) : null}

      {altItem ? (
        <AlternativesModal
          item={altItem}
          onClose={() => setAltItem(null)}
          onSubstituted={() => {
            setAltItem(null);
            notify('Producto sustituido en la lista');
            reload();
          }}
          onError={fail}
        />
      ) : null}
    </div>
  );
}

function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
      <div className="text-[0.72rem] font-medium tracking-wide text-fg-3 uppercase">{label}</div>
      <div className="mt-0.5 text-lg font-semibold text-fg tabular-nums">{value}</div>
      <div className="truncate text-[0.76rem] text-fg-3 tabular-nums" title={hint}>
        {hint}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lista
// ---------------------------------------------------------------------------

function ListaPanel({
  data,
  onReload,
  onNotify,
  onError,
  onOpenAlternatives,
}: {
  data: ComprasOverview;
  onReload: () => void;
  onNotify: (m: string) => void;
  onError: (e: unknown) => void;
  onOpenAlternatives: (item: ComprasListItem) => void;
}) {
  const { list, catalog, stores } = data;
  const best = list.comparison.best;
  const [addProdId, setAddProdId] = useState('');
  const [addQty, setAddQty] = useState('1');
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>, okMsg?: string) => {
    setBusy(true);
    try {
      await fn();
      if (okMsg) onNotify(okMsg);
      onReload();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const product_id = Number(addProdId);
    const qty = Number(addQty.replace(',', '.'));
    if (!(product_id > 0) || !(qty >= 0)) return;
    await run(
      () => api('/compras/list', { method: 'POST', body: { product_id, qty } }),
      'Producto agregado a la lista',
    );
    setAddProdId('');
    setAddQty('1');
  };

  return (
    <div className="space-y-5">
      {/* Escenario óptimo y presupuesto */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-2xl border border-line bg-surface p-4">
          <SectionHead title="Escenario sugerido" />
          {best ? (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold text-fg">{best.label}</span>
                <span className="text-lg font-semibold text-accent tabular-nums">{money(best.total)}</span>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8rem] text-fg-2 tabular-nums">
                <span>Productos: {money(best.products)}</span>
                <span>Envío: {money(best.shipping)}</span>
                {list.comparison.savingVsCoto > 0 ? (
                  <span className="font-medium text-ok">Ahorro vs COTO: {money(list.comparison.savingVsCoto)}</span>
                ) : null}
              </div>
              {best.warnings.length > 0 ? (
                <div className="space-y-1 pt-1">
                  {best.warnings.map((w) => (
                    <div key={w} className="flex items-start gap-1.5 text-[0.78rem] text-warn">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-fg-3">Todavía no hay precios suficientes para comparar escenarios.</p>
          )}
        </div>

        {list.budget ? (
          <div className="rounded-2xl border border-line bg-surface p-4">
            <SectionHead title="Presupuesto mensual" />
            <div className="space-y-1.5 text-[0.84rem]">
              <div className="flex justify-between tabular-nums">
                <span className="text-fg-2">Presupuesto</span>
                <span className="font-medium text-fg">{money(list.budget.budget)}</span>
              </div>
              <div className="flex justify-between tabular-nums">
                <span className="text-fg-2">Frescos ({list.budget.weeks} sem.)</span>
                <span className="text-fg-2">{money(list.budget.fresh)}</span>
              </div>
              <div className="flex justify-between tabular-nums">
                <span className="text-fg-2">Lista actual</span>
                <span className="text-fg-2">{money(list.budget.list)}</span>
              </div>
              <div className="flex justify-between border-t border-line pt-1.5 font-medium tabular-nums">
                <span className="text-fg">Saldo estimado</span>
                <span className={list.budget.remaining >= 0 ? 'text-ok' : 'text-danger'}>{money(list.budget.remaining)}</span>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Agregar y acciones rápidas */}
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-line bg-surface p-3.5">
        <form onSubmit={(e) => void handleAdd(e)} className="flex flex-1 flex-wrap items-end gap-2">
          <div className="min-w-[180px] flex-1">
            <label className={labelCls} htmlFor="add-list-prod">Agregar producto</label>
            <select
              id="add-list-prod"
              value={addProdId}
              onChange={(e) => setAddProdId(e.target.value)}
              className={cx(inputCls, 'w-full')}
            >
              <option value="">Elegí un producto…</option>
              {catalog.items.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
          <div className="w-24">
            <label className={labelCls} htmlFor="add-list-qty">Cant.</label>
            <input
              id="add-list-qty"
              type="number"
              step="any"
              min="0"
              value={addQty}
              onChange={(e) => setAddQty(e.target.value)}
              className={cx(inputCls, 'w-full tabular-nums')}
            />
          </div>
          <Button type="submit" size="sm" variant="primary" icon={Plus} disabled={!addProdId || busy}>
            Agregar
          </Button>
        </form>

        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            icon={Boxes}
            disabled={busy}
            onClick={() => void run(() => api('/compras/list/from-stock', { method: 'POST', body: {} }), 'Lista actualizada con faltantes de despensa')}
          >
            Desde despensa
          </Button>
          {list.items.some((i) => i.checked) ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void run(() => api('/compras/list/clear', { method: 'POST', body: { onlyChecked: true } }), 'Ítems tildados eliminados')}
            >
              Limpiar tildados
            </Button>
          ) : null}
          {list.items.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void run(() => api('/compras/list/clear', { method: 'POST', body: { onlyChecked: false } }), 'Lista vaciada')}
            >
              Vaciar lista
            </Button>
          ) : null}
        </div>
      </div>

      {/* Ítems */}
      {!list.items.length ? (
        <Empty icon={ShoppingCart} title="Lista de compras vacía">
          <p>Agregá productos desde el selector de arriba o completá los faltantes desde la despensa.</p>
        </Empty>
      ) : (
        <div>
          <SectionHead title="Ítems en lista" count={list.items.length} />
          <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
            {list.items.map((item) => (
              <ListRow
                key={item.id}
                item={item}
                stores={stores}
                busy={busy}
                onPatch={(patch) => void run(() => api(`/compras/list/${item.id}`, { method: 'PATCH', body: patch }))}
                onDelete={() => void run(() => api(`/compras/list/${item.id}`, { method: 'DELETE' }), 'Ítem eliminado')}
                onRevert={() => void run(() => api(`/compras/list/${item.id}/revert`, { method: 'POST' }), 'Sustitución revertida')}
                onAlternatives={() => onOpenAlternatives(item)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ListRow({
  item,
  stores,
  busy,
  onPatch,
  onDelete,
  onRevert,
  onAlternatives,
}: {
  item: ComprasListItem;
  stores: ComprasStore[];
  busy: boolean;
  onPatch: (p: { qty?: number; checked?: boolean; store_override?: string | null }) => void;
  onDelete: () => void;
  onRevert: () => void;
  onAlternatives: () => void;
}) {
  const { product, assigned } = item;
  const sz = sizeText(product);
  const [qtyDraft, setQtyDraft] = useState(String(item.qty));

  const commitQty = () => {
    const n = Number(qtyDraft.replace(',', '.'));
    if (Number.isFinite(n) && n >= 0 && n !== item.qty) {
      onPatch({ qty: n });
    } else {
      setQtyDraft(String(item.qty));
    }
  };

  return (
    <div className={cx('flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between', item.checked && 'opacity-65')}>
      <div className="flex min-w-0 items-start gap-3">
        <button
          type="button"
          onClick={() => onPatch({ checked: !item.checked })}
          disabled={busy}
          aria-label={item.checked ? `Desmarcar ${product.name}` : `Marcar ${product.name}`}
          className={cx(
            'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors',
            item.checked ? 'border-ok bg-ok text-white' : 'border-line bg-surface-2 hover:border-accent',
          )}
        >
          {item.checked ? <Check className="size-3.5" /> : null}
        </button>

        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={cx('font-medium text-fg', item.checked && 'line-through')}>{product.name}</span>
            {sz ? <span className="text-[0.78rem] text-fg-3">({sz})</span> : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="neutral">{product.category}</Badge>
            {product.store_lock ? (
              <Badge tone="warn" icon={Store}>
                Sólo {product.store_lock}
              </Badge>
            ) : null}
            {product.brand_lock ? (
              <Badge tone="warn" icon={Lock}>
                Marca fija
              </Badge>
            ) : null}
            {assigned?.stale ? <Badge tone="warn">Precio &gt;30d</Badge> : null}
            {item.missingPrice ? <Badge tone="danger">Sin precio</Badge> : null}
          </div>
          {item.replaces ? (
            <div className="flex flex-wrap items-center gap-2 text-[0.76rem] text-fg-3">
              <span>
                Reemplaza a {item.replaces.name}
                {item.replaces.qty != null ? ` (${item.replaces.qty})` : ''}
              </span>
              <button
                type="button"
                onClick={onRevert}
                className="inline-flex items-center gap-1 text-accent hover:underline"
              >
                <Undo2 className="size-3" /> Revertir
              </button>
            </div>
          ) : null}
          {item.note ? <p className="text-[0.78rem] text-fg-2">{item.note}</p> : null}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 sm:justify-end">
        <input
          type="number"
          step="any"
          min="0"
          aria-label={`Cantidad de ${product.name}`}
          value={qtyDraft}
          onChange={(e) => setQtyDraft(e.target.value)}
          onBlur={commitQty}
          onKeyDown={(e) => e.key === 'Enter' && commitQty()}
          className="h-8 w-20 rounded-lg border border-line bg-surface-2 px-2 text-right text-sm text-fg tabular-nums outline-none focus:border-accent"
        />

        <select
          aria-label={`Comercio para ${product.name}`}
          value={item.store_override ?? ''}
          onChange={(e) => onPatch({ store_override: e.target.value || null })}
          disabled={busy || Boolean(product.store_lock)}
          className="h-8 rounded-lg border border-line bg-surface-2 px-2 text-xs text-fg outline-none focus:border-accent disabled:opacity-60"
        >
          <option value="">Auto</option>
          {stores.map((s) => (
            <option key={s.code} value={s.code}>{s.name}</option>
          ))}
        </select>

        <div className="min-w-[88px] text-right tabular-nums">
          {assigned ? (
            <>
              <div className="text-sm font-semibold text-fg">{money(assigned.amount)}</div>
              <div className="text-[0.72rem] text-fg-3">{assigned.store}</div>
            </>
          ) : (
            <span className="text-xs text-fg-3">—</span>
          )}
        </div>

        <Button size="sm" variant="ghost" icon={ArrowLeftRight} onClick={onAlternatives} aria-label={`Alternativas de ${product.name}`}>
          <span className="sr-only sm:not-sr-only">Alt.</span>
        </Button>
        <Button size="sm" variant="ghost" icon={Trash2} onClick={onDelete} disabled={busy} aria-label={`Eliminar ${product.name}`} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Catálogo
// ---------------------------------------------------------------------------

function CatalogoPanel({
  data,
  items,
  q,
  setQ,
  category,
  setCategory,
  storeFilter,
  setStoreFilter,
  onCreate,
  onEdit,
  onAddToList,
}: {
  data: ComprasOverview;
  items: ComprasProduct[];
  q: string;
  setQ: (v: string) => void;
  category: string;
  setCategory: (v: string) => void;
  storeFilter: string;
  setStoreFilter: (v: string) => void;
  onCreate: () => void;
  onEdit: (p: ComprasProduct) => void;
  onAddToList: (p: ComprasProduct) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-2.5 rounded-2xl border border-line bg-surface p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-[200px] flex-1 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3">
            <Search className="size-4 shrink-0 text-fg-3" aria-hidden />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filtrar por producto, marca, categoría o EAN…"
              aria-label="Filtrar catálogo"
              className="h-9 w-full bg-transparent text-sm text-fg outline-none placeholder:text-fg-3"
            />
          </div>
          {q || category || storeFilter ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setQ('');
                setCategory('');
                setStoreFilter('');
              }}
            >
              Limpiar
            </Button>
          ) : null}
          <Button size="sm" variant="primary" icon={Plus} onClick={onCreate}>
            Nuevo producto
          </Button>
        </div>

        {data.categories.length > 0 ? (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar por categoría">
            <Pill active={!category} onClick={() => setCategory('')}>
              Todas ({data.catalog.total})
            </Pill>
            {data.categories.map((c) => (
              <Pill key={c.category} active={category === c.category} onClick={() => setCategory(category === c.category ? '' : c.category)}>
                {c.category} ({c.count})
              </Pill>
            ))}
          </div>
        ) : null}

        {data.stores.length > 0 ? (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar por tienda">
            <Pill active={!storeFilter} onClick={() => setStoreFilter('')}>
              Todas las tiendas
            </Pill>
            {data.stores.map((s) => (
              <Pill key={s.code} active={storeFilter === s.code} onClick={() => setStoreFilter(storeFilter === s.code ? '' : s.code)}>
                {s.name}
              </Pill>
            ))}
          </div>
        ) : null}
      </div>

      <SectionHead title="Productos" count={items.length} />

      {!items.length ? (
        <Empty icon={Package} title="Sin productos que coincidan">
          <p>Probá con otro término, limpiá los filtros o creá un producto nuevo.</p>
        </Empty>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {items.map((p) => {
            const sz = sizeText(p);
            const priceEntries = Object.values(p.prices);
            return (
              <article key={p.id} className="flex flex-col justify-between gap-2.5 rounded-2xl border border-line bg-surface p-3.5">
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="leading-snug font-medium text-fg">{p.name}</h3>
                    {p.list_qty != null ? <Badge tone="accent">Lista: {qtyText(p.list_qty, p.unit_label)}</Badge> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="neutral" icon={Tag}>{p.category}</Badge>
                    {sz ? <Badge tone="neutral">{sz}</Badge> : null}
                    {p.brand ? <Badge tone="neutral">{p.brand}</Badge> : null}
                    {p.store_lock ? <Badge tone="warn" icon={Store}>Sólo {p.store_lock}</Badge> : null}
                    {p.brand_lock ? <Badge tone="warn" icon={Lock}>Marca fija</Badge> : null}
                  </div>
                  {p.ean ? <div className="font-mono text-[0.74rem] text-fg-3">EAN: {p.ean}</div> : null}
                </div>

                <div className="space-y-1 border-t border-line/70 pt-2 text-[0.8rem]">
                  {priceEntries.length > 0 ? (
                    priceEntries.map((pr) => (
                      <div key={pr.store_code} className="flex items-center justify-between gap-2 tabular-nums">
                        <span className="text-fg-2">
                          {pr.store_code}
                          <span className="ml-1.5 text-[0.72rem] text-fg-3">{pr.observed_at}</span>
                          {pr.stale ? <span className="ml-1 text-[0.72rem] text-warn">(antiguo)</span> : null}
                        </span>
                        <span className="font-medium text-fg">
                          {money(pr.price)}
                          {pr.base_unit !== 'pack' ? (
                            <span className="ml-1 text-[0.72rem] font-normal text-fg-3">
                              ({money(pr.per_base)}/{pr.base_unit})
                            </span>
                          ) : null}
                        </span>
                      </div>
                    ))
                  ) : (
                    <span className="text-fg-3">Sin precios registrados</span>
                  )}
                  <div className="flex items-center justify-between gap-2 pt-2">
                    <Button size="sm" variant="ghost" icon={Plus} onClick={() => onAddToList(p)}>
                      A lista
                    </Button>
                    <Button size="sm" onClick={() => onEdit(p)}>
                      Gestionar
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Despensa / Stock
// ---------------------------------------------------------------------------

function DespensaPanel({
  onReload,
  onNotify,
  onError,
}: {
  onReload: () => void;
  onNotify: (m: string) => void;
  onError: (e: unknown) => void;
}) {
  const { data, loading, error, reload } = useAsync<{ items: ComprasStockItem[] }>(
    () => api<{ items: ComprasStockItem[] }>('/compras/stock?scope=personal'),
    [],
  );
  const [busyId, setBusyId] = useState<number | null>(null);
  const [filterMissing, setFilterMissing] = useState(false);

  const items = useMemo(() => {
    const list = data?.items ?? [];
    return filterMissing ? list.filter((i) => i.missing > 0) : list;
  }, [data, filterMissing]);

  const saveStock = async (id: number, patch: { qty?: number; target?: number }) => {
    setBusyId(id);
    try {
      await api(`/compras/products/${id}/stock`, { method: 'PUT', body: patch });
      reload();
      onReload();
    } catch (err) {
      onError(err);
    } finally {
      setBusyId(null);
    }
  };

  const generateList = async () => {
    try {
      const res = await api<{ added: number }>('/compras/list/from-stock', { method: 'POST', body: {} });
      onNotify(`Se actualizaron ${res.added} producto(s) faltantes en la lista`);
      reload();
      onReload();
    } catch (err) {
      onError(err);
    }
  };

  if (loading && !data) return <Loading label="Cargando despensa…" />;
  if (error) return <ErrorBox>{error.message}</ErrorBox>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-surface p-3.5">
        <div className="flex items-center gap-2">
          <Pill active={!filterMissing} onClick={() => setFilterMissing(false)}>Todos</Pill>
          <Pill active={filterMissing} onClick={() => setFilterMissing(true)}>Sólo faltantes</Pill>
        </div>
        <Button size="sm" variant="primary" icon={ShoppingCart} onClick={() => void generateList()}>
          Generar faltantes en lista
        </Button>
      </div>

      {!items.length ? (
        <Empty icon={Boxes} title="Sin ítems de despensa">
          <p>{filterMissing ? 'No hay productos por debajo del objetivo.' : 'Cargá productos en el catálogo para seguir el stock.'}</p>
        </Empty>
      ) : (
        <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
          {items.map((item) => (
            <StockRow key={item.id} item={item} busy={busyId === item.id} onSave={(p) => void saveStock(item.id, p)} />
          ))}
        </div>
      )}
    </div>
  );
}

function StockRow({
  item,
  busy,
  onSave,
}: {
  item: ComprasStockItem;
  busy: boolean;
  onSave: (p: { qty?: number; target?: number }) => void;
}) {
  const [qty, setQty] = useState(String(item.qty));
  const [target, setTarget] = useState(String(item.target));

  const commit = (field: 'qty' | 'target') => {
    const val = Number((field === 'qty' ? qty : target).replace(',', '.'));
    if (Number.isFinite(val) && val >= 0) {
      if (field === 'qty' && val !== item.qty) onSave({ qty: val });
      if (field === 'target' && val !== item.target) onSave({ target: val });
    } else {
      setQty(String(item.qty));
      setTarget(String(item.target));
    }
  };

  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="font-medium text-fg">{item.name}</div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-3">
          <span>{item.category}</span>
          {item.missing > 0 ? <Badge tone="warn">Faltan {qtyText(item.missing, item.unit_label)}</Badge> : null}
        </div>
      </div>
      <div className="flex items-center gap-2 text-xs">
        <label className="flex items-center gap-1 text-fg-2">
          Tengo
          <input
            type="number"
            step="any"
            min="0"
            value={qty}
            disabled={busy}
            onChange={(e) => setQty(e.target.value)}
            onBlur={() => commit('qty')}
            onKeyDown={(e) => e.key === 'Enter' && commit('qty')}
            className="h-8 w-20 rounded-lg border border-line bg-surface-2 px-2 text-right text-sm text-fg tabular-nums outline-none focus:border-accent"
          />
        </label>
        <label className="flex items-center gap-1 text-fg-2">
          Objetivo
          <input
            type="number"
            step="any"
            min="0"
            value={target}
            disabled={busy}
            onChange={(e) => setTarget(e.target.value)}
            onBlur={() => commit('target')}
            onKeyDown={(e) => e.key === 'Enter' && commit('target')}
            className="h-8 w-20 rounded-lg border border-line bg-surface-2 px-2 text-right text-sm text-fg tabular-nums outline-none focus:border-accent"
          />
        </label>
        <span className="w-6 text-fg-3">{item.unit_label}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tickets (preview, import, delete, detail)
// ---------------------------------------------------------------------------

function TicketsPanel({
  tickets,
  stores,
  selectedId,
  cache,
  loadingId,
  error,
  onToggle,
  onReload,
  onNotify,
  onError,
}: {
  tickets: ComprasTicketSummary[];
  stores: ComprasStore[];
  selectedId: number | null;
  cache: Record<number, ComprasTicketDetail>;
  loadingId: number | null;
  error: string | null;
  onToggle: (t: ComprasTicketSummary) => void;
  onReload: () => void;
  onNotify: (m: string) => void;
  onError: (e: unknown) => void;
}) {
  const [format, setFormat] = useState<'coto-text' | 'csv'>('coto-text');
  const [store, setStore] = useState('COTO');
  const [content, setContent] = useState('');
  const [preview, setPreview] = useState<ComprasTicketPreviewItem[] | null>(null);
  const [busy, setBusy] = useState(false);

  const handlePreview = async () => {
    setBusy(true);
    try {
      const res = await api<ComprasTicketPreviewItem[]>('/compras/tickets/preview', {
        method: 'POST',
        body: { format, content, store },
      });
      setPreview(res);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async (force = false) => {
    setBusy(true);
    try {
      await api('/compras/tickets/import', {
        method: 'POST',
        body: { format, content, store, force },
      });
      setContent('');
      setPreview(null);
      onNotify('Ticket importado correctamente');
      onReload();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setBusy(true);
    try {
      await api(`/compras/tickets/${id}`, { method: 'DELETE' });
      onNotify('Ticket eliminado');
      onReload();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Importador */}
      <div className="space-y-3 rounded-2xl border border-line bg-surface p-4">
        <SectionHead title="Importar ticket" />
        <div className="flex flex-wrap gap-2">
          <div className="w-40">
            <label className={labelCls} htmlFor="ticket-format">Formato</label>
            <select
              id="ticket-format"
              value={format}
              onChange={(e) => {
                setFormat(e.target.value as 'coto-text' | 'csv');
                setPreview(null);
              }}
              className={cx(inputCls, 'w-full')}
            >
              <option value="coto-text">Resumen COTO</option>
              <option value="csv">CSV</option>
            </select>
          </div>
          <div className="w-40">
            <label className={labelCls} htmlFor="ticket-store">Comercio</label>
            <select id="ticket-store" value={store} onChange={(e) => setStore(e.target.value)} className={cx(inputCls, 'w-full')}>
              {stores.length ? stores.map((s) => <option key={s.code} value={s.code}>{s.name}</option>) : <option value="COTO">COTO</option>}
            </select>
          </div>
        </div>
        <textarea
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            setPreview(null);
          }}
          rows={5}
          placeholder={
            format === 'coto-text'
              ? 'Pegá acá el texto del mail "Tu resumen de compra" de COTO Digital…'
              : 'Fecha;Rubro;Descripción;Precio unitario;Cantidad;Importe'
          }
          className="w-full rounded-xl border border-line bg-surface-2 p-3 text-sm text-fg outline-none focus:border-accent placeholder:text-fg-3"
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!content.trim() || busy} onClick={() => void handlePreview()}>
            Vista previa
          </Button>
          {preview ? (
            <>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void handleImport(false)}>
                Importar
              </Button>
              {preview.some((p) => !p.verification.ok) ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleImport(true)}>
                  Importar igual
                </Button>
              ) : null}
            </>
          ) : null}
        </div>

        {preview ? (
          <div className="space-y-2 border-t border-line pt-3">
            {preview.map((p, idx) => (
              <div key={idx} className="rounded-xl border border-line bg-surface-2 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-fg">{p.ticket.store}</span>
                    <span className="text-fg-2">{p.ticket.date ?? 'Sin fecha'}</span>
                    <Badge tone={p.verification.ok ? 'ok' : 'warn'}>
                      {p.verification.ok ? 'Cuadra' : 'Revisar diferencias'}
                    </Badge>
                  </div>
                  <span className="font-semibold text-fg tabular-nums">{money(p.verification.linesTotal)}</span>
                </div>
                <div className="mt-1 text-xs text-fg-3 tabular-nums">
                  {p.verification.count} renglones
                  {p.verification.diff != null ? ` · Dif. subtotal: ${money(p.verification.diff)}` : ''}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {/* Lista de tickets */}
      <SectionHead title="Tickets importados" count={tickets.length} />
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {!tickets.length ? (
        <Empty icon={Receipt} title="No hay tickets importados">
          <p>Usá el formulario de arriba para previsualizar e importar tickets de COTO o CSV.</p>
        </Empty>
      ) : (
        <div className="space-y-2.5">
          {tickets.map((t) => {
            const open = selectedId === t.id;
            const detail = cache[t.id];
            return (
              <div key={t.id} className="overflow-hidden rounded-2xl border border-line bg-surface">
                <div className="flex items-center justify-between gap-2 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => onToggle(t)}
                    aria-expanded={open}
                    className="flex flex-1 flex-wrap items-center justify-between gap-2 text-left transition-colors hover:opacity-80"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Receipt className="size-4 shrink-0 text-accent" aria-hidden />
                      <span className="font-semibold text-fg">{t.store_code}</span>
                      <span className="text-sm text-fg-2 tabular-nums">{t.date}</span>
                      <Badge tone={t.verified ? 'ok' : 'warn'}>{t.verified ? 'Verificado' : 'Revisar'}</Badge>
                      <Badge tone="neutral">{t.lines_count} renglones</Badge>
                    </div>
                    <div className="flex items-center gap-2 tabular-nums">
                      <span className="font-semibold text-fg">{money(t.total ?? t.lines_total)}</span>
                      {open ? <ChevronUp className="size-4 text-fg-3" aria-hidden /> : <ChevronDown className="size-4 text-fg-3" aria-hidden />}
                    </div>
                  </button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Trash2}
                    disabled={busy}
                    aria-label={`Eliminar ticket ${t.id}`}
                    onClick={() => void handleDelete(t.id)}
                  />
                </div>

                {open ? (
                  <div className="border-t border-line bg-surface-2/40 px-4 py-3">
                    <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-[0.8rem] text-fg-2 tabular-nums">
                      <span>Líneas: {money(t.lines_total)}</span>
                      {t.subtotal != null ? <span>Subtotal: {money(t.subtotal)}</span> : null}
                      {t.discount > 0 ? <span>Descuento: −{money(t.discount)}</span> : null}
                      {t.shipping > 0 ? <span>Envío: {money(t.shipping)}</span> : null}
                      {t.diff != null && t.diff !== 0 ? <span className="text-warn">Dif.: {money(t.diff)}</span> : null}
                    </div>

                    {loadingId === t.id ? (
                      <Loading label="Cargando renglones…" />
                    ) : detail ? (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-[0.82rem]">
                          <thead>
                            <tr className="border-b border-line text-[0.72rem] text-fg-3 uppercase">
                              <th className="py-1.5 pr-3 font-medium">Descripción</th>
                              <th className="py-1.5 pr-3 text-right font-medium">Cant.</th>
                              <th className="py-1.5 pr-3 text-right font-medium">Unitario</th>
                              <th className="py-1.5 text-right font-medium">Importe</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line/60">
                            {detail.lines.map((l) => (
                              <tr key={l.id}>
                                <td className="py-1.5 pr-3">
                                  <div className="text-fg">{l.description}</div>
                                  {l.product_name && l.product_name !== l.description ? (
                                    <div className="text-[0.72rem] text-fg-3">{l.product_name}</div>
                                  ) : null}
                                </td>
                                <td className="py-1.5 pr-3 text-right text-fg-2 tabular-nums">
                                  {Number.isInteger(l.qty) ? l.qty : l.qty.toLocaleString('es-AR', { maximumFractionDigits: 3 })}
                                </td>
                                <td className="py-1.5 pr-3 text-right text-fg-2 tabular-nums">{money(l.unit_price)}</td>
                                <td className="py-1.5 text-right font-medium text-fg tabular-nums">{money(l.amount)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Ajustes y Comercios
// ---------------------------------------------------------------------------

function AjustesPanel({
  settings,
  stores,
  onReload,
  onNotify,
  onError,
}: {
  settings: Record<string, unknown>;
  stores: ComprasStore[];
  onReload: () => void;
  onNotify: (m: string) => void;
  onError: (e: unknown) => void;
}) {
  const numStr = (k: string) => (settings[k] == null ? '' : String(settings[k]));
  const [budget, setBudget] = useState(numStr('budget'));
  const [weeks, setWeeks] = useState(numStr('weeks_per_month') || '4');
  const [chickenWeek, setChickenWeek] = useState(numStr('chicken_week'));
  const [vegWeek, setVegWeek] = useState(numStr('veg_week'));
  const [eggsWeek, setEggsWeek] = useState(numStr('eggs_week'));
  const [reserve, setReserve] = useState(numStr('reserve'));
  const [busy, setBusy] = useState(false);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body: Record<string, number> = {};
      for (const [k, v] of [
        ['budget', budget],
        ['weeks_per_month', weeks],
        ['chicken_week', chickenWeek],
        ['veg_week', vegWeek],
        ['eggs_week', eggsWeek],
        ['reserve', reserve],
      ] as const) {
        if (v !== '' && Number.isFinite(Number(v))) body[k] = Number(v);
      }
      await api('/compras/settings', { method: 'PUT', body });
      onNotify('Ajustes guardados');
      onReload();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <form onSubmit={(e) => void saveSettings(e)} className="space-y-4 rounded-2xl border border-line bg-surface p-4">
        <SectionHead title="Presupuesto y preferencias" />
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className={labelCls} htmlFor="cfg-budget">Presupuesto mensual ($)</label>
            <input id="cfg-budget" type="number" step="any" min="0" value={budget} onChange={(e) => setBudget(e.target.value)} className={cx(inputCls, 'w-full tabular-nums')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cfg-weeks">Semanas por mes</label>
            <input id="cfg-weeks" type="number" step="1" min="1" max="6" value={weeks} onChange={(e) => setWeeks(e.target.value)} className={cx(inputCls, 'w-full tabular-nums')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cfg-reserve">Reserva mensual ($)</label>
            <input id="cfg-reserve" type="number" step="any" min="0" value={reserve} onChange={(e) => setReserve(e.target.value)} className={cx(inputCls, 'w-full tabular-nums')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cfg-chicken">Pollo semanal ($)</label>
            <input id="cfg-chicken" type="number" step="any" min="0" value={chickenWeek} onChange={(e) => setChickenWeek(e.target.value)} className={cx(inputCls, 'w-full tabular-nums')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cfg-veg">Verdulería semanal ($)</label>
            <input id="cfg-veg" type="number" step="any" min="0" value={vegWeek} onChange={(e) => setVegWeek(e.target.value)} className={cx(inputCls, 'w-full tabular-nums')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cfg-eggs">Huevos semanal ($)</label>
            <input id="cfg-eggs" type="number" step="any" min="0" value={eggsWeek} onChange={(e) => setEggsWeek(e.target.value)} className={cx(inputCls, 'w-full tabular-nums')} />
          </div>
        </div>
        <Button type="submit" size="sm" variant="primary" icon={Settings} loading={busy}>
          Guardar ajustes
        </Button>
      </form>

      <div className="space-y-3 rounded-2xl border border-line bg-surface p-4">
        <SectionHead title="Comercios" count={stores.length} />
        <div className="divide-y divide-line">
          {stores.map((s) => (
            <StoreConfigRow key={s.code} store={s} onReload={onReload} onNotify={onNotify} onError={onError} />
          ))}
        </div>
      </div>
    </div>
  );
}

function StoreConfigRow({
  store,
  onReload,
  onNotify,
  onError,
}: {
  store: ComprasStore;
  onReload: () => void;
  onNotify: (m: string) => void;
  onError: (e: unknown) => void;
}) {
  const [shipping, setShipping] = useState(String(store.shipping));
  const [minOrder, setMinOrder] = useState(String(store.min_order));
  const [active, setActive] = useState(store.active);
  const [shippingKnown, setShippingKnown] = useState(store.shipping_known);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await api(`/compras/stores/${encodeURIComponent(store.code)}`, {
        method: 'PATCH',
        body: {
          shipping: Number(shipping) || 0,
          min_order: Number(minOrder) || 0,
          active,
          shipping_known: shippingKnown,
        },
      });
      onNotify(`Comercio ${store.name} actualizado`);
      onReload();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <div className="font-medium text-fg">{store.name}</div>
        <div className="text-xs text-fg-3">{store.code} · {store.kind}</div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1 text-fg-2">
          Envío
          <input
            type="number"
            min="0"
            step="any"
            value={shipping}
            onChange={(e) => setShipping(e.target.value)}
            className="h-8 w-24 rounded-lg border border-line bg-surface-2 px-2 text-right text-sm text-fg tabular-nums"
          />
        </label>
        <label className="flex items-center gap-1 text-fg-2">
          Mín.
          <input
            type="number"
            min="0"
            step="any"
            value={minOrder}
            onChange={(e) => setMinOrder(e.target.value)}
            className="h-8 w-24 rounded-lg border border-line bg-surface-2 px-2 text-right text-sm text-fg tabular-nums"
          />
        </label>
        <label className="flex items-center gap-1 text-fg-2">
          <input type="checkbox" checked={shippingKnown} onChange={(e) => setShippingKnown(e.target.checked)} />
          Envío conf.
        </label>
        <label className="flex items-center gap-1 text-fg-2">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Activo
        </label>
        <Button size="sm" loading={busy} onClick={() => void save()}>
          Guardar
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Modales: crear producto, detalle/cotizaciones de producto, alternativas
// ---------------------------------------------------------------------------

function ModalShell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-xl">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-fg">{title}</h2>
          <Button size="sm" variant="ghost" icon={X} onClick={onClose} aria-label="Cerrar" />
        </div>
        {children}
      </div>
    </div>
  );
}

function CreateProductModal({
  stores,
  families,
  onClose,
  onCreated,
  onError,
}: {
  stores: ComprasStore[];
  families: ComprasFamily[];
  onClose: () => void;
  onCreated: () => void;
  onError: (e: unknown) => void;
}) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Almacén');
  const [sizeValue, setSizeValue] = useState('');
  const [sizeUnit, setSizeUnit] = useState<'' | 'g' | 'ml' | 'u'>('');
  const [weighted, setWeighted] = useState(false);
  const [brand, setBrand] = useState('');
  const [family, setFamily] = useState('');
  const [ean, setEan] = useState('');
  const [storeLock, setStoreLock] = useState('');
  const [brandLock, setBrandLock] = useState(false);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await api('/compras/products', {
        method: 'POST',
        body: {
          name: name.trim(),
          category: category.trim() || 'Otros',
          size_value: sizeValue ? Number(sizeValue) : null,
          size_unit: sizeUnit || null,
          weighted,
          brand: brand.trim() || null,
          family: family || null,
          ean: ean.trim() || null,
          store_lock: storeLock || null,
          brand_lock: brandLock,
          notes: notes.trim() || null,
        },
      });
      onCreated();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="Nuevo producto" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className={labelCls} htmlFor="np-name">Nombre</label>
            <input id="np-name" required value={name} onChange={(e) => setName(e.target.value)} className={cx(inputCls, 'w-full')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="np-cat">Categoría</label>
            <input id="np-cat" value={category} onChange={(e) => setCategory(e.target.value)} className={cx(inputCls, 'w-full')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="np-brand">Marca</label>
            <input id="np-brand" value={brand} onChange={(e) => setBrand(e.target.value)} className={cx(inputCls, 'w-full')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="np-szv">Tamaño</label>
            <input id="np-szv" type="number" step="any" min="0" value={sizeValue} onChange={(e) => setSizeValue(e.target.value)} className={cx(inputCls, 'w-full')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="np-szu">Unidad</label>
            <select id="np-szu" value={sizeUnit} onChange={(e) => setSizeUnit(e.target.value as '' | 'g' | 'ml' | 'u')} className={cx(inputCls, 'w-full')}>
              <option value="">Auto</option>
              <option value="g">g</option>
              <option value="ml">ml</option>
              <option value="u">u</option>
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="np-fam">Familia</label>
            <select id="np-fam" value={family} onChange={(e) => setFamily(e.target.value)} className={cx(inputCls, 'w-full')}>
              <option value="">Auto</option>
              {families.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="np-ean">EAN</label>
            <input id="np-ean" value={ean} onChange={(e) => setEan(e.target.value)} className={cx(inputCls, 'w-full font-mono')} />
          </div>
          <div>
            <label className={labelCls} htmlFor="np-lock">Comercio fijo</label>
            <select id="np-lock" value={storeLock} onChange={(e) => setStoreLock(e.target.value)} className={cx(inputCls, 'w-full')}>
              <option value="">Ninguno</option>
              {stores.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
            </select>
          </div>
          <div className="flex items-end gap-4 pb-2 text-sm text-fg-2">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={weighted} onChange={(e) => setWeighted(e.target.checked)} /> Por kg</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={brandLock} onChange={(e) => setBrandLock(e.target.checked)} /> Marca fija</label>
          </div>
          <div className="sm:col-span-2">
            <label className={labelCls} htmlFor="np-notes">Notas</label>
            <input id="np-notes" value={notes} onChange={(e) => setNotes(e.target.value)} className={cx(inputCls, 'w-full')} />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" size="sm" variant="primary" loading={busy}>Crear</Button>
        </div>
      </form>
    </ModalShell>
  );
}

function ProductDetailModal({
  productId,
  stores,
  families,
  onClose,
  onChanged,
  onNotify,
  onError,
}: {
  productId: number;
  stores: ComprasStore[];
  families: ComprasFamily[];
  onClose: () => void;
  onChanged: () => void;
  onNotify: (m: string) => void;
  onError: (e: unknown) => void;
}) {
  const { data, loading, error, reload } = useAsync<ComprasQuotesResponse>(
    () => api<ComprasQuotesResponse>(`/compras/products/${productId}/quotes?scope=personal`),
    [productId],
  );
  const [busy, setBusy] = useState(false);

  const [priceStore, setPriceStore] = useState(stores[0]?.code ?? 'COTO');
  const [priceVal, setPriceVal] = useState('');
  const [priceNote, setPriceNote] = useState('');

  if (loading && !data) {
    return (
      <ModalShell title="Producto" onClose={onClose}>
        <Loading label="Cargando producto y cotizaciones…" />
      </ModalShell>
    );
  }
  if (error || !data) {
    return (
      <ModalShell title="Producto" onClose={onClose}>
        <ErrorBox>{error?.message ?? 'No se pudo cargar el producto'}</ErrorBox>
      </ModalShell>
    );
  }

  const p = data.product;

  const refreshQuotes = async () => {
    setBusy(true);
    try {
      await api(`/compras/products/${productId}/quotes/refresh`, { method: 'POST', body: { force: true } });
      onNotify('Cotizaciones actualizadas');
      reload();
      onChanged();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const addPrice = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = Number(priceVal.replace(',', '.'));
    if (!(val > 0)) return;
    setBusy(true);
    try {
      await api('/compras/prices', {
        method: 'POST',
        body: {
          product_id: productId,
          store_code: priceStore,
          price: val,
          same_brand: true,
          note: priceNote.trim() || null,
        },
      });
      setPriceVal('');
      setPriceNote('');
      onNotify('Precio manual registrado');
      reload();
      onChanged();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const deletePrice = async (id: number) => {
    setBusy(true);
    try {
      await api(`/compras/prices/${id}`, { method: 'DELETE' });
      onNotify('Precio eliminado');
      reload();
      onChanged();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const decideCandidate = async (candId: number, action: 'confirm' | 'reject') => {
    setBusy(true);
    try {
      await api(`/compras/quotes/candidates/${candId}/${action}`, { method: 'POST' });
      onNotify(action === 'confirm' ? 'Candidato confirmado' : 'Candidato descartado');
      reload();
      onChanged();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title={p.name} onClose={onClose}>
      <div className="space-y-5">
        <ProductEditForm
          product={p}
          stores={stores}
          families={families}
          onSaved={() => {
            onNotify('Producto actualizado');
            reload();
            onChanged();
          }}
          onError={onError}
        />

        {/* Carga de precio manual */}
        <form onSubmit={(e) => void addPrice(e)} className="space-y-2 border-t border-line pt-4">
          <h3 className="text-sm font-semibold text-fg">Cargar precio manual</h3>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className={labelCls} htmlFor="mp-store">Comercio</label>
              <select id="mp-store" value={priceStore} onChange={(e) => setPriceStore(e.target.value)} className={inputCls}>
                {stores.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
              </select>
            </div>
            <div className="w-28">
              <label className={labelCls} htmlFor="mp-val">Precio ($)</label>
              <input id="mp-val" type="number" step="0.01" min="0.01" required value={priceVal} onChange={(e) => setPriceVal(e.target.value)} className={cx(inputCls, 'w-full tabular-nums')} />
            </div>
            <div className="min-w-[140px] flex-1">
              <label className={labelCls} htmlFor="mp-note">Nota</label>
              <input id="mp-note" value={priceNote} onChange={(e) => setPriceNote(e.target.value)} className={cx(inputCls, 'w-full')} />
            </div>
            <Button type="submit" size="sm" variant="primary" disabled={busy}>Guardar precio</Button>
          </div>
        </form>

        {/* Cotizaciones online */}
        <div className="space-y-2 border-t border-line pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-fg">Cotizaciones online</h3>
            <Button size="sm" icon={RefreshCw} loading={busy} onClick={() => void refreshQuotes()}>
              Refrescar online
            </Button>
          </div>
          <div className="space-y-2">
            {data.stores.map((st) => (
              <div key={st.code} className="rounded-xl border border-line bg-surface-2/60 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-fg">{st.name}</span>
                    <span className="ml-2 text-fg-3">{st.status_label}</span>
                  </div>
                  {st.current ? (
                    <div className="flex items-center gap-2 tabular-nums">
                      <span className="font-semibold text-fg">{money(st.current.price)}</span>
                      <span className="text-fg-3">{st.current.observed_at}</span>
                      <button
                        type="button"
                        onClick={() => void deletePrice(st.current!.id)}
                        className="text-danger hover:underline"
                        aria-label={`Borrar precio de ${st.name}`}
                      >
                        Borrar
                      </button>
                    </div>
                  ) : null}
                </div>
                {st.detail ? <div className="mt-1 text-fg-3">{st.detail}</div> : null}

                {st.candidates.length > 0 ? (
                  <div className="mt-2 space-y-1.5 border-t border-line/70 pt-2">
                    {st.candidates.map((cand) => (
                      <div key={cand.id} className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-fg">{cand.title}</div>
                          <div className="text-fg-3">
                            {cand.match_label} · {cand.pack_label} · {money(cand.price)}
                          </div>
                        </div>
                        <div className="flex gap-1.5">
                          <Button size="sm" variant="primary" disabled={busy || cand.ambiguous} onClick={() => void decideCandidate(cand.id, 'confirm')}>
                            Confirmar
                          </Button>
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decideCandidate(cand.id, 'reject')}>
                            Descartar
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

function ProductEditForm({
  product,
  stores,
  families,
  onSaved,
  onError,
}: {
  product: ComprasProduct;
  stores: ComprasStore[];
  families: ComprasFamily[];
  onSaved: () => void;
  onError: (e: unknown) => void;
}) {
  const [name, setName] = useState(product.name);
  const [category, setCategory] = useState(product.category);
  const [sizeValue, setSizeValue] = useState(product.size_value != null ? String(product.size_value) : '');
  const [sizeUnit, setSizeUnit] = useState<'' | 'g' | 'ml' | 'u'>(product.size_unit ?? '');
  const [weighted, setWeighted] = useState(product.weighted);
  const [brand, setBrand] = useState(product.brand ?? '');
  const [family, setFamily] = useState(product.family ?? '');
  const [ean, setEan] = useState(product.ean ?? '');
  const [storeLock, setStoreLock] = useState(product.store_lock ?? '');
  const [brandLock, setBrandLock] = useState(product.brand_lock);
  const [notes, setNotes] = useState(product.notes ?? '');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/compras/products/${product.id}`, {
        method: 'PATCH',
        body: {
          name: name.trim(),
          category: category.trim() || 'Otros',
          size_value: sizeValue ? Number(sizeValue) : null,
          size_unit: sizeUnit || null,
          weighted,
          brand: brand.trim() || null,
          family: family || null,
          ean: ean.trim() || null,
          store_lock: storeLock || null,
          brand_lock: brandLock,
          notes: notes.trim() || null,
        },
      });
      onSaved();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className={labelCls} htmlFor="ep-name">Nombre</label>
          <input id="ep-name" required value={name} onChange={(e) => setName(e.target.value)} className={cx(inputCls, 'w-full')} />
        </div>
        <div>
          <label className={labelCls} htmlFor="ep-cat">Categoría</label>
          <input id="ep-cat" value={category} onChange={(e) => setCategory(e.target.value)} className={cx(inputCls, 'w-full')} />
        </div>
        <div>
          <label className={labelCls} htmlFor="ep-brand">Marca</label>
          <input id="ep-brand" value={brand} onChange={(e) => setBrand(e.target.value)} className={cx(inputCls, 'w-full')} />
        </div>
        <div>
          <label className={labelCls} htmlFor="ep-szv">Tamaño</label>
          <input id="ep-szv" type="number" step="any" min="0" value={sizeValue} onChange={(e) => setSizeValue(e.target.value)} className={cx(inputCls, 'w-full')} />
        </div>
        <div>
          <label className={labelCls} htmlFor="ep-szu">Unidad</label>
          <select id="ep-szu" value={sizeUnit} onChange={(e) => setSizeUnit(e.target.value as '' | 'g' | 'ml' | 'u')} className={cx(inputCls, 'w-full')}>
            <option value="">Sin unidad</option>
            <option value="g">g</option>
            <option value="ml">ml</option>
            <option value="u">u</option>
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="ep-fam">Familia</label>
          <select id="ep-fam" value={family} onChange={(e) => setFamily(e.target.value)} className={cx(inputCls, 'w-full')}>
            <option value="">Sin familia</option>
            {families.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="ep-ean">EAN</label>
          <input id="ep-ean" value={ean} onChange={(e) => setEan(e.target.value)} className={cx(inputCls, 'w-full font-mono')} />
        </div>
        <div>
          <label className={labelCls} htmlFor="ep-lock">Comercio fijo</label>
          <select id="ep-lock" value={storeLock} onChange={(e) => setStoreLock(e.target.value)} className={cx(inputCls, 'w-full')}>
            <option value="">Ninguno</option>
            {stores.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
          </select>
        </div>
        <div className="flex items-end gap-4 pb-2 text-sm text-fg-2">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={weighted} onChange={(e) => setWeighted(e.target.checked)} /> Por kg</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={brandLock} onChange={(e) => setBrandLock(e.target.checked)} /> Marca fija</label>
        </div>
        <div className="sm:col-span-2">
          <label className={labelCls} htmlFor="ep-notes">Notas</label>
          <input id="ep-notes" value={notes} onChange={(e) => setNotes(e.target.value)} className={cx(inputCls, 'w-full')} />
        </div>
      </div>
      <div className="flex justify-end">
        <Button type="submit" size="sm" variant="primary" loading={busy}>Guardar cambios</Button>
      </div>
    </form>
  );
}

function AlternativesModal({
  item,
  onClose,
  onSubstituted,
  onError,
}: {
  item: ComprasListItem;
  onClose: () => void;
  onSubstituted: () => void;
  onError: (e: unknown) => void;
}) {
  const { data, loading, error, reload } = useAsync<ComprasAlternativesResponse>(
    () => api<ComprasAlternativesResponse>(`/compras/products/${item.product_id}/alternatives?scope=personal&qty=${item.qty}`),
    [item.product_id, item.qty],
  );
  const [busy, setBusy] = useState(false);

  const searchOnline = async () => {
    setBusy(true);
    try {
      await api(`/compras/products/${item.product_id}/alternatives/search`, { method: 'POST' });
      reload();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const substitute = async (alt: ComprasAlternativeItem) => {
    setBusy(true);
    try {
      await api(`/compras/list/${item.id}/substitute`, {
        method: 'POST',
        body: alt.kind === 'catalog' ? { product_id: alt.product_id } : { candidate_id: alt.candidate_id },
      });
      onSubstituted();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title={`Alternativas para ${item.product.name}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-fg-3">
            {data?.reference ? `Referencia actual: ${data.reference.store} · ${money(data.reference.cost)} (${data.reference.packs} paq.)` : 'Sin precio de referencia'}
          </div>
          <Button size="sm" icon={Search} loading={busy} onClick={() => void searchOnline()}>
            Buscar online
          </Button>
        </div>

        {loading && !data ? <Loading label="Buscando alternativas…" /> : null}
        {error ? <ErrorBox>{error.message}</ErrorBox> : null}

        {data && !data.items.length ? (
          <Empty icon={CheckCircle2} title="Sin alternativas guardadas">
            <p>Usá &quot;Buscar online&quot; si el producto tiene una familia asignada.</p>
          </Empty>
        ) : null}

        {data && data.items.length > 0 ? (
          <div className="divide-y divide-line rounded-xl border border-line">
            {data.items.map((alt, idx) => (
              <div key={idx} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <div className="min-w-0">
                  <div className="font-medium text-fg">{alt.title}</div>
                  <div className="text-xs text-fg-3">
                    {alt.store ?? '—'} · {alt.pack_label} · {alt.kind === 'catalog' ? 'Catálogo' : 'Online'}
                    {alt.blocked ? ` · ${alt.blocked}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right tabular-nums">
                    <div className="font-semibold text-fg">{money(alt.cost ?? alt.price)}</div>
                    {alt.per_base ? <div className="text-[0.72rem] text-fg-3">{money(alt.per_base)}/{alt.base_unit}</div> : null}
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || Boolean(alt.blocked) || !alt.available}
                    onClick={() => void substitute(alt)}
                  >
                    Sustituir
                  </Button>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </ModalShell>
  );
}
