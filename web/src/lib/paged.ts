// Listados paginados de /api/items con "Cargar más" que no resetea el scroll:
// al refrescar (version) recarga lo ya visible; al cambiar filtros vuelve a la primera página.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, qs } from './api';
import { useApp } from './app';
import type { Item, ItemsPage } from './types';

export type ItemsQuery = Record<string, string | number | null | undefined>;

export type PagedItems = {
  items: Item[] | undefined;
  total: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: Error | null;
  /** Lo visible corresponde a los filtros pedidos. Mientras se cambia de filtro o de ámbito es false. */
  current: boolean;
  loadMore: () => void;
};

const MAX_LIMIT = 100;

export function usePagedItems(params: ItemsQuery, pageSize = 30, enabled = true): PagedItems {
  const { version } = useApp();
  const key = JSON.stringify(params);
  const [page, setPage] = useState<{ key: string; items: Item[]; total: number; hasMore: boolean } | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadedRef = useRef(0);
  const lastKeyRef = useRef<string | null>(null);
  const reqRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const req = ++reqRef.current;
    const sameKey = lastKeyRef.current === key;
    lastKeyRef.current = key;
    const limit = sameKey ? Math.min(MAX_LIMIT, Math.max(pageSize, loadedRef.current)) : pageSize;
    setLoading(true);
    api<ItemsPage>(`/items${qs({ ...(JSON.parse(key) as ItemsQuery), limit, offset: 0 })}`)
      .then((d) => {
        if (req !== reqRef.current) return;
        loadedRef.current = d.items.length;
        setPage({ key, items: d.items, total: d.total, hasMore: d.hasMore });
        setError(null);
      })
      .catch((e: unknown) => {
        if (req !== reqRef.current) return;
        setError(e instanceof Error ? e : new Error(String(e)));
      })
      .finally(() => {
        if (req === reqRef.current) setLoading(false);
      });
  }, [key, version, pageSize, enabled]);

  const loadMore = useCallback(() => {
    if (!page || !page.hasMore || loadingMore) return;
    const req = reqRef.current;
    setLoadingMore(true);
    api<ItemsPage>(`/items${qs({ ...(JSON.parse(page.key) as ItemsQuery), limit: pageSize, offset: page.items.length })}`)
      .then((d) => {
        if (req !== reqRef.current) return;
        setPage((prev) => {
          if (!prev || prev.key !== page.key) return prev;
          const seen = new Set(prev.items.map((i) => i.id));
          const items = [...prev.items, ...d.items.filter((i) => !seen.has(i.id))];
          loadedRef.current = items.length;
          return { ...prev, items, total: d.total, hasMore: d.hasMore };
        });
      })
      .catch((e: unknown) => setError(e instanceof Error ? e : new Error(String(e))))
      .finally(() => setLoadingMore(false));
  }, [page, pageSize, loadingMore]);

  // Al cambiar de filtro se conserva lo anterior mientras carga. Si la carga falla no se muestra: es de otra selección.
  const current = page?.key === key;
  const shown = page && (current || !error) ? page : null;
  return {
    items: shown?.items,
    total: shown?.total ?? 0,
    hasMore: shown?.hasMore ?? false,
    current,
    loading,
    loadingMore,
    error,
    loadMore,
  };
}
