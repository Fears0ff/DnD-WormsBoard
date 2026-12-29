import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { DbHandle } from "../../db/connection";
import {
  users,
  worldEntities,
  worldEntityMaps,
  worldEventCharacters,
  worldPermissions,
  worlds,
  type WorldEntityRow,
  type WorldPermissionRow,
  type WorldRow,
} from "../../db/schema";
import { worldEntitySearchLower } from "../../db/searchText";
import type { WorldDto, WorldEntityType, WorldReviewStatus } from "../../contracts/worlds";

function countRows(db: DbHandle, condition: SQL | undefined): number {
  return db.select({ value: count() }).from(worldEntities).where(condition).get()?.value ?? 0;
}

export function toWorldDto(db: DbHandle, row: WorldRow, reviewCount?: number): WorldDto {
  return {
    id: row.id,
    name: row.name,
    comment: row.comment,
    chronologyName: row.chronologyName,
    zeroYearName: row.zeroYearName,
    isPrimary: row.isPrimary,
    createdBy: row.createdBy,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    reviewCount: reviewCount ?? countRows(db, and(
      eq(worldEntities.worldId, row.id), eq(worldEntities.reviewStatus, "review"),
    )),
  };
}

/** Счётчики ревью всех миров одним запросом (для списка миров без N+1). */
export function worldReviewCounts(db: DbHandle): Map<number, number> {
  const rows = db.select({ worldId: worldEntities.worldId, value: count() })
    .from(worldEntities).where(eq(worldEntities.reviewStatus, "review"))
    .groupBy(worldEntities.worldId).all();
  return new Map(rows.map((row) => [row.worldId, row.value]));
}

export function listWorldRows(db: DbHandle): WorldRow[] {
  return db.select().from(worlds).orderBy(desc(worlds.isPrimary), asc(worlds.name)).all();
}

export function findWorld(db: DbHandle, id: number): WorldRow | undefined {
  return db.select().from(worlds).where(eq(worlds.id, id)).get();
}

export function insertWorld(
  db: DbHandle,
  values: Omit<typeof worlds.$inferInsert, "createdAt" | "updatedAt">,
): WorldRow {
  const now = Date.now();
  return db.insert(worlds).values({ ...values, createdAt: now, updatedAt: now }).returning().get();
}

export function updateWorldRow(
  db: DbHandle,
  id: number,
  patch: Partial<Pick<WorldRow, "name" | "comment" | "chronologyName" | "zeroYearName">>,
): WorldRow | undefined {
  return db.update(worlds).set({ ...patch, updatedAt: Date.now() }).where(eq(worlds.id, id)).returning().get();
}

export function deleteWorldRow(db: DbHandle, id: number): void {
  db.delete(worlds).where(eq(worlds.id, id)).run();
}

/* ------------------------- paged entity listing ------------------------- */

export interface WorldEntityPageFilter {
  worldId: number;
  types?: WorldEntityType[];
  /** number — точное совпадение; null — только записи без родителя. */
  parentId?: number | null;
  /** number — точное совпадение; null — только записи без фракции. */
  factionId?: number | null;
  /** Записи, чья цепочка родителей содержит эту локацию. */
  locationId?: number;
  /** Каталог персонажей: основная или дополнительная открытая локация (с предками). */
  characterLocationId?: number | null;
  /** Каталог персонажей: членство во фракции, включая бывшие и старое поле. */
  characterFactionId?: number | null;
  /** Точная выборка по id. */
  ids?: number[];
  reviewStatus?: WorldReviewStatus;
  /** Регистронезависимая подстрока по name/description/race/role. */
  search?: string;
  /** Искать по открытому тексту (игрок): без скрытых полей и псевдонимов мастера. */
  openSearchOnly?: boolean;
  /** Учитывать только открытые связи персонажей (игрок); мастер видит все. */
  openLinksOnly?: boolean;
  /** Дополнительное условие видимости, добавляемое сервисом. */
  visibility?: SQL;
  sort: "name" | "date";
  page: number;
  limit: number;
}

