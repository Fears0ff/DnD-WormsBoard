import { and, asc, count, eq, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { DbHandle } from "../../db/connection";
import {
  compendiumItems,
  mediaAssets,
  type CompendiumItemRow,
} from "../../db/schema";
import { compendiumNameLower } from "../../db/searchText";
import type {
  CompendiumCardData,
  CompendiumCardDto,
} from "../../contracts/compendium";
import type { CompendiumType, Visibility } from "../../contracts/constants";
import type { UserRow } from "../../db/schema";

type Db = DbHandle;

/** Parses the stored JSON payload. Data is validated on every write. */
function parseCardData(json: string): CompendiumCardData {
  try {
    return JSON.parse(json) as CompendiumCardData;
  } catch {
    return {} as CompendiumCardData;
  }
}

/** Maps a DB row to the safe DTO (ISO timestamps, parsed typed payload). */
export function toCompendiumCardDto(row: CompendiumItemRow): CompendiumCardDto {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    source: row.source,
    isMagic: row.isMagic,
    visibility: row.visibility,
    createdBy: row.createdBy,
    imageKey: row.imageKey,
    data: parseCardData(row.data),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

export interface CompendiumListFilter {
  type?: CompendiumType;
  /** Типы, скрываемые из выдачи независимо от остальных фильтров. */
  excludeTypes?: CompendiumType[];
  search?: string;
}

export interface CompendiumListPage {
  rows: CompendiumItemRow[];
  total: number;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Условия видимости и SQL-применимые фильтры списка. Visibility: the master
 * sees everything; a player sees shared cards plus their own private ones,
 * but NEVER monsters — the type=monster filter and search cannot smuggle
 * them out either.
 *
 * Поиск — регистронезависимая подстрока по name_lower: SQLite lower() без
 * ICU не складывает кириллицу, поэтому колонка нормализуется в JS (см.
 * db/searchText.ts и миграцию 0008) — поведение совпадает с прежним
 * JS-сравнением toLowerCase().includes().
 */
export function compendiumListConditions(
  user: UserRow,
  filter: CompendiumListFilter = {},
): SQL[] {
  const conditions: SQL[] = [];
  if (user.gameRole !== "master") {
    const visible = or(
      eq(compendiumItems.visibility, "shared"),
      eq(compendiumItems.createdBy, user.id),
    );
    if (visible) conditions.push(visible);
    conditions.push(ne(compendiumItems.type, "monster"));
  }
  if (filter.type !== undefined) {
    conditions.push(eq(compendiumItems.type, filter.type));
  }
  if (filter.excludeTypes?.length) {
    conditions.push(notInArray(compendiumItems.type, filter.excludeTypes));
  }
  const search = filter.search?.trim();
  if (search) {
    conditions.push(
      sql`${compendiumItems.nameLower} LIKE '%' || ${escapeLike(search.toLowerCase())} || '%' ESCAPE '\\'`,
    );
  }
  return conditions;
}

export function listCompendiumItems(
  db: Db,
  user: UserRow,
  filter: CompendiumListFilter = {},
): CompendiumItemRow[] {
  const conditions = compendiumListConditions(user, filter);
  return db
    .select()
    .from(compendiumItems)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(asc(compendiumItems.id))
    .all();
}

/** Страница списка: COUNT(*) и LIMIT/OFFSET выполняются на стороне SQL. */
export function listCompendiumItemsPage(
  db: Db,
  user: UserRow,
  filter: CompendiumListFilter,
  page: number,
  limit: number,
): CompendiumListPage {
  const conditions = compendiumListConditions(user, filter);
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const total = db.select({ value: count() }).from(compendiumItems).where(where).get()?.value ?? 0;
  const rows = db
    .select()
    .from(compendiumItems)
    .where(where)
    .orderBy(asc(compendiumItems.id))
    .limit(limit)
    .offset((page - 1) * limit)
    .all();
  return { rows, total };
}

export function findCompendiumItemById(
  db: Db,
  id: number,
): CompendiumItemRow | undefined {
  return db.select().from(compendiumItems).where(eq(compendiumItems.id, id)).get();
}

export function countCompendiumItems(db: Db): number {
  return db.select({ value: count() }).from(compendiumItems).get()?.value ?? 0;
}

export interface CompendiumItemValues {
  type: CompendiumType;
  name: string;
  source: string;
  isMagic: boolean;
  visibility: Visibility;
  createdBy: number | null;
  imageKey: string | null;
  data: string;
}

export function insertCompendiumItem(
  db: Db,
  values: CompendiumItemValues,
): CompendiumItemRow {
  const now = Date.now();
  return db
    .insert(compendiumItems)
    .values({
      ...values,
      nameLower: compendiumNameLower(values.name),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

export function updateCompendiumItemRow(
  db: Db,
  id: number,
  patch: Partial<
    Pick<
      CompendiumItemRow,
      "name" | "source" | "isMagic" | "visibility" | "imageKey" | "data"
    >
  >,
): CompendiumItemRow | undefined {
  return db
    .update(compendiumItems)
    .set({
      ...patch,
      ...(patch.name !== undefined ? { nameLower: compendiumNameLower(patch.name) } : {}),
      updatedAt: Date.now(),
    })
    .where(eq(compendiumItems.id, id))
    .returning()
    .get();
}

export function deleteCompendiumItemRow(db: Db, id: number): void {
  db.delete(compendiumItems).where(eq(compendiumItems.id, id)).run();
}

/** Referenced images must exist (the FK alone would surface as a 500). */
export function mediaAssetExists(db: Db, key: string): boolean {
  return (
    db.select({ key: mediaAssets.key }).from(mediaAssets).where(eq(mediaAssets.key, key)).get() !==
    undefined
  );
}
