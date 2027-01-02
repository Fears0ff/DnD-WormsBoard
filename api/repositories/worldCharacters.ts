import { and, asc, count, isNull, isNotNull, type SQL, eq, inArray, or } from "drizzle-orm";
import type { DbHandle } from "../../db/connection";
import {
  worldCharacterFactions,
  worldCharacterHiddenFields,
  worldCharacterLocations,
  worldCharacterProfiles,
  worldCharacterRelationships,
  worldEntities,
  worldEventCharacters,
  type WorldCharacterFactionRow,
  type WorldCharacterLocationRow,
  type WorldCharacterProfileRow,
  type WorldCharacterRelationshipRow,
  type WorldEventCharacterRow,
} from "../../db/schema";
import { worldEntitySearchLower } from "../../db/searchText";
import type { WorldVisibility } from "../../contracts/worlds";
import { findWorldEntity } from "./worlds";

/**
 * Карточка персонажа энциклопедии: профиль, скрытые поля и связи.
 * Только SQL — проверки мира, типов и прав остаются в worldService.
 * Удаление самой записи чистит все связи каскадом FK (ON DELETE CASCADE).
 */

/* ------------------------------ профиль ------------------------------ */

export function getCharacterProfileRow(db: DbHandle, characterId: number): WorldCharacterProfileRow | undefined {
  return db.select().from(worldCharacterProfiles).where(eq(worldCharacterProfiles.entityId, characterId)).get();
}

/** Отсутствие строки трактуется как пустой профиль старой записи. */
export function upsertCharacterProfileRow(
  db: DbHandle,
  characterId: number,
  patch: Partial<Omit<WorldCharacterProfileRow, "entityId">>,
): void {
  db.insert(worldCharacterProfiles)
    .values({ entityId: characterId, ...patch })
    .onConflictDoUpdate({ target: worldCharacterProfiles.entityId, set: patch })
    .run();
}

/* ---------------------------- скрытые поля ---------------------------- */

export function listCharacterHiddenFields(db: DbHandle, characterId: number): string[] {
  return db.select({ field: worldCharacterHiddenFields.field })
    .from(worldCharacterHiddenFields)
    .where(eq(worldCharacterHiddenFields.characterId, characterId))
    .all()
    .map((row) => row.field);
}

export function replaceCharacterHiddenFields(db: DbHandle, characterId: number, fields: string[]): void {
  db.delete(worldCharacterHiddenFields).where(eq(worldCharacterHiddenFields.characterId, characterId)).run();
  if (fields.length) {
    db.insert(worldCharacterHiddenFields).values(fields.map((field) => ({ characterId, field }))).run();
  }
}

/** Пакетная загрузка скрытых полей для маскирования общего DTO (без N+1). */
export function listHiddenFieldsFor(db: DbHandle, characterIds: number[]): Map<number, string[]> {
  const result = new Map<number, string[]>();
  if (!characterIds.length) return result;
  const rows = db.select({ characterId: worldCharacterHiddenFields.characterId, field: worldCharacterHiddenFields.field })
    .from(worldCharacterHiddenFields).where(inArray(worldCharacterHiddenFields.characterId, characterIds))
    .all();
  for (const row of rows) {
    const list = result.get(row.characterId);
    if (list) list.push(row.field);
    else result.set(row.characterId, [row.field]);
  }
  return result;
}

/* ----------------------------- локации ----------------------------- */

export function listCharacterLocationRows(db: DbHandle, characterId: number): WorldCharacterLocationRow[] {
  return db.select().from(worldCharacterLocations).where(eq(worldCharacterLocations.characterId, characterId)).all();
}

export function replaceCharacterLocationRows(
  db: DbHandle,
  characterId: number,
  rows: { locationId: number; note: string; visibility: WorldVisibility }[],
): void {
  db.delete(worldCharacterLocations).where(eq(worldCharacterLocations.characterId, characterId)).run();
  if (rows.length) {
    db.insert(worldCharacterLocations).values(rows.map((row) => ({ characterId, ...row }))).run();
  }
}

/* ------------------------------ фракции ------------------------------ */

export function listCharacterFactionRows(db: DbHandle, characterId: number): WorldCharacterFactionRow[] {
  return db.select().from(worldCharacterFactions).where(eq(worldCharacterFactions.characterId, characterId)).all();
}

export function replaceCharacterFactionRows(
  db: DbHandle,
  characterId: number,
  rows: { factionId: number; role: string; former: boolean; visibility: WorldVisibility }[],
): void {
  db.delete(worldCharacterFactions).where(eq(worldCharacterFactions.characterId, characterId)).run();
  if (rows.length) {
    db.insert(worldCharacterFactions).values(rows.map((row) => ({ characterId, ...row }))).run();
  }
}

/* -------------------- участие в событиях (по персонажу) -------------------- */

export function listCharacterEventRows(db: DbHandle, characterId: number): WorldEventCharacterRow[] {
  return db.select().from(worldEventCharacters).where(eq(worldEventCharacters.characterId, characterId)).all();
}

/** Перезаписывает только строки этого персонажа; состав других участников не трогает. */
export function replaceCharacterEventRows(
  db: DbHandle,
  characterId: number,
  rows: { eventId: number; note: string; visibility: WorldVisibility }[],
): void {
  db.delete(worldEventCharacters).where(eq(worldEventCharacters.characterId, characterId)).run();
  if (rows.length) {
    db.insert(worldEventCharacters).values(rows.map((row) => ({ characterId, ...row }))).run();
  }
}

