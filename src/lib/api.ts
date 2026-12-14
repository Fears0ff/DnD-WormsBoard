import { queryClient, trpc } from "@/providers/trpc";

export interface QueryResult<T> {
  data: T | undefined;
  error: unknown;
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

export const api = trpc;

/** Ключи TanStack Query, которые строит tRPC-клиент (префиксное совпадение). */
export const authMeKey = [["auth", "me"]] as const;
export const gameStateKey = [["game", "state"]] as const;
export const usersListKey = [["users", "list"]] as const;
export const invitesListKey = [["invites", "list"]] as const;
export const compendiumListKey = [["compendium", "list"]] as const;

export function invalidateGameState(): void {
  void queryClient.invalidateQueries({ queryKey: [...gameStateKey] });
}

export function invalidateAuth(): void {
  void queryClient.invalidateQueries({ queryKey: [...authMeKey] });
}

export function invalidateUsers(): void {
  void queryClient.invalidateQueries({ queryKey: [...usersListKey] });
}

export function invalidateInvites(): void {
  void queryClient.invalidateQueries({ queryKey: [...invitesListKey] });
}

interface TrpcErrorShape {
  message?: string;
  data?: { code?: string; httpStatus?: number };
}

export function trpcErrorCode(error: unknown): string | null {
  const e = error as TrpcErrorShape | null;
  return e?.data?.code ?? null;
}

export function isUnauthorizedError(error: unknown): boolean {
  const e = error as TrpcErrorShape | null;
  return e?.data?.code === "UNAUTHORIZED" || e?.data?.httpStatus === 401;
}

export function trpcErrorMessage(error: unknown, fallback = "Ошибка запроса"): string {
  const e = error as TrpcErrorShape | null;
  if (e && typeof e.message === "string" && e.message.length > 0) return e.message;
  return fallback;
}
