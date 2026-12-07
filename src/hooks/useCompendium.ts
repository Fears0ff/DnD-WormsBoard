import { useCallback, useMemo, useState } from "react";
import { api, trpcErrorMessage } from "@/lib/api";
import { queryClient } from "@/providers/trpc";
import {
  fileToBase64,
  mediaApi,
  validatePickedImage,
} from "@/lib/media";
import type {
  CompendiumCardDto,
  CompendiumGetResultDto,
  CompendiumListInput,
  CompendiumListResultDto,
} from "@contracts/compendium";

/**
 * Хуки данных компедиума поверх фасада api.compendium (см. src/lib/api.ts).
 * Realtime-инвалидация compendium.changed уже подключена в useGameSync
 * (ключ compendiumListKey); мутации инвалидируют префикс ["compendium"],
 * покрывая и list, и get.
 */

export const compendiumQueryKey = [["compendium"]] as const;

export function invalidateCompendium(): void {
  void queryClient.invalidateQueries({ queryKey: [...compendiumQueryKey] });
}

export function useCompendiumCards(
  input: CompendiumListInput | undefined,
  options?: { enabled?: boolean; refetchInterval?: number | false },
) {
  return api.compendium.list.useQuery(input, {
    retry: 1,
    refetchOnWindowFocus: true,
    ...options,
  }) as {
    data: CompendiumListResultDto | undefined;
    error: unknown;
    isError: boolean;
    isLoading: boolean;
    isFetching: boolean;
    refetch: () => Promise<unknown>;
  };
}

export interface CompendiumPage {
  items: CompendiumCardDto[];
  total: number;
  hasMore: boolean;
  loadMore: () => void;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
}

interface CompendiumPageState {
  filterKey: string;
  page: number;
  segments: Record<number, CompendiumCardDto[]>;
  total: number;
}

/**
 * Постраничная загрузка компендиума с постепенной подгрузкой («Показать
 * ещё»): каждая страница — отдельный запрос с LIMIT/OFFSET и SQL COUNT(*)
 * на сервере. При смене фильтров список начинается с первой страницы.
 */
export function useCompendiumPagedCards(
  filter: Omit<CompendiumListInput, "page" | "limit">,
  options?: { enabled?: boolean; refetchInterval?: number | false; limit?: number },
): CompendiumPage {
  const limit = options?.limit ?? 100;
  const filterKey = JSON.stringify(filter);
  const [state, setState] = useState<CompendiumPageState>({ filterKey, page: 1, segments: {}, total: 0 });
  const page = state.filterKey === filterKey ? state.page : 1;
  const query = useCompendiumCards(
    { ...filter, page, limit },
    { enabled: options?.enabled, refetchInterval: options?.refetchInterval },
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
    const out: CompendiumCardDto[] = [];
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

export function useCompendiumCard(
  id: number | null,
  options?: { enabled?: boolean },
) {
  return api.compendium.get.useQuery(
    { id: id ?? 0 },
    { enabled: (options?.enabled ?? true) && id !== null && id > 0, retry: 1 },
  ) as {
    data: CompendiumGetResultDto | undefined;
    error: unknown;
    isError: boolean;
    isLoading: boolean;
    refetch: () => Promise<unknown>;
  };
}

/** Мутации компедиума с инвалидацией кэша после успеха. */
export function useCompendiumMutations() {
  const create = api.compendium.create.useMutation({
    onSuccess: () => invalidateCompendium(),
  });
  const update = api.compendium.update.useMutation({
    onSuccess: () => invalidateCompendium(),
  });
  const remove = api.compendium.remove.useMutation({
    onSuccess: () => invalidateCompendium(),
  });
  const copy = api.compendium.copy.useMutation({
    onSuccess: () => invalidateCompendium(),
  });
  const importJson = api.compendium.importJson.useMutation({
    onSuccess: () => invalidateCompendium(),
  });
  return { create, update, remove, copy, importJson };
}

export interface CompendiumImageUpload {
  /** Загружает файл и возвращает ключ хранилища; ошибка — строкой. */
  upload: (file: File, compendiumId?: number) => Promise<string | null>;
  isPending: boolean;
  error: string | null;
  clearError: () => void;
}

/**
 * Загрузка изображения карточки через media.uploadImage (purpose "compendium").
 * Для редактирования передаётся compendiumId — так игрокам доступна загрузка
 * только для собственных карточек, а мастеру — для любых.
 */
export function useCompendiumImageUpload(): CompendiumImageUpload {
  const uploadMutation = mediaApi.uploadImage.useMutation();
  const [error, setError] = useState<string | null>(null);

  const upload = useCallback(
    async (file: File, compendiumId?: number): Promise<string | null> => {
      const problem = validatePickedImage(file);
      if (problem) {
        setError(problem);
        return null;
      }
      setError(null);
      try {
        const dataBase64 = await fileToBase64(file);
        const asset = await uploadMutation.mutateAsync({
          dataBase64,
          purpose: "compendium",
          ...(compendiumId !== undefined ? { compendiumId } : {}),
        });
        return asset.key;
      } catch (e) {
        setError(trpcErrorMessage(e, "Не удалось загрузить изображение"));
        return null;
      }
    },
    [uploadMutation],
  );

  return {
    upload,
    isPending: uploadMutation.isPending,
    error,
    clearError: () => setError(null),
  };
}
