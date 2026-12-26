import type { WorldEntityDto } from "@contracts/worlds";

/** Уровни географии от крупного к мелкому; индекс в массиве = позиция в пути персонажа. */
export const GEO_LEVELS = ["territory", "region", "city", "place"] as const;

/** Нормализация для поиска: регистр, ё→е, кавычки-ёлочки. */
export const normalize = (value: string) =>
  value
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[«»"“”]/g, "")
    .trim();

export type Entry = WorldEntityDto;

export interface Person {
  entity: Entry;
  /** Путь по географии: [территория, регион, город, место]; пропуски — undefined. */
  path: (Entry | undefined)[];
  faction: Entry | undefined;
  /** Нормализованный searchable-текст: имя, раса, роль, описания, фракция, локации. */
  searchText: string;
}

/** Индексирует персонажей мира: восстанавливает путь по географии, фракцию и поисковую строку. */
export function indexPeople(items: Entry[], worldId: number): Person[] {
  const byId = new Map(items.filter((item) => item.worldId === worldId).map((item) => [item.id, item]));
  const people: Person[] = [];
  for (const entity of byId.values()) {
    if (entity.type !== "character") continue;
    const path: (Entry | undefined)[] = Array(GEO_LEVELS.length).fill(undefined);
    // Поднимаемся по родителям; maxLevel не даёт цепочке идти «вверх» по уровням.
    let parentId = entity.parentId;
    let maxLevel: number = GEO_LEVELS.length;
    while (parentId != null) {
      const parent = byId.get(parentId);
      if (!parent) break;
      const level = GEO_LEVELS.findIndex((type) => type === parent.type);
      if (level < 0 || level >= maxLevel) break;
      path[level] = parent;
      maxLevel = level;
      parentId = parent.parentId;
    }
    const factionCandidate = byId.get(entity.factionId ?? -1);
    const faction = factionCandidate?.type === "faction" ? factionCandidate : undefined;
    const searchText = normalize(
      [
        entity.name,
        entity.race,
        entity.role,
        entity.statusText,
        entity.summary,
        entity.description,
        faction?.name,
        ...path.map((node) => node?.name),
      ].join(" "),
    );
    people.push({ entity, path, faction, searchText });
  }
  return people.sort((a, b) => a.entity.name.localeCompare(b.entity.name, "ru"));
}

/** Выбранные id локаций по уровням географии; undefined — уровень не выбран. */
export type Scope = (number | undefined)[];

/** Персонаж подходит под scope, если на всех выбранных уровнях (до depth) id совпадают. */
export function fits(person: Person, scope: Scope, depth: number = GEO_LEVELS.length) {
  return scope.every((id, index) => index >= depth || id === undefined || person.path[index]?.id === id);
}

export interface LocationChoice {
  id: number;
  name: string;
  /** Путь к локации, чтобы различать одноимённые («Трактир» в двух городах). */
  trail: string;
  scope: Scope;
  count: number;
}

/** Варианты для фильтра уровня index: только локации, где есть персонажи в рамках выбранного scope. */
export function choices(people: Person[], scope: Scope, index: number): LocationChoice[] {
  const byId = new Map<number, LocationChoice>();
  for (const person of people) {
    const node = person.path[index];
    if (!node || !fits(person, scope, index)) continue;
    const existing = byId.get(node.id);
    if (existing) {
      existing.count += 1;
    } else {
      byId.set(node.id, {
        id: node.id,
        name: node.name,
        trail: person.path.slice(0, index).map((part) => part?.name).filter(Boolean).join(" › "),
        scope: person.path.slice(0, index + 1).map((part) => part?.id),
        count: 1,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, "ru"));
}
