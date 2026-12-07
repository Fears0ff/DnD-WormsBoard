import { useEffect, useMemo, useState } from "react";
import { trpc } from "@/providers/trpc";
import type { WorldEntityDto, WorldEntityListInput } from "@contracts/worlds";

/** Дебаунс строки поиска, чтобы не слать запрос на каждое нажатие. */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export type WorldEntityFilter = Omit<WorldEntityListInput, "worldId" | "page" | "limit" | "sort"> & {
  sort?: "name" | "date";
};

export interface WorldEntityPage {
  items: WorldEntityDto[];
  total: number;
  hasMore: boolean;
  loadMore: () => void;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
}

interface PageState {
  filterKey: string;
  page: number;
  segments: Record<number, WorldEntityDto[]>;
  total: number;
}

/**
 * Постраничная загрузка записей мира с постепенной подгрузкой («Показать
 * ещё»): каждая страница — отдельный серверный запрос с LIMIT/OFFSET,
 * сегменты склеиваются по порядку. При смене фильтров список начинается
 * с первой страницы.
 */
export function useWorldEntities(
  worldId: number,
  filter: WorldEntityFilter,
  limit = 50,
  options?: { refetchInterval?: number | false },
): WorldEntityPage {
  const filterKey = JSON.stringify({ worldId, filter, limit });
  const [state, setState] = useState<PageState>({ filterKey, page: 1, segments: {}, total: 0 });
  const page = state.filterKey === filterKey ? state.page : 1;
  const query = trpc.worlds.listEntities.useQuery(
    { ...filter, worldId, page, limit },
    { retry: 1, refetchOnWindowFocus: true, ...options },
  );

  // Условная корректировка состояния во время render — рекомендованный
  // React-паттерн для состояния, производного от новых данных запроса:
  // свежий сегмент страницы складывается в накопитель, при смене фильтров
  // накопитель сбрасывается на первую страницу.
  const data = query.data;
  if (state.filterKey !== filterKey) {
    setState({ filterKey, page: 1, segments: {}, total: 0 });
  } else if (data && state.segments[data.page] !== data.items) {
    setState((prev) => ({
      ...prev,
      segments: { ...prev.segments, [data.page]: data.items },
      total: data.total,
    }));
  }

  const { items, total } = useMemo(() => {
    if (state.filterKey !== filterKey) return { items: [], total: 0 };
    const out: WorldEntityDto[] = [];
    for (let p = 1; p <= page; p += 1) out.push(...(state.segments[p] ?? []));
    return { items: out, total: state.total };
  }, [state, filterKey, page]);
  const hasMore = items.length < total;
  return {
    items,
    total,
    hasMore,
    loadMore: () => {
      if (hasMore && !query.isFetching) setState((prev) => ({ ...prev, page: prev.page + 1 }));
    },
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  };
}
