import type { WorldEntityType } from "@contracts/worlds";

/** Уровни географии от корня вниз — основа каскадного выбора локации. */
export const LOCATION_CHAIN: WorldEntityType[] = ["territory", "region", "city", "place"];

/** Минимальный набор полей записи для работы с цепочкой географии. */
export interface GeoChainEntity {
  id: number;
  type: WorldEntityType;
  name: string;
  parentId: number | null;
}

/**
 * Разворачивает parentId записи в каскад [территория, регион, город, место].
 * Защита от циклов: повторный id обрывает подъём по предкам.
 */
export function restoreGeoChain(entities: GeoChainEntity[], parentId: number | null): (number | null)[] {
  const chain: (number | null)[] = [null, null, null, null];
  const byId = new Map(entities.map((item) => [item.id, item]));
  const seen = new Set<number>();
  let cursor = parentId !== null ? byId.get(parentId) : undefined;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    const level = LOCATION_CHAIN.indexOf(cursor.type);
    if (level >= 0) chain[level] = cursor.id;
    cursor = cursor.parentId !== null ? byId.get(cursor.parentId) : undefined;
  }
  return chain;
}

/**
 * Каскад после выбора элемента на уровне level: сам элемент, все предки
 * подтягиваются автоматически, уровни ниже сбрасываются. value null —
 * просто снять выбор с уровня и всех нижележащих.
 */
export function geoChainAfterSelect(
  entities: GeoChainEntity[],
  level: number,
  selectedId: number | null,
): (number | null)[] {
  const chain: (number | null)[] = [null, null, null, null];
  if (selectedId === null) return chain;
  const byId = new Map(entities.map((item) => [item.id, item]));
  const picked = byId.get(selectedId);
  if (!picked) return chain;
  chain[level] = picked.id;
  const seen = new Set<number>([picked.id]);
  let cursor = picked;
  while (cursor.parentId !== null) {
    const parent = byId.get(cursor.parentId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    const parentLevel = LOCATION_CHAIN.indexOf(parent.type);
    if (parentLevel >= 0) chain[parentLevel] = parent.id;
    cursor = parent;
  }
  return chain;
}

/**
 * Подпись варианта со «хлебными крошками» предков: «Город · Регион · Территория».
 * Нужна, чтобы отличать одноимённые локации разных родителей и чтобы поиск
 * находил вложенные записи по имени предка.
 */
export function geoBreadcrumb(entities: GeoChainEntity[], id: number): string {
  const byId = new Map(entities.map((item) => [item.id, item]));
  const start = byId.get(id);
  if (!start) return "";
  const parts = [start.name];
  const seen = new Set<number>([start.id]);
  let cursor = start;
  while (cursor.parentId !== null) {
    const parent = byId.get(cursor.parentId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    parts.push(parent.name);
    cursor = parent;
  }
  return parts.join(" · ");
}
