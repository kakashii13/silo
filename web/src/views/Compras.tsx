// Vista personal de Compras (#compras): paridad funcional completa con Nutrify.
// Lista, Catálogo (precios manuales, cotizaciones online, candidatos), Despensa/Stock, Tickets (preview/import/delete) y Ajustes/Comercios.
import { CAJA, Caja } from '../components/Caja';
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
import { useEffect, useMemo, useRef, useState } from 'react';
import { SiloAskButton } from '../components/SiloPanel';
import { Badge, Button, cx, Empty, ErrorBox, Field, IconButton, Loading, Notice, PageHeader, Pill, Row, SectionHead, Segmented } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApp, useAsync } from '../lib/app';
import { catalogoContext, compareProduct, despensaContext, listaContext, money, offersOf, pendingEstimate, productoContext, qtyText, sizeText, ticketsContext } from '../lib/compras';
import { useSiloContext } from '../lib/silo';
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

const TAB_TITLES: Record<Tab, string> = {
  lista: 'Lista de compras',
  catalogo: 'Catálogo de productos',
  despensa: 'Despensa',
  tickets: 'Tickets',
  ajustes: 'Presupuesto y comercios',
};

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}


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
  // undefined = todavía no se eligió: se abre el primero. null = la persona cerró el detalle.
  const [listChoice, setListChoice] = useState<number | null | undefined>(undefined);
  const [catalogChoice, setCatalogChoice] = useState<number | null>(null);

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

  const listItem = data?.list.items.find((i) => i.id === listChoice) ?? (listChoice === null ? undefined : data?.list.items.find((i) => !i.checked) ?? data?.list.items[0]);
  const catalogProduct = filteredCatalog.find((p) => p.id === catalogChoice);
  // La despensa registra su propio contexto: sus datos se cargan aparte.
  const context =
    isWorkScope || !data || error || tab === 'despensa'
      ? null
      : tab === 'catalogo'
        ? catalogProduct
          ? productoContext(catalogProduct, data, 'catalogo')
          : catalogoContext(filteredCatalog, [q.trim(), category, storeFilter], data.stores)
        : tab === 'tickets'
          ? ticketsContext(data, todayIso())
          : tab === 'lista' && listItem
            ? productoContext(listItem.product, data, 'lista')
            : listaContext(data);
  const { ask } = useSiloContext(context);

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

  const feedback = actionError ? (
    <ErrorBox>{actionError}</ErrorBox>
  ) : actionMsg ? (
    <Notice icon={Check}>
      <div className="flex items-center justify-between gap-2">
        <span>{actionMsg}</span>
        <IconButton size="sm" icon={X} label="Cerrar aviso" onClick={() => setActionMsg(null)} />
      </div>
    </Notice>
  ) : null;
  // Los avisos de la vista quedan detrás del modal: se repiten adentro.
  const openModal = (open: () => void) => () => {
    setActionError(null);
    setActionMsg(null);
    open();
  };

  return (
    <div className="space-y-5" data-testid="compras-view">
      <PageHeader
        eyebrow="Personal / Espacios"
        title={TAB_TITLES[tab]}
        actions={<IconButton icon={RefreshCw} label="Actualizar" disabled={loading} onClick={reload} />}
      />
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

      {feedback}

      {tab === 'lista' ? (
        <ListaPanel
          data={data}
          onReload={reload}
          onNotify={notify}
          onError={fail}
          onOpenAlternatives={(i) => openModal(() => setAltItem(i))()}
          onManage={(id) => openModal(() => setEditingProductId(id))()}
          selected={listItem ?? null}
          onSelect={setListChoice}
          onAsk={ask}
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
          onCreate={openModal(() => setCreatingProduct(true))}
          onEdit={(p) => openModal(() => setEditingProductId(p.id))()}
          selected={catalogProduct ?? null}
          onSelect={setCatalogChoice}
          onAsk={ask}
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
      {tab === 'tickets' && data.tickets.length ? <SiloAskButton onAsk={() => ask('variacion')}>¿Compré por más que el mes anterior?</SiloAskButton> : null}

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
          feedback={feedback}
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
          feedback={feedback}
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
          feedback={feedback}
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

// ---------------------------------------------------------------------------
// Lista
// ---------------------------------------------------------------------------

function ListaPanel({
  data,
  onReload,
  onNotify,
  onError,
  onOpenAlternatives,
  onManage,
  selected,
  onSelect,
  onAsk,
}: {
  data: ComprasOverview;
  onReload: () => void;
  onNotify: (m: string) => void;
  onError: (e: unknown) => void;
  onOpenAlternatives: (item: ComprasListItem) => void;
  onManage: (productId: number) => void;
  selected: ComprasListItem | null;
  onSelect: (itemId: number | null) => void;
  onAsk: (id: string) => void;
}) {
  const pending = pendingEstimate(data);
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
      <Caja mint>
        <p className="text-xs text-fg-3">
          Lista pendiente · {pending.count} {pending.count === 1 ? 'producto' : 'productos'}
        </p>
        <div className="silo-amount">{pending.priced || !pending.count ? money(pending.amount) : 'Sin estimación'}</div>
        <p className="text-xs text-fg-3">
          {best ? `Estimado con precios guardados en ${best.label}, sin envío` : 'No hay precios suficientes para cubrir la lista con un comercio o una combinación'}
        </p>
        {pending.unpriced && best ? <p className="mt-1 text-xs text-warn">{pending.unpriced === 1 ? 'Falta el precio de 1 producto' : `Faltan los precios de ${pending.unpriced} productos`}, sin sumar</p> : null}
        {list.staleCount ? <p className="mt-1 text-xs text-warn">{list.staleCount === 1 ? '1 precio tiene' : `${list.staleCount} precios tienen`} más de 30 días</p> : null}
      </Caja>

      {!list.items.length ? (
        <Empty icon={ShoppingCart} title="Lista de compras vacía">
          <p>Agregá productos desde el selector de abajo o completá los faltantes desde la despensa.</p>
        </Empty>
      ) : (
        <section>
          <SectionHead title="Productos" count={list.items.length} />
          <ul className="silo-list">
            {list.items.map((item) => (
              <ListRow
                key={item.id}
                item={item}
                stores={stores}
                busy={busy}
                open={selected?.id === item.id}
                onToggle={() => onSelect(selected?.id === item.id ? null : item.id)}
                onPatch={(patch) => void run(() => api(`/compras/list/${item.id}`, { method: 'PATCH', body: patch }))}
                onDelete={() => void run(() => api(`/compras/list/${item.id}`, { method: 'DELETE' }), 'Ítem eliminado')}
                onRevert={() => void run(() => api(`/compras/list/${item.id}/revert`, { method: 'POST' }), 'Sustitución revertida')}
                onAlternatives={() => onOpenAlternatives(item)}
                onManage={() => onManage(item.product_id)}
              />
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            {selected ? <SiloAskButton onAsk={() => onAsk('mas-barato')}>¿Dónde está más barato {selected.product.name}?</SiloAskButton> : null}
            <SiloAskButton onAsk={() => onAsk('lista-total')}>¿Dónde me sale más barata la lista?</SiloAskButton>
          </div>
        </section>
      )}

      {/* Agregar y acciones rápidas */}
      <div className={cx(CAJA, 'flex flex-wrap items-end justify-between gap-3')}>
        <form onSubmit={(e) => void handleAdd(e)} className="flex flex-1 flex-wrap items-end gap-2">
          <Field label="Agregar producto" className="min-w-[180px] flex-1">
            <select
              id="add-list-prod"
              value={addProdId}
              onChange={(e) => setAddProdId(e.target.value)}
              className="input"
            >
              <option value="">Elegí un producto…</option>
              {catalog.items.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Cant." className="w-24">
            <input
              id="add-list-qty"
              type="number"
              step="any"
              min="0"
              value={addQty}
              onChange={(e) => setAddQty(e.target.value)}
              className="input tabular-nums"
            />
          </Field>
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

      <section>
        <SectionHead title="Resumen de la compra" />
        <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
          {best ? (
            <dl className="silo-list text-[0.84rem] tabular-nums">
              <Line label={`Productos en ${best.label}`} value={money(best.products)} />
              <Line label="Envío" value={money(best.shipping)} />
              <Line label="Total de toda la lista" value={money(best.total)} strong />
              {list.comparison.savingVsCoto > 0 ? <Line label="Ahorro contra COTO" value={money(list.comparison.savingVsCoto)} strong /> : null}
            </dl>
          ) : (
            <p className="text-sm text-fg-3">Todavía no hay precios suficientes para comparar escenarios.</p>
          )}
          {list.budget ? (
            <dl className="silo-list text-[0.84rem] tabular-nums">
              <Line label="Presupuesto del mes" value={money(list.budget.budget)} />
              <Line label={`Frescos (${list.budget.weeks} sem.)`} value={money(list.budget.fresh)} />
              <Line label="Reserva" value={money(list.budget.reserve)} />
              <Line label="Lista actual" value={money(list.budget.list)} />
              <Line label="Saldo estimado" value={money(list.budget.remaining)} strong danger={list.budget.remaining < 0} />
            </dl>
          ) : null}
        </div>
        {best?.warnings.length ? (
          <Notice tone="warn" icon={AlertTriangle} className="mt-3">
            {best.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </Notice>
        ) : null}
      </section>
    </div>
  );
}

function Line({ label, value, strong, danger }: { label: string; value: string; strong?: boolean; danger?: boolean }) {
  return (
    <div className={cx('flex justify-between gap-3 py-2', strong ? 'font-semibold text-fg' : 'text-fg-2')}>
      <dt>{label}</dt>
      <dd className={cx('shrink-0', danger && 'text-danger')}>{value}</dd>
    </div>
  );
}

/** Precios guardados del producto por comercio, del más barato al más caro si son comparables. */
function ProductPrices({ product, stores }: { product: ComprasProduct; stores: ComprasStore[] }) {
  const comparison = compareProduct(product, stores);
  const best = comparison && comparison.diff > 0 ? comparison.offers[0]?.store : null;
  const ordered = comparison?.offers ?? [];
  const offers = [...ordered, ...offersOf(product, stores).filter((o) => !ordered.some((x) => x.store === o.store))];
  if (!offers.length) return <p className="py-2 text-sm text-fg-3">Sin precios registrados.</p>;
  return (
    <>
      <ul className="silo-list">
        {offers.map(({ store, name, price }) => (
          <li key={store} className="flex items-center justify-between gap-3 py-2.5">
            <span className="min-w-0">
              {name} {best === store ? <Badge tone="ok">Menor precio</Badge> : null}
              <span className="block text-xs text-fg-3">
                {price.observed_at}
                {price.stale ? <span className="text-warn"> · más de 30 días</span> : null}
                {!price.same_brand ? ' · otra marca' : ''}
              </span>
            </span>
            <span className="shrink-0 text-right tabular-nums">
              <b className="font-semibold">{money(price.price)}</b>
              {price.base_unit !== 'pack' ? <span className="block text-xs text-fg-3">{money(price.per_base)}/{price.base_unit}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      {!comparison && offers.length > 1 ? <p className="pb-2 text-xs text-fg-3">Estos precios no se pueden comparar por la misma unidad.</p> : null}
    </>
  );
}

function ListRow({
  item,
  stores,
  busy,
  open,
  onToggle,
  onPatch,
  onDelete,
  onRevert,
  onAlternatives,
  onManage,
}: {
  item: ComprasListItem;
  stores: ComprasStore[];
  busy: boolean;
  open: boolean;
  onToggle: () => void;
  onPatch: (p: { qty?: number; checked?: boolean; store_override?: string | null }) => void;
  onDelete: () => void;
  onRevert: () => void;
  onAlternatives: () => void;
  onManage: () => void;
}) {
  const { product, assigned } = item;
  const [qtyDraft, setQtyDraft] = useState(String(item.qty));
  useEffect(() => setQtyDraft(String(item.qty)), [item.qty]);

  const commitQty = () => {
    const n = Number(qtyDraft.replace(',', '.'));
    if (Number.isFinite(n) && n >= 0 && n !== item.qty) {
      onPatch({ qty: n });
    } else {
      setQtyDraft(String(item.qty));
    }
  };
  const storeName = assigned ? (stores.find((s) => s.code === assigned.store)?.name ?? assigned.store) : null;

  return (
    <li>
      <div className="flex items-center gap-1">
        <button
          type="button"
          role="checkbox"
          aria-checked={item.checked}
          onClick={() => onPatch({ checked: !item.checked })}
          disabled={busy}
          aria-label={`Comprado: ${product.name}`}
          className="grid size-10 shrink-0 place-items-center rounded-xl disabled:opacity-50"
        >
          <span className={cx('grid size-5 place-items-center rounded-full border-[1.5px]', item.checked ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong')}>
            {item.checked ? <Check className="size-3" strokeWidth={3} aria-hidden /> : null}
          </span>
        </button>
        <Row
          className="flex-1"
          selected={open}
          onClick={onToggle}
          title={<span className={cx(item.checked && 'text-fg-3 line-through')}>{product.name}</span>}
          meta={[sizeText(product), qtyText(item.qty, product.unit_label), storeName].filter(Boolean).join(' · ')}
          trailing={assigned ? money(assigned.amount) : <span className="font-normal text-fg-3">Sin precio</span>}
        >
          {item.replaces || item.note || assigned?.stale || product.store_lock || product.brand_lock ? (
            <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {product.store_lock ? <Badge tone="warn" icon={Store}>Sólo {stores.find((s) => s.code === product.store_lock)?.name ?? product.store_lock}</Badge> : null}
              {product.brand_lock ? <Badge tone="warn" icon={Lock}>Marca fija</Badge> : null}
              {assigned?.stale ? <Badge tone="warn">Precio &gt;30d</Badge> : null}
              {item.replaces ? <span className="text-xs text-fg-3">Reemplaza a {item.replaces.name}{item.replaces.qty != null ? ` (${item.replaces.qty})` : ''}</span> : null}
              {item.note ? <span className="text-xs text-fg-2">{item.note}</span> : null}
            </span>
          ) : null}
        </Row>
      </div>

      {open ? (
        <div className="space-y-3 pb-4 sm:pl-11" role="group" aria-label={`Detalle de ${product.name}`}>
          <p className="text-xs text-fg-3">{product.category}</p>
          <ProductPrices product={product} stores={stores} />
          <div className="grid grid-cols-2 gap-2 sm:max-w-md">
            <Field label={`Cantidad (${product.unit_label})`}>
              <input
                type="number"
                step="any"
                min="0"
                aria-label={`Cantidad de ${product.name}`}
                value={qtyDraft}
                onChange={(e) => setQtyDraft(e.target.value)}
                onBlur={commitQty}
                onKeyDown={(e) => e.key === 'Enter' && commitQty()}
                className="input tabular-nums"
              />
            </Field>
            <Field label="Comercio">
              <select
                aria-label={`Comercio para ${product.name}`}
                value={item.store_override ?? ''}
                onChange={(e) => onPatch({ store_override: e.target.value || null })}
                disabled={busy || Boolean(product.store_lock)}
                className="input"
              >
                <option value="">Auto</option>
                {stores.map((s) => (
                  <option key={s.code} value={s.code}>{s.name}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" icon={ArrowLeftRight} onClick={onAlternatives} aria-label={`Alternativas de ${product.name}`}>
              Alternativas
            </Button>
            <Button size="sm" onClick={onManage}>
              Gestionar producto
            </Button>
            {item.replaces ? (
              <Button size="sm" variant="ghost" icon={Undo2} onClick={onRevert} disabled={busy}>
                Revertir cambio
              </Button>
            ) : null}
            <Button size="sm" variant="danger" icon={Trash2} onClick={onDelete} disabled={busy} aria-label={`Eliminar ${product.name}`}>
              Quitar
            </Button>
          </div>
        </div>
      ) : null}
    </li>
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
  selected,
  onSelect,
  onAsk,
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
  selected: ComprasProduct | null;
  onSelect: (id: number | null) => void;
  onAsk: (id: string) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-3" aria-hidden />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filtrar por producto, marca, categoría o EAN…"
              aria-label="Filtrar catálogo"
              className="input pl-9"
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
          <div className="scroll-x p-0.5" role="group" aria-label="Filtrar por categoría">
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
          <div className="scroll-x p-0.5" role="group" aria-label="Filtrar por tienda">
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
        <ul className="silo-list">
          {items.map((p) => {
            const open = selected?.id === p.id;
            const count = Object.keys(p.prices).length;
            return (
              <li key={p.id}>
                <Row
                  icon={Tag}
                  tone="neutral"
                  selected={open}
                  onClick={() => onSelect(open ? null : p.id)}
                  title={p.name}
                  meta={[p.category, sizeText(p), p.brand].filter(Boolean).join(' · ')}
                  trailing={<span className="text-xs font-normal text-fg-3">{count === 0 ? 'Sin precios' : count === 1 ? '1 precio' : `${count} precios`}</span>}
                >
                  {p.list_qty != null || p.store_lock || p.brand_lock ? (
                    <span className="mt-1.5 flex flex-wrap gap-1.5">
                      {p.list_qty != null ? <Badge tone="accent">Lista: {qtyText(p.list_qty, p.unit_label)}</Badge> : null}
                      {p.store_lock ? <Badge tone="warn" icon={Store}>Sólo {p.store_lock}</Badge> : null}
                      {p.brand_lock ? <Badge tone="warn" icon={Lock}>Marca fija</Badge> : null}
                    </span>
                  ) : null}
                </Row>
                {open ? (
                  <div className="space-y-3 pb-4 sm:pl-12" role="group" aria-label={`Detalle de ${p.name}`}>
                    {p.ean ? <p className="font-mono text-xs text-fg-3">EAN: {p.ean}</p> : null}
                    <ProductPrices product={p} stores={data.stores} />
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="primary" icon={Plus} onClick={() => onAddToList(p)}>
                        A la lista
                      </Button>
                      <Button size="sm" onClick={() => onEdit(p)}>
                        Gestionar
                      </Button>
                      <SiloAskButton onAsk={() => onAsk('mas-barato')}>¿Dónde está más barato?</SiloAskButton>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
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

  useSiloContext(data && !error ? despensaContext(data.items) : null);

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
      <div className="flex flex-wrap items-center justify-between gap-2">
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
        <div className="silo-list">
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
    <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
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
            className="input w-20 text-right tabular-nums"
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
            className="input w-20 text-right tabular-nums"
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
      <div className={cx(CAJA, 'space-y-3')}>
        <SectionHead title="Importar ticket" />
        <div className="flex flex-wrap gap-2">
          <Field label="Formato" className="w-40">
            <select
              id="ticket-format"
              value={format}
              onChange={(e) => {
                setFormat(e.target.value as 'coto-text' | 'csv');
                setPreview(null);
              }}
              className="input"
            >
              <option value="coto-text">Resumen COTO</option>
              <option value="csv">CSV</option>
            </select>
          </Field>
          <Field label="Comercio" className="w-40">
            <select id="ticket-store" value={store} onChange={(e) => setStore(e.target.value)} className="input">
              {stores.length ? stores.map((s) => <option key={s.code} value={s.code}>{s.name}</option>) : <option value="COTO">COTO</option>}
            </select>
          </Field>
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
          aria-label="Texto del ticket"
          className="input"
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
        <div className="silo-list">
          {tickets.map((t) => {
            const open = selectedId === t.id;
            const detail = cache[t.id];
            return (
              <div key={t.id}>
                <div className="flex items-center justify-between gap-2 py-3">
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
                  <div className="border-t border-line py-3">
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
                      <div className="silo-table-wrap">
                        <table className="silo-table">
                          <thead>
                            <tr>
                              <th>Descripción</th>
                              <th className="!text-right">Cant.</th>
                              <th className="!text-right">Unitario</th>
                              <th className="!text-right">Importe</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detail.lines.map((l) => (
                              <tr key={l.id}>
                                <td>
                                  <div className="text-fg">{l.description}</div>
                                  {l.product_name && l.product_name !== l.description ? (
                                    <div className="text-[0.72rem] text-fg-3">{l.product_name}</div>
                                  ) : null}
                                </td>
                                <td className="text-right text-fg-2 tabular-nums">
                                  {Number.isInteger(l.qty) ? l.qty : l.qty.toLocaleString('es-AR', { maximumFractionDigits: 3 })}
                                </td>
                                <td className="text-right text-fg-2 tabular-nums">{money(l.unit_price)}</td>
                                <td className="text-right font-medium text-fg tabular-nums">{money(l.amount)}</td>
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
      <form onSubmit={(e) => void saveSettings(e)} className={cx(CAJA, 'space-y-4')}>
        <SectionHead title="Presupuesto y preferencias" />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Presupuesto mensual ($)">
            <input id="cfg-budget" type="number" step="any" min="0" value={budget} onChange={(e) => setBudget(e.target.value)} className="input tabular-nums" />
          </Field>
          <Field label="Semanas por mes">
            <input id="cfg-weeks" type="number" step="1" min="1" max="6" value={weeks} onChange={(e) => setWeeks(e.target.value)} className="input tabular-nums" />
          </Field>
          <Field label="Reserva mensual ($)">
            <input id="cfg-reserve" type="number" step="any" min="0" value={reserve} onChange={(e) => setReserve(e.target.value)} className="input tabular-nums" />
          </Field>
          <Field label="Pollo semanal ($)">
            <input id="cfg-chicken" type="number" step="any" min="0" value={chickenWeek} onChange={(e) => setChickenWeek(e.target.value)} className="input tabular-nums" />
          </Field>
          <Field label="Verdulería semanal ($)">
            <input id="cfg-veg" type="number" step="any" min="0" value={vegWeek} onChange={(e) => setVegWeek(e.target.value)} className="input tabular-nums" />
          </Field>
          <Field label="Huevos semanal ($)">
            <input id="cfg-eggs" type="number" step="any" min="0" value={eggsWeek} onChange={(e) => setEggsWeek(e.target.value)} className="input tabular-nums" />
          </Field>
        </div>
        <Button type="submit" size="sm" variant="primary" icon={Settings} loading={busy}>
          Guardar ajustes
        </Button>
      </form>

      <div className={cx(CAJA, 'space-y-3')}>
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
            className="input w-24 text-right tabular-nums"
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
            className="input w-24 text-right tabular-nums"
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

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])';

/** Centrado en escritorio, hoja inferior en móvil. Esc cierra, Tab no sale y el foco vuelve a donde estaba. */
function ModalShell({ title, onClose, feedback, children }: { title: string; onClose: () => void; feedback?: React.ReactNode; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
      if (opener?.isConnected) (opener as HTMLElement).focus?.({ preventScroll: true });
    };
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'Tab' && ref.current) {
      const list = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const at = document.activeElement;
      if (e.shiftKey ? at === list[0] || at === ref.current : at === list.at(-1)) {
        e.preventDefault();
        (e.shiftKey ? list.at(-1) : list[0])?.focus();
      }
    }
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-4" data-modal-open>
      <button type="button" tabIndex={-1} aria-label="Cerrar" className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={onKeyDown}
        className="safe-bottom relative flex max-h-[90dvh] w-full max-w-2xl flex-col rounded-t-[20px] border sm:rounded-2xl"
        style={{ outline: 'none' }}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
          <h2 className="min-w-0 text-base font-semibold break-words">{title}</h2>
          <IconButton icon={X} label="Cerrar (Esc)" onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {feedback}
          {children}
        </div>
      </div>
    </div>
  );
}

function CreateProductModal({
  feedback,
  stores,
  families,
  onClose,
  onCreated,
  onError,
}: {
  feedback: React.ReactNode;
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
    <ModalShell title="Nuevo producto" onClose={onClose} feedback={feedback}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nombre" className="sm:col-span-2">
            <input id="np-name" required value={name} onChange={(e) => setName(e.target.value)} className="input" />
          </Field>
          <Field label="Categoría">
            <input id="np-cat" value={category} onChange={(e) => setCategory(e.target.value)} className="input" />
          </Field>
          <Field label="Marca">
            <input id="np-brand" value={brand} onChange={(e) => setBrand(e.target.value)} className="input" />
          </Field>
          <Field label="Tamaño">
            <input id="np-szv" type="number" step="any" min="0" value={sizeValue} onChange={(e) => setSizeValue(e.target.value)} className="input" />
          </Field>
          <Field label="Unidad">
            <select id="np-szu" value={sizeUnit} onChange={(e) => setSizeUnit(e.target.value as '' | 'g' | 'ml' | 'u')} className="input">
              <option value="">Auto</option>
              <option value="g">g</option>
              <option value="ml">ml</option>
              <option value="u">u</option>
            </select>
          </Field>
          <Field label="Familia">
            <select id="np-fam" value={family} onChange={(e) => setFamily(e.target.value)} className="input">
              <option value="">Auto</option>
              {families.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
          </Field>
          <Field label="EAN">
            <input id="np-ean" value={ean} onChange={(e) => setEan(e.target.value)} className="input font-mono" />
          </Field>
          <Field label="Comercio fijo">
            <select id="np-lock" value={storeLock} onChange={(e) => setStoreLock(e.target.value)} className="input">
              <option value="">Ninguno</option>
              {stores.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
            </select>
          </Field>
          <div className="flex items-end gap-4 pb-2 text-sm text-fg-2">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={weighted} onChange={(e) => setWeighted(e.target.checked)} /> Por kg</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={brandLock} onChange={(e) => setBrandLock(e.target.checked)} /> Marca fija</label>
          </div>
          <Field label="Notas" className="sm:col-span-2">
            <input id="np-notes" value={notes} onChange={(e) => setNotes(e.target.value)} className="input" />
          </Field>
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
  feedback,
  productId,
  stores,
  families,
  onClose,
  onChanged,
  onNotify,
  onError,
}: {
  feedback: React.ReactNode;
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
      <ModalShell title="Producto" onClose={onClose} feedback={feedback}>
        <Loading label="Cargando producto y cotizaciones…" />
      </ModalShell>
    );
  }
  if (error || !data) {
    return (
      <ModalShell title="Producto" onClose={onClose} feedback={feedback}>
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
    <ModalShell title={p.name} onClose={onClose} feedback={feedback}>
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
            <Field label="Comercio">
              <select id="mp-store" value={priceStore} onChange={(e) => setPriceStore(e.target.value)} className="input">
                {stores.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Precio ($)" className="w-28">
              <input id="mp-val" type="number" step="0.01" min="0.01" required value={priceVal} onChange={(e) => setPriceVal(e.target.value)} className="input tabular-nums" />
            </Field>
            <Field label="Nota" className="min-w-[140px] flex-1">
              <input id="mp-note" value={priceNote} onChange={(e) => setPriceNote(e.target.value)} className="input" />
            </Field>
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
          <div className="silo-list">
            {data.stores.map((st) => (
              <div key={st.code} className="py-3 text-[0.82rem]">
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
                          <div className="font-medium break-words text-fg">{cand.title}</div>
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
        <Field label="Nombre" className="sm:col-span-2">
          <input id="ep-name" required value={name} onChange={(e) => setName(e.target.value)} className="input" />
        </Field>
        <Field label="Categoría">
          <input id="ep-cat" value={category} onChange={(e) => setCategory(e.target.value)} className="input" />
        </Field>
        <Field label="Marca">
          <input id="ep-brand" value={brand} onChange={(e) => setBrand(e.target.value)} className="input" />
        </Field>
        <Field label="Tamaño">
          <input id="ep-szv" type="number" step="any" min="0" value={sizeValue} onChange={(e) => setSizeValue(e.target.value)} className="input" />
        </Field>
        <Field label="Unidad">
          <select id="ep-szu" value={sizeUnit} onChange={(e) => setSizeUnit(e.target.value as '' | 'g' | 'ml' | 'u')} className="input">
            <option value="">Sin unidad</option>
            <option value="g">g</option>
            <option value="ml">ml</option>
            <option value="u">u</option>
          </select>
        </Field>
        <Field label="Familia">
          <select id="ep-fam" value={family} onChange={(e) => setFamily(e.target.value)} className="input">
            <option value="">Sin familia</option>
            {families.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        </Field>
        <Field label="EAN">
          <input id="ep-ean" value={ean} onChange={(e) => setEan(e.target.value)} className="input font-mono" />
        </Field>
        <Field label="Comercio fijo">
          <select id="ep-lock" value={storeLock} onChange={(e) => setStoreLock(e.target.value)} className="input">
            <option value="">Ninguno</option>
            {stores.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
          </select>
        </Field>
        <div className="flex items-end gap-4 pb-2 text-sm text-fg-2">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={weighted} onChange={(e) => setWeighted(e.target.checked)} /> Por kg</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={brandLock} onChange={(e) => setBrandLock(e.target.checked)} /> Marca fija</label>
        </div>
        <Field label="Notas" className="sm:col-span-2">
          <input id="ep-notes" value={notes} onChange={(e) => setNotes(e.target.value)} className="input" />
        </Field>
      </div>
      <div className="flex justify-end">
        <Button type="submit" size="sm" variant="primary" loading={busy}>Guardar cambios</Button>
      </div>
    </form>
  );
}

function AlternativesModal({
  feedback,
  item,
  onClose,
  onSubstituted,
  onError,
}: {
  feedback: React.ReactNode;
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
    <ModalShell title={`Alternativas para ${item.product.name}`} onClose={onClose} feedback={feedback}>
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
          <div className="silo-list">
            {data.items.map((alt, idx) => (
              <div key={idx} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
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