/* ------------------------------ связи ------------------------------ */

export function listCharacterRelationshipRows(db: DbHandle, characterId: number): WorldCharacterRelationshipRow[] {
  return db.select().from(worldCharacterRelationships)
    .where(or(
      eq(worldCharacterRelationships.leftCharacterId, characterId),
      eq(worldCharacterRelationships.rightCharacterId, characterId),
    ))
    .all();
}

/**
 * Сохраняет пару в нормализованном виде (left < right): при редактировании
 * с другой стороны обновляется та же строка, подписи переставляются.
 */
export function upsertRelationshipRow(db: DbHandle, input: {
  characterId: number;
  otherId: number;
  label: string;
  reverseLabel: string;
  visibility: WorldVisibility;
}): void {
  const leftId = Math.min(input.characterId, input.otherId);
  const rightId = Math.max(input.characterId, input.otherId);
  const leftLabel = input.characterId === leftId ? input.label : input.reverseLabel;
  const rightLabel = input.characterId === rightId ? input.label : input.reverseLabel;
  db.insert(worldCharacterRelationships)
    .values({ leftCharacterId: leftId, rightCharacterId: rightId, leftLabel, rightLabel, visibility: input.visibility })
    .onConflictDoUpdate({
      target: [worldCharacterRelationships.leftCharacterId, worldCharacterRelationships.rightCharacterId],
      set: { leftLabel, rightLabel, visibility: input.visibility },
    })
    .run();
}

export function deleteRelationshipRow(db: DbHandle, firstId: number, secondId: number): void {
  db.delete(worldCharacterRelationships).where(and(
    eq(worldCharacterRelationships.leftCharacterId, Math.min(firstId, secondId)),
    eq(worldCharacterRelationships.rightCharacterId, Math.max(firstId, secondId)),
  )).run();
}

/* ---------------------------- поисковый текст ---------------------------- */

/**
 * Пересчитывает поисковый текст персонажа после изменения записи, профиля
 * или скрытых полей. Мастерский вариант (search_lower) включает всё и
 * псевдонимы; открытый (search_open_lower) — только нескрытые поля.
 * Версия и updatedAt записи не трогаются: текст производный.
 */
export function refreshCharacterSearchText(db: DbHandle, characterId: number): void {
  const entity = findWorldEntity(db, characterId);
  if (!entity || entity.type !== "character") return;
  const profile = getCharacterProfileRow(db, characterId);
  const hidden = new Set(listCharacterHiddenFields(db, characterId));
  const aliases = (profile?.aliases ?? "").toLowerCase();
  const masterText = [
    worldEntitySearchLower({ name: entity.name, description: entity.description, race: entity.race, role: entity.role }),
    aliases,
  ].filter(Boolean).join(" ");
  const openText = [
    worldEntitySearchLower({
      name: entity.name,
      description: hidden.has("description") ? "" : entity.description,
      race: hidden.has("race") ? "" : entity.race,
      role: hidden.has("role") ? "" : entity.role,
    }),
    hidden.has("aliases") ? "" : aliases,
  ].filter(Boolean).join(" ");
  db.update(worldEntities).set({ searchLower: masterText, searchOpenLower: openText })
    .where(eq(worldEntities.id, characterId)).run();
}

/**
 * Обе таблицы уникальны по паре персонаж–цель. Поэтому один персонаж
 * занимает одну строку даже при совпадении основной и дополнительной связи.
 * Скрытые связи исключаем до подсчёта и разбиения списка на страницы.
 */
export function linkedCharacterPage(
  db: DbHandle,
  target: { worldId: number; id: number; type: string },
  visibility: SQL | undefined,
  isMaster: boolean,
  page: number,
  limit: number,
) {
  const members = worldCharacterFactions;
  const locations = worldCharacterLocations;
  const hidden = worldCharacterHiddenFields;
  const characters = worldEntities;
  const faction = target.type === "faction";
  const primary = and(eq(characters.parentId, target.id), isMaster ? undefined : isNull(hidden.characterId));
  // Старый faction_id учитывается только в отсутствие явной записи о членстве.
  const related = faction
    ? or(
      and(isNull(members.characterId), eq(characters.factionId, target.id)),
      isMaster ? isNotNull(members.characterId) : eq(members.visibility, "all"),
    )
    : or(primary, isNotNull(locations.characterId));
  const condition = and(
    eq(characters.worldId, target.worldId), eq(characters.type, "character"), visibility, related,
  );
  const query = () => db.select({
    id: characters.id, name: characters.name, visibility: characters.visibility,
    parentId: characters.parentId, hiddenParent: hidden.characterId,
    note: locations.note, locationVisibility: locations.visibility,
    role: members.role, former: members.former, membershipVisibility: members.visibility,
  }).from(characters)
    .leftJoin(members, and(
      eq(members.characterId, characters.id), eq(members.factionId, target.id),
    ))
    .leftJoin(locations, and(
      eq(locations.characterId, characters.id), eq(locations.locationId, target.id),
      isMaster ? undefined : eq(locations.visibility, "all"),
    ))
    .leftJoin(hidden, and(eq(hidden.characterId, characters.id), eq(hidden.field, "parentId")))
    .where(condition);
  const total = db.select({ value: count() }).from(query().as("linked")).get()?.value ?? 0;
  const rows = query().orderBy(asc(characters.name), asc(characters.id))
    .limit(limit).offset((page - 1) * limit).all();
  return { rows, total };
}
