import { api } from "@/lib/api";
import { queryClient } from "@/providers/trpc";

export const charactersApi = api.characters;
export const notesApi = api.notes;

/** Ключи TanStack Query, которые строит tRPC-клиент (префиксное совпадение). */
export const charactersKey = [["characters"]] as const;
export const notesKey = [["notes"]] as const;

export function invalidateCharacters(): void {
  void queryClient.invalidateQueries({ queryKey: [...charactersKey] });
}

export function invalidateNotes(): void {
  void queryClient.invalidateQueries({ queryKey: [...notesKey] });
}