export interface WorldEntityPage {
  rows: WorldEntityRow[];
  total: number;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function pageConditions(filter: WorldEntityPageFilter): SQL[] {
  const conditions: SQL[] = [eq(worldEntities.worldId, filter.worldId)];
  if (filter.types?.length === 1) conditions.push(eq(worldEntities.type, filter.types[0]));
  else if (filter.types?.length) conditions.push(inArray(worldEntities.type, filter.types));
  if (filter.parentId === null) conditions.push(isNull(worldEntities.parentId));
  else if (filter.parentId !== undefined) conditions.push(eq(worldEntities.parentId, filter.parentId));
  if (filter.factionId === null) conditions.push(isNull(worldEntities.factionId));
  else if (filter.factionId !== undefined) conditions.push(eq(worldEntities.factionId, filter.factionId));
  if (filter.reviewStatus !== undefined) conditions.push(eq(worldEntities.reviewStatus, filter.reviewStatus));
  if (filter.visibility) conditions.push(filter.visibility);
  if (filter.locationId !== undefined) {
    // Локация-предок: запись лежит в поддереве locationId. UNION (не ALL)
    // защищает рекурсию от циклов в данных.
    conditions.push(sql`EXISTS (
      WITH RECURSIVE subtree(id) AS (
        SELECT ${filter.locationId}
        UNION
        SELECT child.id FROM world_entities child JOIN subtree ON child.parent_id = subtree.id
      )
      SELECT 1 FROM subtree WHERE subtree.id = ${worldEntities.parentId}
    )`);
  }
  const search = filter.search?.trim();
  if (search) {
    const column = filter.openSearchOnly ? worldEntities.searchOpenLower : worldEntities.searchLower;
    conditions.push(sql`${column} LIKE '%' || ${escapeLike(search.toLowerCase())} || '%' ESCAPE '\\'`);
  }
  if (filter.ids?.length) conditions.push(inArray(worldEntities.id, filter.ids));
  // Каталог персонажей: мастеру видны все связи, игроку — только открытые.
  const openLinks = filter.openLinksOnly ? sql`AND link.visibility = 'all'` : sql``;
  if (filter.characterLocationId === null) {
    conditions.push(isNull(worldEntities.parentId));
    conditions.push(sql`NOT EXISTS (
      SELECT 1 FROM world_character_locations link
      WHERE link.character_id = ${worldEntities.id} ${openLinks}
    )`);
  } else if (filter.characterLocationId !== undefined) {
    // Основная локация или дополнительная связь в поддереве заданной.
    conditions.push(sql`(EXISTS (
      WITH RECURSIVE subtree(id) AS (
        SELECT ${filter.characterLocationId}
        UNION
        SELECT child.id FROM world_entities child JOIN subtree ON child.parent_id = subtree.id
      )
      SELECT 1 FROM subtree WHERE subtree.id = ${worldEntities.parentId}
    ) OR EXISTS (
      WITH RECURSIVE subtree(id) AS (
        SELECT ${filter.characterLocationId}
        UNION
        SELECT child.id FROM world_entities child JOIN subtree ON child.parent_id = subtree.id
      )
      SELECT 1 FROM world_character_locations link JOIN subtree ON link.location_id = subtree.id
      WHERE link.character_id = ${worldEntities.id} ${openLinks}
    ))`);
  }
  if (filter.characterFactionId === null) {
    conditions.push(isNull(worldEntities.factionId));
    conditions.push(sql`NOT EXISTS (
      SELECT 1 FROM world_character_factions link
      WHERE link.character_id = ${worldEntities.id} ${openLinks}
    )`);
  } else if (filter.characterFactionId !== undefined) {
    conditions.push(sql`(${worldEntities.factionId} = ${filter.characterFactionId} OR EXISTS (
      SELECT 1 FROM world_character_factions link
      WHERE link.character_id = ${worldEntities.id} AND link.faction_id = ${filter.characterFactionId} ${openLinks}
    ))`);
  }
  return conditions;
}

/** Стабильная сортировка: id всегда последний критерий. */
function pageOrder(filter: WorldEntityPageFilter): SQL[] {
  if (filter.sort === "date") {
    // Хронология: сначала «до нулевого года» (годы по убыванию), затем «после»
    // (годы по возрастанию); нечисловой год считается нулём, как в JS
    // (Number(year) || 0).
    return [
      sql`CASE ${worldEntities.era} WHEN 'before' THEN 0 ELSE 1 END ASC`,
      sql`CASE ${worldEntities.era} WHEN 'before' THEN -CAST(${worldEntities.year} AS INTEGER) ELSE CAST(${worldEntities.year} AS INTEGER) END ASC`,
      asc(worldEntities.id),
    ];
  }
  return [asc(worldEntities.name), asc(worldEntities.id)];
}

export function listWorldEntityPage(db: DbHandle, filter: WorldEntityPageFilter): WorldEntityPage {
  const conditions = pageConditions(filter);
  const where = and(...conditions);
  const total = countRows(db, where);
  const rows = db.select().from(worldEntities).where(where)
    .orderBy(...pageOrder(filter))
    .limit(filter.limit).offset((filter.page - 1) * filter.limit)
    .all();
  return { rows, total };
}

/** Минимальные данные для селекторов (родители, фракции, участники, скоупы прав). */
export function listWorldEntityOptions(
  db: DbHandle,
  filter: { worldId: number; types: WorldEntityType[]; reviewStatus?: WorldReviewStatus; visibility?: SQL },
): Array<Pick<WorldEntityRow, "id" | "name" | "type" | "parentId">> {
  const conditions: SQL[] = [eq(worldEntities.worldId, filter.worldId), inArray(worldEntities.type, filter.types)];
  if (filter.reviewStatus !== undefined) conditions.push(eq(worldEntities.reviewStatus, filter.reviewStatus));
  if (filter.visibility) conditions.push(filter.visibility);
  return db.select({ id: worldEntities.id, name: worldEntities.name, type: worldEntities.type, parentId: worldEntities.parentId })
    .from(worldEntities).where(and(...conditions))
    .orderBy(asc(worldEntities.name), asc(worldEntities.id)).all();
}

/* ------------------------------ single reads ----------------------------- */

export function findWorldEntity(db: DbHandle, id: number): WorldEntityRow | undefined {
  return db.select().from(worldEntities).where(eq(worldEntities.id, id)).get();
}

export function listWorldEntitiesByIds(db: DbHandle, ids: number[]): WorldEntityRow[] {
  if (!ids.length) return [];
  return db.select().from(worldEntities).where(inArray(worldEntities.id, ids)).all();
}

export function findOwnedDraft(db: DbHandle, publishedId: number, authorId: number): WorldEntityRow | undefined {
  return db.select().from(worldEntities).where(and(
    eq(worldEntities.draftOfId, publishedId), eq(worldEntities.authorId, authorId),
  )).get();
}

export function listEntityDrafts(db: DbHandle, id: number): WorldEntityRow[] {
  return db.select().from(worldEntities).where(eq(worldEntities.draftOfId, id)).all();
}

export function listEntityChildren(db: DbHandle, id: number): WorldEntityRow[] {
  return db.select().from(worldEntities).where(eq(worldEntities.parentId, id)).all();
}

export function listEntityChildrenCount(db: DbHandle, id: number): number {
  return countRows(db, eq(worldEntities.parentId, id));
}

/* --------------------------- batch relation reads ------------------------ */

/** Карты всех переданных записей одним запросом, сгруппированные по entityId. */
export function listMapKeysFor(db: DbHandle, entityIds: number[]): Map<number, string[]> {
  const result = new Map<number, string[]>();
  if (!entityIds.length) return result;
  const rows = db.select({ entityId: worldEntityMaps.entityId, key: worldEntityMaps.imageKey })
    .from(worldEntityMaps).where(inArray(worldEntityMaps.entityId, entityIds))
    .orderBy(asc(worldEntityMaps.position)).all();
  for (const row of rows) {
    const list = result.get(row.entityId);
    if (list) list.push(row.key);
    else result.set(row.entityId, [row.key]);
  }
  return result;
}

/** Участники всех переданных событий одним запросом, по eventId. */
export function listEventCharacterIdsFor(db: DbHandle, eventIds: number[]): Map<number, number[]> {
  const result = new Map<number, number[]>();
  if (!eventIds.length) return result;
  const rows = db.select({ eventId: worldEventCharacters.eventId, characterId: worldEventCharacters.characterId })
    .from(worldEventCharacters).where(inArray(worldEventCharacters.eventId, eventIds))
    .orderBy(asc(worldEventCharacters.characterId)).all();
  for (const row of rows) {
    const list = result.get(row.eventId);
    if (list) list.push(row.characterId);
    else result.set(row.eventId, [row.characterId]);
  }
  return result;
}

/** Id событий, в которых участвует персонаж (для карточки связанных записей). */
export function listEventIdsByCharacter(db: DbHandle, characterId: number): number[] {
  return db.select({ eventId: worldEventCharacters.eventId }).from(worldEventCharacters)
    .where(eq(worldEventCharacters.characterId, characterId)).all().map((row) => row.eventId);
}

export function insertWorldEntity(
  db: DbHandle,
  values: Omit<typeof worldEntities.$inferInsert, "createdAt" | "updatedAt" | "version" | "searchLower" | "searchOpenLower">,
): WorldEntityRow {
  const now = Date.now();
  // Открытый текст совпадает с мастерским, пока скрытые поля не пересчитаны
  // сервисом (refreshCharacterSearchText для персонажей).
  const searchLower = worldEntitySearchLower({
    name: values.name,
    description: values.description ?? "",
    race: values.race ?? "",
    role: values.role ?? "",
  });
  return db.insert(worldEntities).values({
    ...values,
    searchLower,
    searchOpenLower: searchLower,
    createdAt: now,
    updatedAt: now,
  }).returning().get();
}

export function updateWorldEntityRow(
  db: DbHandle,
  id: number,
  patch: Partial<Omit<WorldEntityRow, "id" | "createdAt" | "updatedAt" | "version" | "searchLower" | "searchOpenLower">>,
  expectedVersion?: number,
): WorldEntityRow | undefined {
  let searchLower: string | undefined;
  if (patch.name !== undefined || patch.description !== undefined || patch.race !== undefined || patch.role !== undefined) {
    const current = findWorldEntity(db, id);
    if (current) {
      searchLower = worldEntitySearchLower({
        name: patch.name ?? current.name,
        description: patch.description ?? current.description,
        race: patch.race ?? current.race,
        role: patch.role ?? current.role,
      });
    }
  }
  return db.update(worldEntities).set({
    ...patch,
    ...(searchLower !== undefined ? { searchLower, searchOpenLower: searchLower } : {}),
    version: sql`${worldEntities.version} + 1`, updatedAt: Date.now(),
  }).where(and(
    eq(worldEntities.id, id),
    ...(expectedVersion !== undefined ? [eq(worldEntities.version, expectedVersion)] : []),
  )).returning().get();
}

export function deleteWorldEntityRow(db: DbHandle, id: number): void {
  db.delete(worldEntities).where(eq(worldEntities.id, id)).run();
}

export function listMapKeys(db: DbHandle, entityId: number): string[] {
  return db.select({ key: worldEntityMaps.imageKey }).from(worldEntityMaps)
    .where(eq(worldEntityMaps.entityId, entityId)).orderBy(asc(worldEntityMaps.position)).all().map((row) => row.key);
}

export function replaceMapKeys(db: DbHandle, entityId: number, keys: string[]): void {
  db.delete(worldEntityMaps).where(eq(worldEntityMaps.entityId, entityId)).run();
  if (keys.length) {
    db.insert(worldEntityMaps).values([...new Set(keys)].map((imageKey, position) => ({ entityId, imageKey, position }))).run();
  }
}

export function listEventCharacterIds(db: DbHandle, eventId: number): number[] {
  return db.select({ id: worldEventCharacters.characterId }).from(worldEventCharacters)
    .where(eq(worldEventCharacters.eventId, eventId)).orderBy(asc(worldEventCharacters.characterId)).all().map((row) => row.id);
}

export function replaceEventCharacters(db: DbHandle, eventId: number, characterIds: number[]): void {
  db.delete(worldEventCharacters).where(eq(worldEventCharacters.eventId, eventId)).run();
  if (characterIds.length) {
    db.insert(worldEventCharacters).values([...new Set(characterIds)].map((characterId) => ({ eventId, characterId }))).run();
  }
}

export function copyEventCharacters(db: DbHandle, sourceId: number, targetId: number): void {
  replaceEventCharacters(db, targetId, listEventCharacterIds(db, sourceId));
}

export function listWorldPermissionRows(db: DbHandle, worldId: number): WorldPermissionRow[] {
  return db.select().from(worldPermissions).where(eq(worldPermissions.worldId, worldId)).orderBy(asc(worldPermissions.id)).all();
}

export function listUserPermissionRows(db: DbHandle, worldId: number, userId: number): WorldPermissionRow[] {
  return db.select().from(worldPermissions).where(and(
    eq(worldPermissions.worldId, worldId), eq(worldPermissions.userId, userId),
  )).all();
}

export function replaceWorldPermission(
  db: DbHandle,
  values: { worldId: number; entityId: number | null; userId: number; canAdd: boolean; canEdit: boolean },
): WorldPermissionRow {
  const condition = and(
    eq(worldPermissions.worldId, values.worldId),
    eq(worldPermissions.userId, values.userId),
    values.entityId === null ? isNull(worldPermissions.entityId) : eq(worldPermissions.entityId, values.entityId),
  );
  db.delete(worldPermissions).where(condition).run();
  return db.insert(worldPermissions).values({ ...values, createdAt: Date.now() }).returning().get();
}

export function deleteWorldPermission(db: DbHandle, id: number): void {
  db.delete(worldPermissions).where(eq(worldPermissions.id, id)).run();
}

export function authorNames(db: DbHandle, rows: Array<Pick<WorldEntityRow, "authorId">>): Map<number, string> {
  const ids = [...new Set(rows.map((row) => row.authorId))];
  if (!ids.length) return new Map();
  const authors = db.select({ id: users.id, name: users.displayName, login: users.loginNormalized })
    .from(users).where(inArray(users.id, ids)).all();
  return new Map(authors.map((author) => [author.id, author.name || author.login]));
}

export function countWorldEntities(db: DbHandle, worldId: number, type?: WorldEntityType): number {
  return countRows(db, type
    ? and(eq(worldEntities.worldId, worldId), eq(worldEntities.type, type))
    : eq(worldEntities.worldId, worldId));
}
