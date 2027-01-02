import { TRPCError } from "@trpc/server";
import type { AppDatabase, DbHandle } from "../../db/connection";
import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import { worldEntities as worldEntitiesTable, worlds as worldsTable, type UserRow, type WorldEntityRow, type WorldPermissionRow, type WorldRow } from "../../db/schema";
import type {
  worldApproveInputSchema,
  WorldDto,
  WorldEntityCreateInput,
  WorldEntityDetailsDto,
  WorldEntityDto,
  WorldEntityListInput,
  WorldEntityListResultDto,
  WorldCharacterGroupDto,
  WorldCharacterGroupsInput,
  WorldLinkedCharactersInput,
  WorldLinkedCharacterDto,
  WorldEntityReferenceDto,
  WorldEntityUpdateInput,
  WorldMetaDto,
  WorldOptionsInput,
  WorldPermissionDto,
  WorldWikiExportInput,
  WorldWikiExportResultDto,
  WorldWikiImportInput,
  WorldWikiImportResultDto,
} from "../../contracts/worlds";
import type { z } from "zod";
import {
  authorNames,
  copyEventCharacters,
  deleteWorldEntityRow,
  deleteWorldPermission,
  deleteWorldRow,
  findOwnedDraft,
  findWorld,
  findWorldEntity,
  insertWorld,
  insertWorldEntity,
  listEntityChildrenCount,
  listEntityDrafts,
  listEventCharacterIdsFor,
  listEventIdsByCharacter,
  listMapKeys,
  listMapKeysFor,
  listUserPermissionRows,
  listWorldEntitiesByIds,
  listWorldEntityOptions,
  listWorldEntityPage,
  listWorldPermissionRows,
  listWorldRows,
  replaceEventCharacters,
  replaceMapKeys,
  replaceWorldPermission,
  toWorldDto,
  updateWorldEntityRow,
  updateWorldRow,
  worldReviewCounts,
} from "../repositories/worlds";
import {
  deleteRelationshipRow,
  getCharacterProfileRow,
  listCharacterEventRows,
  listCharacterFactionRows,
  linkedCharacterPage,
  listCharacterHiddenFields,
  listCharacterLocationRows,
  listCharacterRelationshipRows,
  listHiddenFieldsFor,
  refreshCharacterSearchText,
  replaceCharacterEventRows,
  replaceCharacterFactionRows,
  replaceCharacterHiddenFields,
  replaceCharacterLocationRows,
  upsertCharacterProfileRow,
  upsertRelationshipRow,
} from "../repositories/worldCharacters";
import { findUserById } from "../repositories/users";
import { findMediaAsset, isMediaVisible } from "../repositories/media";
import { projectWorldCharacterCard } from "./worldCharacterCardProjection";
import { characterHiddenFields } from "../../contracts/worldCharacterProfiles";
import type {
  CharacterHiddenField,
  WorldCharacterCardDto,
  WorldCharacterProfileUpdate,
} from "../../contracts/worldCharacterProfiles";
import { getStorageForBackend } from "../storage";
import { deleteAssetIfUnreferenced, uploadImage } from "./mediaService";
import { unzip, type ZipEntry } from "./zipReader";
import { zip } from "./zipWriter";

type ApproveInput = z.infer<typeof worldApproveInputSchema>;

const locationTypes = new Set(["territory", "region", "city", "place"]);

function notFound(): never {
  throw new TRPCError({ code: "NOT_FOUND", message: "Запись мира не найдена" });
}

function forbidden(message = "Недостаточно прав"): never {
  throw new TRPCError({ code: "FORBIDDEN", message });
}

function requireMaster(user: UserRow): void {
  if (user.gameRole !== "master") forbidden("Требуется роль мастера");
}

function requireWorld(db: DbHandle, id: number): WorldRow {
  const world = findWorld(db, id);
  if (!world) notFound();
  return world;
}

function assertMediaKeysVisible(
  db: DbHandle,
  user: UserRow,
  keys: (string | null | undefined)[],
): void {
  for (const key of new Set(keys)) {
    if (key && !isMediaVisible(db, key, user.id, user.gameRole === "master")) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Изображение недоступно" });
    }
  }
}

function isVisible(row: WorldEntityRow, user: UserRow): boolean {
  if (user.gameRole === "master" || row.authorId === user.id) return true;
  return row.reviewStatus === "published" && row.visibility === "all";
}

/** SQL-условие видимости списка, идентичное isVisible(). */
function visibilityCondition(user: UserRow): SQL | undefined {
  if (user.gameRole === "master") return undefined;
  return or(
    eq(worldEntitiesTable.authorId, user.id),
    and(
      eq(worldEntitiesTable.reviewStatus, "published"),
      eq(worldEntitiesTable.visibility, "all"),
    ),
  );
}

function requireVisibleEntity(db: DbHandle, id: number, user: UserRow): WorldEntityRow {
  const row = findWorldEntity(db, id);
  if (!row || !isVisible(row, user)) notFound();
  return row;
}

function ancestorIds(db: DbHandle, entityId: number | null): Array<number | null> {
  const result: Array<number | null> = [null];
  const seen = new Set<number>();
  let current = entityId ? findWorldEntity(db, entityId) : undefined;
  while (current && !seen.has(current.id)) {
    result.push(current.id);
    seen.add(current.id);
    current = current.parentId ? findWorldEntity(db, current.parentId) : undefined;
  }
  return result;
}

function hasPermission(
  db: DbHandle,
  user: UserRow,
  worldId: number,
  entityId: number | null,
  kind: "canAdd" | "canEdit",
): boolean {
  if (user.gameRole === "master") return true;
  const scopes = new Set(ancestorIds(db, entityId));
  return listUserPermissionRows(db, worldId, user.id).some((permission) =>
    scopes.has(permission.entityId) && permission[kind]
  );
}

/**
 * Пакетный сборщик DTO записей мира в пределах одного запроса:
 *   - карты, участники событий и связанные записи грузятся через inArray
 *     и раскладываются в Map (без N+1);
 *   - права пользователя читаются один раз на мир;
 *   - цепочки предков для наследуемых прав кэшируются.
 */
class EntityDtoAssembler {
  private readonly rowsById = new Map<number, WorldEntityRow | null>();
  private mapKeys = new Map<number, string[]>();
  private eventCharacters = new Map<number, number[]>();
  private hiddenFields = new Map<number, string[]>();
  private authors = new Map<number, string>();
  private readonly permissions = new Map<number, WorldPermissionRow[]>();
  private readonly scopes = new Map<number, Array<number | null>>();
  private readonly db: DbHandle;
  private readonly user: UserRow;

  private constructor(db: DbHandle, user: UserRow) {
    this.db = db;
    this.user = user;
  }

  static forRows(db: DbHandle, user: UserRow, rows: WorldEntityRow[]): EntityDtoAssembler {
    const assembler = new EntityDtoAssembler(db, user);
    for (const row of rows) assembler.rowsById.set(row.id, row);
    const ids = rows.map((row) => row.id);
    assembler.mapKeys = listMapKeysFor(db, ids);
    assembler.eventCharacters = listEventCharacterIdsFor(
      db,
      rows.filter((row) => row.type === "event").map((row) => row.id),
    );
    // Скрытые поля персонажей — для маскирования общего DTO немастеру.
    if (user.gameRole !== "master") {
      assembler.hiddenFields = listHiddenFieldsFor(
        db,
        rows.filter((row) => row.type === "character").map((row) => row.id),
      );
    }
    // Связанные записи (родители, фракции, участники) — одним запросом.
    const referenceIds = new Set<number>();
    for (const row of rows) {
      if (row.parentId) referenceIds.add(row.parentId);
      if (row.factionId) referenceIds.add(row.factionId);
    }
    for (const characterIds of assembler.eventCharacters.values()) {
      for (const id of characterIds) referenceIds.add(id);
    }
    const missing = [...referenceIds].filter((id) => !assembler.rowsById.has(id));
    for (const row of listWorldEntitiesByIds(db, missing)) assembler.rowsById.set(row.id, row);
    assembler.authors = authorNames(db, [...assembler.rowsById.values()].filter((row): row is WorldEntityRow => row !== null));
    return assembler;
  }

  private row(id: number): WorldEntityRow | undefined {
    if (!this.rowsById.has(id)) this.rowsById.set(id, findWorldEntity(this.db, id) ?? null);
    return this.rowsById.get(id) ?? undefined;
  }

  private worldPermissions(worldId: number): WorldPermissionRow[] {
    if (!this.permissions.has(worldId)) {
      this.permissions.set(worldId, listUserPermissionRows(this.db, worldId, this.user.id));
    }
    return this.permissions.get(worldId)!;
  }

  /** Цепочка скоупов (null + id предков) с кэшем в пределах запроса. */
  private scopeIds(entityId: number | null): Array<number | null> {
    if (entityId === null) return [null];
    const cached = this.scopes.get(entityId);
    if (cached) return cached;
    const result: Array<number | null> = [null];
    const seen = new Set<number>();
    let current = this.row(entityId);
    while (current && !seen.has(current.id)) {
      result.push(current.id);
      seen.add(current.id);
      current = current.parentId ? this.row(current.parentId) : undefined;
    }
    this.scopes.set(entityId, result);
    return result;
  }

  private canEditRow(row: WorldEntityRow): boolean {
    if (this.user.gameRole === "master") return true;
    const ownDraft = row.reviewStatus !== "published" && row.authorId === this.user.id;
    if (ownDraft) return true;
    if (row.reviewStatus !== "published") return false;
    const scopes = new Set(this.scopeIds(row.id));
    return this.worldPermissions(row.worldId).some((permission) =>
      scopes.has(permission.entityId) && permission.canEdit
    );
  }

  private visibleReference(id: number | null): number | null {
    if (!id) return null;
    const related = this.row(id);
    return related && isVisible(related, this.user) ? id : null;
  }

  toDto(row: WorldEntityRow): WorldEntityDto {
    const canEdit = this.canEditRow(row);
    const characterIds = row.type === "event"
      ? (this.eventCharacters.get(row.id) ?? []).filter((id) => this.visibleReference(id) !== null)
      : [];
    // Маскирование скрытых полей карточки персонажа в общем DTO:
    // скрытое не попадает в списки, превью и Network у немастера.
    const hidden = new Set(row.type === "character" ? (this.hiddenFields.get(row.id) ?? []) : []);
    const masked = (field: CharacterHiddenField): boolean => hidden.has(field);
    return {
      id: row.id,
      worldId: row.worldId,
      type: row.type,
      parentId: masked("parentId") ? null : this.visibleReference(row.parentId),
      factionId: this.visibleReference(row.factionId),
      authorId: row.authorId,
      authorName: this.authors.get(row.authorId) ?? `Пользователь #${row.authorId}`,
      name: row.name,
      summary: masked("summary") ? "" : row.summary,
      description: masked("description") ? "" : row.description,
      race: masked("race") ? "" : row.race,
      role: masked("role") ? "" : row.role,
      statusText: masked("statusText") ? "" : row.statusText,
      day: row.day,
      month: row.month,
      year: row.year,
      era: row.era,
      imageKey: masked("imageKey") ? null : row.imageKey,
      mapKeys: this.mapKeys.get(row.id) ?? [],
      characterIds,
      reviewStatus: row.reviewStatus,
      visibility: row.visibility,
      reviewComment: row.reviewComment,
      draftOfId: row.draftOfId,
      externalId: row.externalId,
      version: row.version,
      isMine: row.authorId === this.user.id,
      canEdit,
      canDelete: canEdit,
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }
}

function toEntityDto(db: DbHandle, row: WorldEntityRow, user: UserRow): WorldEntityDto {
  return EntityDtoAssembler.forRows(db, user, [row]).toDto(row);
}

function validateRelations(db: DbHandle, user: UserRow, input: {
  worldId: number; type: WorldEntityRow["type"]; parentId?: number | null; factionId?: number | null; characterIds?: number[];
}): void {
  const parent = input.parentId ? requireVisibleEntity(db, input.parentId, user) : null;
  if (parent && parent.worldId !== input.worldId) throw new TRPCError({ code: "BAD_REQUEST", message: "Локация принадлежит другому миру" });
  const expectedParent: Partial<Record<WorldEntityRow["type"], string[]>> = {
    region: ["territory"], city: ["region"], place: ["city", "region"], character: ["city", "place"], event: ["city", "place"],
  };
  if (input.type === "territory" || input.type === "faction") {
    if (input.parentId) throw new TRPCError({ code: "BAD_REQUEST", message: "У этой записи не может быть родительской локации" });
  } else if (["region", "city", "place"].includes(input.type)) {
    if (!parent || !expectedParent[input.type]?.includes(parent.type)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Неверный родительский уровень" });
    }
  } else if (parent && !expectedParent[input.type]?.includes(parent.type)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Здесь допустимы только город или место" });
  }
  if (input.factionId) {
    const faction = requireVisibleEntity(db, input.factionId, user);
    if (faction.worldId !== input.worldId || faction.type !== "faction") {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Неверная фракция" });
    }
  }
  for (const characterId of input.characterIds ?? []) {
    const character = requireVisibleEntity(db, characterId, user);
    if (character.worldId !== input.worldId || character.type !== "character") {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Неверный участник события" });
    }
  }
}

function patchFromInput(input: WorldEntityUpdateInput): Partial<WorldEntityRow> {
  return {
    ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
    ...(input.factionId !== undefined ? { factionId: input.factionId } : {}),
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.race !== undefined ? { race: input.race } : {}),
    ...(input.role !== undefined ? { role: input.role } : {}),
    ...(input.statusText !== undefined ? { statusText: input.statusText } : {}),
    ...(input.day !== undefined ? { day: input.day } : {}),
    ...(input.month !== undefined ? { month: input.month } : {}),
    ...(input.year !== undefined ? { year: input.year } : {}),
    ...(input.era !== undefined ? { era: input.era } : {}),
    ...(input.imageKey !== undefined ? { imageKey: input.imageKey } : {}),
    ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
  };
}

export function listWorlds(db: DbHandle, user: UserRow): WorldDto[] {
  // Счётчики ревью всех миров — одним GROUP BY запросом вместо COUNT на мир.
  const reviewCounts = worldReviewCounts(db);
  return listWorldRows(db).map((row) => {
    const dto = toWorldDto(db, row, reviewCounts.get(row.id) ?? 0);
    return user.gameRole === "master" ? dto : { ...dto, reviewCount: 0 };
  });
}

export function getWorldMeta(db: DbHandle, user: UserRow, id: number): WorldMetaDto {
  const world = requireWorld(db, id);
  const permissions: WorldPermissionDto[] = user.gameRole === "master"
    ? listWorldPermissionRows(db, id).map((row) => ({ ...row }))
    : [];
  const worldDto = toWorldDto(db, world);
  return {
    world: user.gameRole === "master" ? worldDto : { ...worldDto, reviewCount: 0 },
    permissions,
  };
}

export function listWorldEntities(
  db: DbHandle,
  user: UserRow,
  input: WorldEntityListInput,
): WorldEntityListResultDto {
  requireWorld(db, input.worldId);
  const types = input.types ?? (input.type ? [input.type] : undefined);
  const { rows, total } = listWorldEntityPage(db, {
    worldId: input.worldId,
    types,
    parentId: input.parentId,
    factionId: input.factionId,
    locationId: input.locationId,
    characterLocationId: input.characterLocationId,
    characterFactionId: input.characterFactionId,
    ids: input.ids,
    reviewStatus: input.reviewStatus,
    search: input.search,
    sort: input.sort,
    page: input.page,
    limit: input.limit,
    visibility: visibilityCondition(user),
    openSearchOnly: user.gameRole !== "master",
    openLinksOnly: user.gameRole !== "master",
  });
  const assembler = EntityDtoAssembler.forRows(db, user, rows);
  return { items: rows.map((row) => assembler.toDto(row)), total, page: input.page, limit: input.limit };
}

/**
 * Собирает карточку персонажа из профиля и связей, разрешая каждую цель
 * (тот же мир, допустимый тип, видимость), и прогоняет результат через
 * проекцию прав. Старая запись без строки профиля получает пустые поля.
 */
function characterProfileDto(db: DbHandle, user: UserRow, row: WorldEntityRow): WorldCharacterCardDto {
  const isMaster = user.gameRole === "master";
  const profile = getCharacterProfileRow(db, row.id);
  const hiddenFields = listCharacterHiddenFields(db, row.id) as CharacterHiddenField[];
  const characterTypes = new Set(["character"]);
  const factionTypes = new Set(["faction"]);
  const eventTypes = new Set(["event"]);

  const resolveTarget = (id: number, types: ReadonlySet<string>): WorldEntityRow | null => {
    const target = findWorldEntity(db, id);
    if (!target || target.worldId !== row.worldId || !types.has(target.type)) return null;
    return isVisible(target, user) ? target : null;
  };
  const dateLabel = (event: WorldEntityRow): string =>
    [event.day, event.month, event.year, event.year ? (event.era === "before" ? "ДО" : "ПО") : ""]
      .filter(Boolean).join(" ");

  const primaryTarget = row.parentId ? resolveTarget(row.parentId, locationTypes) : null;
  const locations = listCharacterLocationRows(db, row.id).flatMap((link) => {
    const target = resolveTarget(link.locationId, locationTypes);
    return target ? [{ id: target.id, name: target.name, visibility: link.visibility, note: link.note }] : [];
  });
  const factions = listCharacterFactionRows(db, row.id).flatMap((link) => {
    const target = resolveTarget(link.factionId, factionTypes);
    return target ? [{
      id: target.id, name: target.name, visibility: link.visibility, role: link.role, former: link.former,
    }] : [];
  });
  const events = listCharacterEventRows(db, row.id).flatMap((link) => {
    const target = resolveTarget(link.eventId, eventTypes);
    return target ? [{
      id: target.id, name: target.name, visibility: link.visibility, note: link.note, dateLabel: dateLabel(target),
    }] : [];
  });
  const relationships = listCharacterRelationshipRows(db, row.id).flatMap((link) => {
    const isLeft = link.leftCharacterId === row.id;
    const target = resolveTarget(isLeft ? link.rightCharacterId : link.leftCharacterId, characterTypes);
    if (!target) return [];
    // Портрет цели уважает её собственные скрытые поля.
    const hidesImage = !isMaster && listCharacterHiddenFields(db, target.id).includes("imageKey");
    return [{
      id: target.id,
      name: target.name,
      visibility: link.visibility,
      label: isLeft ? link.leftLabel : link.rightLabel,
      reverseLabel: isLeft ? link.rightLabel : link.leftLabel,
      imageKey: hidesImage ? null : target.imageKey,
    }];
  });

  return projectWorldCharacterCard({
    aliases: profile?.aliases ?? "",
    race: row.race,
    gender: profile?.gender ?? "",
    age: profile?.age ?? "",
    statusText: row.statusText,
    role: row.role,
    summary: row.summary,
    imageKey: row.imageKey,
    primaryLocation: primaryTarget ? { id: primaryTarget.id, name: primaryTarget.name, visibility: "all" } : null,
    locations,
    factions,
    appearance: profile?.appearance ?? "",
    personality: profile?.personality ?? "",
    biography: row.description,
    masterNotes: profile?.masterNotes ?? "",
    events,
    relationships,
    hiddenFields,
  }, isMaster);
}

/**
 * Сохраняет профиль карточки персонажа. Каждая цель ссылки проверяется
 * (существует, тот же мир, допустимый тип, видима пользователю). Немастеру
 * закрыты поля мастера, а пометки связей принудительно становятся открытыми.
 */
function saveCharacterProfile(
  db: DbHandle,
  user: UserRow,
  worldId: number,
  characterId: number,
  profile: WorldCharacterProfileUpdate,
): void {
  const isMaster = user.gameRole === "master";
  // Zod подставляет дефолты ("" / []) даже за неприсланные поля, поэтому
  // запрет срабатывает только на реальные значения, а не на пустые дефолты.
  if (!isMaster && ((profile.masterNotes ?? "") !== "" || (profile.hiddenFields ?? []).length > 0)) {
    forbidden("Поля мастера недоступны");
  }
  const requireTarget = (id: number, types: ReadonlySet<string>, message: string): void => {
    const target = findWorldEntity(db, id);
    if (!target || target.worldId !== worldId || !types.has(target.type) || !isVisible(target, user)) {
      throw new TRPCError({ code: "BAD_REQUEST", message });
    }
  };
  const characterTypes = new Set(["character"]);
  for (const link of profile.locations ?? []) requireTarget(link.locationId, locationTypes, "Неверная локация персонажа");
  for (const link of profile.factions ?? []) requireTarget(link.factionId, new Set(["faction"]), "Неверная фракция персонажа");
  for (const link of profile.events ?? []) requireTarget(link.eventId, new Set(["event"]), "Неверное событие персонажа");
  for (const link of profile.relationships ?? []) {
    if (link.characterId === characterId) throw new TRPCError({ code: "BAD_REQUEST", message: "Персонаж не может ссылаться на себя" });
    requireTarget(link.characterId, characterTypes, "Неверный связанный персонаж");
  }

  const scalar = {
    ...(profile.aliases !== undefined ? { aliases: profile.aliases } : {}),
    ...(profile.gender !== undefined ? { gender: profile.gender } : {}),
    ...(profile.age !== undefined ? { age: profile.age } : {}),
    ...(profile.appearance !== undefined ? { appearance: profile.appearance } : {}),
    ...(profile.personality !== undefined ? { personality: profile.personality } : {}),
    ...(isMaster && profile.masterNotes !== undefined ? { masterNotes: profile.masterNotes } : {}),
  };
  if (Object.keys(scalar).length) upsertCharacterProfileRow(db, characterId, scalar);
  if (isMaster && profile.hiddenFields !== undefined) replaceCharacterHiddenFields(db, characterId, profile.hiddenFields);
  // Пометка «Только мастеру» выставляется только мастером.
  const openness = (visibility: "all" | "master") => (isMaster ? visibility : "all");
  if (profile.locations !== undefined) {
    replaceCharacterLocationRows(db, characterId, profile.locations.map((link) => ({
      locationId: link.locationId, note: link.note, visibility: openness(link.visibility),
    })));
  }
  if (profile.factions !== undefined) {
    replaceCharacterFactionRows(db, characterId, profile.factions.map((link) => ({
      factionId: link.factionId, role: link.role, former: link.former, visibility: openness(link.visibility),
    })));
  }
  if (profile.events !== undefined) {
    replaceCharacterEventRows(db, characterId, profile.events.map((link) => ({
      eventId: link.eventId, note: link.note, visibility: openness(link.visibility),
    })));
  }
  if (profile.relationships !== undefined) {
    const kept = new Set(profile.relationships.map((link) => link.characterId));
    for (const row of listCharacterRelationshipRows(db, characterId)) {
      const otherId = row.leftCharacterId === characterId ? row.rightCharacterId : row.leftCharacterId;
      if (!kept.has(otherId)) deleteRelationshipRow(db, characterId, otherId);
    }
    for (const link of profile.relationships) {
      upsertRelationshipRow(db, {
        characterId,
        otherId: link.characterId,
        label: link.label,
        reverseLabel: link.reverseLabel,
        visibility: openness(link.visibility),
      });
    }
  }
}

/** Переносит профиль и связи утверждённого черновика на опубликованную запись. */
function copyCharacterProfile(db: DbHandle, fromId: number, toId: number): void {
  const profile = getCharacterProfileRow(db, fromId);
  if (profile) {
    const { aliases, gender, age, appearance, personality, masterNotes } = profile;
    upsertCharacterProfileRow(db, toId, { aliases, gender, age, appearance, personality, masterNotes });
  }
  replaceCharacterHiddenFields(db, toId, listCharacterHiddenFields(db, fromId));
  replaceCharacterLocationRows(db, toId, listCharacterLocationRows(db, fromId).map((row) => ({
    locationId: row.locationId, note: row.note, visibility: row.visibility,
  })));
  replaceCharacterFactionRows(db, toId, listCharacterFactionRows(db, fromId).map((row) => ({
    factionId: row.factionId, role: row.role, former: row.former, visibility: row.visibility,
  })));
  replaceCharacterEventRows(db, toId, listCharacterEventRows(db, fromId).map((row) => ({
    eventId: row.eventId, note: row.note, visibility: row.visibility,
  })));
}

/**
 * Группы каталога персонажей с серверными счётчиками: каждый счётчик — тот же
 * предикат, что у страницы группы в listEntities, поэтому «N в группе» и
 * выдача всегда совпадают. Пустые группы не возвращаются.
 */
export function listCharacterGroups(
  db: DbHandle,
  user: UserRow,
  input: WorldCharacterGroupsInput,
): WorldCharacterGroupDto[] {
  requireWorld(db, input.worldId);
  const openOnly = user.gameRole !== "master";
  const visibility = visibilityCondition(user);
  const countOf = (filter: Partial<Parameters<typeof listWorldEntityPage>[1]>): number =>
    listWorldEntityPage(db, {
      worldId: input.worldId,
      types: ["character"],
      search: input.search,
      sort: "name",
      page: 1,
      limit: 1,
      visibility,
      openSearchOnly: openOnly,
      openLinksOnly: openOnly,
      ...filter,
    }).total;
  const byName = (a: WorldCharacterGroupDto, b: WorldCharacterGroupDto) => a.name.localeCompare(b.name, "ru");

  if (input.groupBy === "faction") {
    const factions = listWorldEntityOptions(db, { worldId: input.worldId, types: ["faction"], visibility });
    const groups: WorldCharacterGroupDto[] = factions
      .map((faction) => ({ id: faction.id, name: faction.name, count: countOf({ characterFactionId: faction.id }), kind: "faction" as const }))
      .filter((group) => group.count > 0);
    const none = countOf({ characterFactionId: null });
    if (none > 0) groups.push({ id: 0, name: "Без фракции", count: none, kind: "none" });
    return groups.sort(byName);
  }

  // Локационные группы — по основной локации (родителю записи). Страница
  // группы использует точный фильтр parentId, счётчик повторяет его.
  const parentConditions: SQL[] = [
    eq(worldEntitiesTable.worldId, input.worldId),
    eq(worldEntitiesTable.type, "character"),
  ];
  if (visibility) parentConditions.push(visibility);
  const parentIds = [...new Set(
    db.select({ parentId: worldEntitiesTable.parentId }).from(worldEntitiesTable)
      .where(and(...parentConditions))
      .groupBy(worldEntitiesTable.parentId)
      .all()
      .map((row) => row.parentId)
      .filter((id): id is number => id !== null),
  )];
  const groups: WorldCharacterGroupDto[] = [];
  for (const parentId of parentIds) {
    const parent = findWorldEntity(db, parentId);
    // Невидимый родитель не образует группу и не раскрывает имя; такие
    // персонажи находятся общим поиском, но в группы не попадают.
    if (!parent || !isVisible(parent, user)) continue;
    const count = countOf({ parentId });
    if (count > 0) groups.push({ id: parent.id, name: parent.name, count, kind: "location" });
  }
  const none = countOf({ parentId: null });
  if (none > 0) groups.push({ id: 0, name: "Без локации", count: none, kind: "none" });
  return groups.sort(byName);
}

export function getWorldEntityDetails(
  db: DbHandle,
  user: UserRow,
  id: number,
): WorldEntityDetailsDto {
  const row = requireVisibleEntity(db, id, user);
  const worldId = row.worldId;

  // Связи повторяют прежнюю клиентскую логику карточки записи:
  //   - дочерние локации (parentId = запись);
  //   - персонажи загружаются отдельно с учётом видимости связей и пагинации;
  //   - события в этой локации и события с участием этой записи.
  const relatedConditions: SQL[] = [
    and(
      eq(worldEntitiesTable.parentId, row.id),
      inArray(worldEntitiesTable.type, [...locationTypes] as WorldEntityRow["type"][]),
    )!,
    and(
      eq(worldEntitiesTable.type, "event"),
      eq(worldEntitiesTable.parentId, row.id),
    )!,
  ];
  const participantEventIds = listEventIdsByCharacter(db, row.id);
  if (participantEventIds.length) {
    relatedConditions.push(inArray(worldEntitiesTable.id, participantEventIds));
  }

  const related = new Map<number, WorldEntityRow>();
  const candidates = db.select().from(worldEntitiesTable).where(and(
    eq(worldEntitiesTable.worldId, worldId),
    or(...relatedConditions),
  )).all();
  for (const item of candidates) {
    if (item.id !== row.id && isVisible(item, user)) related.set(item.id, item);
  }
  const relatedRows = [...related.values()].sort((a, b) =>
    a.type.localeCompare(b.type) || a.name.localeCompare(b.name) || a.id - b.id
  );
  const assembler = EntityDtoAssembler.forRows(db, user, [row, ...relatedRows]);
  const reference = (referenceId: number | null): WorldEntityReferenceDto | null => {
    if (!referenceId) return null;
    const target = findWorldEntity(db, referenceId);
    return target && target.worldId === worldId && isVisible(target, user)
      ? { id: target.id, name: target.name, type: target.type, parentId: target.parentId }
      : null;
  };
  // Скрытая основная локация персонажа не раскрывается ни напрямую, ни
  // цепочкой предков в хлебных крошках.
  const hidesParent = row.type === "character" && user.gameRole !== "master"
    && listCharacterHiddenFields(db, row.id).includes("parentId");
  // Цепочка предков для хлебных крошек: от корня вниз до ближайшего
  // родителя. Невидимый предок обрывает цепочку (как и в reference()).
  const ancestors: WorldEntityReferenceDto[] = [];
  const seen = new Set<number>([row.id]);
  let cursor = hidesParent ? null : reference(row.parentId);
  while (cursor && !seen.has(cursor.id)) {
    ancestors.unshift(cursor);
    seen.add(cursor.id);
    const parentRow = findWorldEntity(db, cursor.id);
    cursor = reference(parentRow?.parentId ?? null);
  }
  return {
    entity: assembler.toDto(row),
    ...(row.type === "character" ? { characterProfile: characterProfileDto(db, user, row) } : {}),
    parent: hidesParent ? null : reference(row.parentId),
    faction: reference(row.factionId),
    ancestors,
    related: relatedRows.map((item) => assembler.toDto(item)),
  };
}

export function listWorldOptions(
  db: DbHandle,
  user: UserRow,
  input: WorldOptionsInput,
): WorldEntityReferenceDto[] {
  requireWorld(db, input.worldId);
  const rows = listWorldEntityOptions(db, {
    worldId: input.worldId,
    types: input.types,
    reviewStatus: input.publishedOnly ? "published" : undefined,
    visibility: visibilityCondition(user),
  });
  if (user.gameRole === "master") return rows;
  // Скрытая основная локация персонажа не светится даже id в селекторах.
  const hidden = listHiddenFieldsFor(db, rows.filter((row) => row.type === "character").map((row) => row.id));
  return rows.map((row) =>
    (hidden.get(row.id) ?? []).includes("parentId") ? { ...row, parentId: null } : row
  );
}

export function createWorld(db: AppDatabase, user: UserRow, input: {
  name: string; comment: string; chronologyName: string; zeroYearName: string; isPrimary?: boolean;
}): WorldDto {
  requireMaster(user);
  return db.transaction((tx) => {
    if (input.isPrimary) tx.update(worldsTable).set({ isPrimary: false, updatedAt: Date.now() }).run();
    const row = insertWorld(tx, { ...input, isPrimary: input.isPrimary ?? false, createdBy: user.id });
    return toWorldDto(tx, row);
  });
}

export function updateWorld(db: AppDatabase, user: UserRow, input: {
  id: number; name?: string; comment?: string; chronologyName?: string; zeroYearName?: string;
}): WorldDto {
  requireMaster(user);
  requireWorld(db, input.id);
  const row = updateWorldRow(db, input.id, input);
  if (!row) notFound();
  return toWorldDto(db, row);
}

export function removeWorld(db: AppDatabase, user: UserRow, id: number): { removedId: number } {
  requireMaster(user);
  const world = requireWorld(db, id);
  if (world.isPrimary) throw new TRPCError({ code: "BAD_REQUEST", message: "Основной мир нельзя удалить" });
  deleteWorldRow(db, id);
  return { removedId: id };
}

export function createWorldEntity(
  db: AppDatabase,
  user: UserRow,
  input: WorldEntityCreateInput,
): WorldEntityDto {
  requireWorld(db, input.worldId);
  validateRelations(db, user, input);
  assertMediaKeysVisible(db, user, [input.imageKey, ...input.mapKeys]);
  if (input.parentId && !hasPermission(db, user, input.worldId, input.parentId, "canAdd")) {
    const parent = findWorldEntity(db, input.parentId);
    if (!parent || (parent.reviewStatus === "published" && parent.authorId !== user.id)) {
      forbidden("Для добавления в эту ветку нужно разрешение мастера");
    }
  }
  return db.transaction((tx) => {
    const master = user.gameRole === "master";
    const row = insertWorldEntity(tx, {
      worldId: input.worldId,
      type: input.type,
      parentId: input.parentId,
      factionId: input.factionId,
      authorId: user.id,
      name: input.name,
      summary: input.summary,
      description: input.description,
      race: input.race,
      role: input.role,
      statusText: input.statusText,
      day: input.day,
      month: input.month,
      year: input.year,
      era: input.era,
      imageKey: input.imageKey,
      visibility: input.visibility,
      reviewStatus: master ? "published" : "draft",
    });
    replaceMapKeys(tx, row.id, locationTypes.has(row.type) ? input.mapKeys : []);
    if (row.type === "event") replaceEventCharacters(tx, row.id, input.characterIds);
    if (row.type === "character" && input.characterProfile) {
      saveCharacterProfile(tx, user, row.worldId, row.id, input.characterProfile);
      refreshCharacterSearchText(tx, row.id);
    }
    return toEntityDto(tx, row, user);
  });
}

export function updateWorldEntity(
  db: AppDatabase,
  user: UserRow,
  input: WorldEntityUpdateInput,
): WorldEntityDto {
  return db.transaction((tx) => {
    const row = requireVisibleEntity(tx, input.id, user);
    if (row.version !== input.expectedVersion) {
      throw new TRPCError({
        code: "CONFLICT",
        message: `Запись изменена другим пользователем; актуальная версия: ${row.version}`,
      });
    }
    const patch = patchFromInput(input);
    if (user.gameRole !== "master" && row.reviewStatus !== "published" && row.authorId !== user.id) forbidden();
    if (row.reviewStatus === "published" && !hasPermission(tx, user, row.worldId, row.id, "canEdit")) forbidden();
    const next = { ...row, ...patch };
    validateRelations(tx, user, {
      worldId: row.worldId,
      type: row.type,
      parentId: next.parentId,
      factionId: next.factionId,
      characterIds: input.characterIds,
    });
    assertMediaKeysVisible(tx, user, [input.imageKey, ...(input.mapKeys ?? [])]);

    let target = row;
    if (user.gameRole !== "master" && row.reviewStatus === "published") {
      target = findOwnedDraft(tx, row.id, user.id) ?? insertWorldEntity(tx, {
        worldId: row.worldId,
        type: row.type,
        parentId: row.parentId,
        factionId: row.factionId,
        authorId: user.id,
        name: row.name,
        summary: row.summary,
        description: row.description,
        race: row.race,
        role: row.role,
        statusText: row.statusText,
        day: row.day,
        month: row.month,
        year: row.year,
        era: row.era,
        imageKey: row.imageKey,
        visibility: row.visibility,
        reviewStatus: "draft",
        draftOfId: row.id,
      });
    }
    const updated = updateWorldEntityRow(tx, target.id, {
      ...patch,
      ...(target.reviewStatus === "rejected" ? { reviewStatus: "draft", reviewComment: "" } : {}),
    }, target.version);
    if (!updated) {
      throw new TRPCError({ code: "CONFLICT", message: "Запись изменена одновременно с сохранением" });
    }
    if (input.mapKeys !== undefined) replaceMapKeys(tx, updated.id, locationTypes.has(updated.type) ? input.mapKeys : []);
    if (input.characterIds !== undefined && updated.type === "event") replaceEventCharacters(tx, updated.id, input.characterIds);
    if (updated.type === "character") {
      if (input.characterProfile) saveCharacterProfile(tx, user, updated.worldId, updated.id, input.characterProfile);
      // Имя, тексты и скрытые поля персонажа влияют на оба поисковых текста.
      refreshCharacterSearchText(tx, updated.id);
    }
    if (target.id !== row.id && input.mapKeys === undefined) replaceMapKeys(tx, target.id, listMapKeys(tx, row.id));
    if (target.id !== row.id && input.characterIds === undefined && row.type === "event") copyEventCharacters(tx, row.id, target.id);
    return toEntityDto(tx, updated, user);
  });
}

export function submitWorldEntity(db: AppDatabase, user: UserRow, id: number): WorldEntityDto {
  const row = requireVisibleEntity(db, id, user);
  if (row.authorId !== user.id || row.reviewStatus === "published") forbidden("Отправить можно только собственный черновик");
  const updated = updateWorldEntityRow(db, id, { reviewStatus: "review", reviewComment: "" });
  if (!updated) notFound();
  return toEntityDto(db, updated, user);
}

export function approveWorldEntity(db: AppDatabase, user: UserRow, input: ApproveInput): WorldEntityDto {
  requireMaster(user);
  return db.transaction((tx) => {
    const draft = requireVisibleEntity(tx, input.id, user);
    if (draft.reviewStatus !== "review") throw new TRPCError({ code: "BAD_REQUEST", message: "Запись не ожидает ревью" });
    if (draft.draftOfId) {
      const published = findWorldEntity(tx, draft.draftOfId);
      if (!published) notFound();
      const updated = updateWorldEntityRow(tx, published.id, {
        parentId: draft.parentId,
        factionId: draft.factionId,
        name: draft.name,
        summary: draft.summary,
        description: draft.description,
        race: draft.race,
        role: draft.role,
        statusText: draft.statusText,
        day: draft.day,
        month: draft.month,
        year: draft.year,
        era: draft.era,
        imageKey: draft.imageKey,
        visibility: input.visibility,
        reviewComment: "",
      });
      if (!updated) notFound();
      replaceMapKeys(tx, published.id, listMapKeys(tx, draft.id));
      if (draft.type === "event") copyEventCharacters(tx, draft.id, published.id);
      if (draft.type === "character") {
        copyCharacterProfile(tx, draft.id, published.id);
        refreshCharacterSearchText(tx, published.id);
      }
      deleteWorldEntityRow(tx, draft.id);
      return toEntityDto(tx, updated, user);
    }
    const updated = updateWorldEntityRow(tx, draft.id, {
      reviewStatus: "published", visibility: input.visibility, reviewComment: "",
    });
    if (!updated) notFound();
    return toEntityDto(tx, updated, user);
  });
}

export function rejectWorldEntity(db: AppDatabase, user: UserRow, id: number, comment: string): WorldEntityDto {
  requireMaster(user);
  const row = requireVisibleEntity(db, id, user);
  if (row.reviewStatus !== "review") throw new TRPCError({ code: "BAD_REQUEST", message: "Запись не ожидает ревью" });
  const updated = updateWorldEntityRow(db, id, { reviewStatus: "rejected", reviewComment: comment });
  if (!updated) notFound();
  return toEntityDto(db, updated, user);
}

export function removeWorldEntity(db: AppDatabase, user: UserRow, id: number): { removedId: number } {
  return db.transaction((tx) => {
    const row = requireVisibleEntity(tx, id, user);
    const ownDraft = row.reviewStatus !== "published" && row.authorId === user.id;
    if (!ownDraft && !hasPermission(tx, user, row.worldId, row.id, "canEdit")) forbidden();
    if (locationTypes.has(row.type) && listEntityChildrenCount(tx, row.id) > 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Сначала переместите или удалите дочерние записи" });
    }
    for (const draft of listEntityDrafts(tx, id)) deleteWorldEntityRow(tx, draft.id);
    if (row.type === "faction") {
      tx.update(worldEntitiesTable).set({ factionId: null }).where(eq(worldEntitiesTable.factionId, id)).run();
    }
    deleteWorldEntityRow(tx, id);
    return { removedId: id };
  });
}

export function setWorldPermission(
  db: AppDatabase,
  user: UserRow,
  input: { worldId: number; entityId: number | null; userId: number; canAdd: boolean; canEdit: boolean },
): WorldPermissionDto {
  requireMaster(user);
  requireWorld(db, input.worldId);
  if (!findUserById(db, input.userId)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Пользователь не найден" });
  }
  if (input.entityId) {
    const entity = findWorldEntity(db, input.entityId);
    if (!entity || entity.worldId !== input.worldId) notFound();
  }
  const row = replaceWorldPermission(db, input);
  return { ...row };
}

export function removeWorldPermission(db: AppDatabase, user: UserRow, id: number): { removedId: number } {
  requireMaster(user);
  deleteWorldPermission(db, id);
  return { removedId: id };
}

/** Ссылка карточки персонажа в Wiki-архиве: внешний id цели + masterOnly. */
interface WikiProfileLink {
  id: string;
  note?: string;
  role?: string;
  former?: boolean;
  label?: string;
  reverseLabel?: string;
  masterOnly?: boolean;
}
/** Карточка персонажа версии 1: ссылки — стабильные внешние id, не числовые. */
interface WikiCharacterProfile {
  aliases?: string;
  gender?: string;
  age?: string;
  appearance?: string;
  personality?: string;
  masterNotes?: string;
  hiddenFields?: string[];
  locations?: WikiProfileLink[];
  factions?: WikiProfileLink[];
  events?: WikiProfileLink[];
  relationships?: WikiProfileLink[];
}
interface WikiRecord {
  id: string; name?: string; title?: string; summary?: string; description?: string; masterOnly?: boolean;
  territoryId?: string; regionId?: string; cityId?: string; placeId?: string | null;
  faction?: string | null; race?: string; role?: string; status?: string;
  day?: string; month?: string; year?: string; era?: string; characterIds?: string[];
  characterProfileVersion?: number;
  characterProfile?: WikiCharacterProfile;
}
interface WikiData {
  territories: WikiRecord[]; regions: WikiRecord[]; cities: WikiRecord[]; places: WikiRecord[];
  characters: WikiRecord[]; factions: WikiRecord[]; events: WikiRecord[];
}

function parseAssignedJson(source: string, variable: string): unknown {
  const match = new RegExp(`window\\.${variable}\\s*=\\s*`).exec(source);
  if (!match) throw new TRPCError({ code: "BAD_REQUEST", message: `Не найден объект window.${variable}` });
  const start = match.index + match[0].length;
  let depth = 0;
  let quote = "";
  let escaped = false;
  let end = -1;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "{" || char === "[") depth += 1;
    if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) {
        end = index + 1;
        break;
      }
    }
  }
  if (end < 0) throw new TRPCError({ code: "BAD_REQUEST", message: `Файл ${variable} содержит неверный JSON` });
  try { return JSON.parse(source.slice(start, end)); }
  catch { throw new TRPCError({ code: "BAD_REQUEST", message: `Файл ${variable} содержит неверный JSON` }); }
}

function requireWikiData(value: unknown): WikiData {
  const data = value as Partial<WikiData> | null;
  const keys: Array<keyof WikiData> = ["territories", "regions", "cities", "places", "characters", "factions", "events"];
  if (!data || keys.some((key) => !Array.isArray(data[key]))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "В Wiki отсутствуют обязательные списки" });
  }
  for (const key of keys) {
    for (const item of data[key]!) {
      if (!item || typeof item.id !== "string" || typeof (item.name ?? item.title) !== "string") {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Неверная запись в списке ${key}` });
      }
    }
  }
  return data as WikiData;
}

/** Источники импорта: поля запроса напрямую либо ZIP-архив формата Wiki. */
function resolveImportSources(input: WorldWikiImportInput): {
  dataJs: string;
  imagePathsJs: string;
  images: Array<{ path: string; dataBase64: string }>;
} {
  if (!input.archiveBase64) {
    if (!input.dataJs || !input.imagePathsJs) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Передайте data.js и imagePaths.js или ZIP-архив" });
    }
    return { dataJs: input.dataJs, imagePathsJs: input.imagePathsJs, images: input.images };
  }
  let entries: ZipEntry[];
  try {
    entries = unzip(Buffer.from(input.archiveBase64, "base64"));
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Не удалось прочитать ZIP-архив",
    });
  }
  const normalized = (name: string) => name.replace(/\\/g, "/");
  const dataEntry = entries.find((entry) => normalized(entry.name).endsWith("data.js"));
  const pathsEntry = entries.find((entry) => normalized(entry.name).endsWith("imagePaths.js"));
  if (!dataEntry || !pathsEntry) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "В архиве не найдены data.js и imagePaths.js" });
  }
  const images = entries
    .filter((entry) => /(^|\/)images\/[^/]+$/.test(normalized(entry.name)))
    .map((entry) => {
      const name = normalized(entry.name);
      return { path: `images/${name.slice(name.lastIndexOf("/") + 1)}`, dataBase64: entry.data.toString("base64") };
    });
  return {
    dataJs: dataEntry.data.toString("utf8"),
    imagePathsJs: pathsEntry.data.toString("utf8"),
    images,
  };
}

export async function importWorldWiki(
  db: AppDatabase,
  user: UserRow,
  input: WorldWikiImportInput,
): Promise<WorldWikiImportResultDto> {
  requireMaster(user);
  requireWorld(db, input.worldId);
  const sources = resolveImportSources(input);
  const data = requireWikiData(parseAssignedJson(sources.dataJs, "WIKI_DATA"));
  const paths = parseAssignedJson(sources.imagePathsJs, "IMAGE_PATHS") as Record<string, Record<string, string>>;
  const mapPaths = sources.imagePathsJs.includes("IMAGE_MAP_PATHS")
    ? parseAssignedJson(sources.imagePathsJs, "IMAGE_MAP_PATHS") as Record<string, Record<string, string[]>>
    : {};
  const supplied = new Map(sources.images.map((image) => [image.path, image.dataBase64]));
  const uploaded = new Map<string, string>();
  const referenced = new Set<string>();
  for (const group of Object.values(paths)) {
    if (group && typeof group === "object") for (const path of Object.values(group)) if (typeof path === "string") referenced.add(path);
  }
  for (const group of Object.values(mapPaths)) {
    if (group && typeof group === "object") for (const paths of Object.values(group)) {
      if (Array.isArray(paths)) for (const path of paths) if (typeof path === "string") referenced.add(path);
    }
  }
  try {
    for (const path of referenced) {
      const dataBase64 = supplied.get(path);
      if (dataBase64) uploaded.set(path, (await uploadImage(db, user, { dataBase64, purpose: "world" })).key);
    }

    return db.transaction((tx) => {
      // Повторный импорт не дублирует записи: совпадение ищется по внешнему
      // id, затем по паре «тип + имя». Черновики (draftOfId) не трогаем.
      const existingRows = tx.select().from(worldEntitiesTable)
        .where(eq(worldEntitiesTable.worldId, input.worldId)).all()
        .filter((row) => row.draftOfId === null);
      const byExternal = new Map<string, WorldEntityRow>();
      const byTypeName = new Map<string, WorldEntityRow>();
      for (const row of existingRows) {
        if (row.externalId) byExternal.set(row.externalId, row);
        byTypeName.set(`${row.type}${row.name.toLowerCase()}`, row);
      }
      const ids = new Map<string, number>();
      for (const [externalId, row] of byExternal) ids.set(externalId, row.id);
      const imported: Record<string, number> = {};
      const updated: Record<string, number> = {};
      const groups: Array<[keyof WikiData, WorldEntityRow["type"]]> = [
        ["territories", "territory"], ["regions", "region"], ["cities", "city"], ["places", "place"],
        ["factions", "faction"], ["characters", "character"], ["events", "event"],
      ];
      for (const [key, type] of groups) {
        imported[key] = 0;
        updated[key] = 0;
        for (const item of data[key]) {
          const name = item.name ?? item.title ?? "Без названия";
          const parentOldId = type === "region" ? item.territoryId : type === "city" ? item.regionId
            : type === "place" ? item.placeId || item.cityId || item.regionId
            : type === "character" || type === "event" ? item.placeId || item.cityId : undefined;
          const parentId = parentOldId ? ids.get(parentOldId) : undefined;
          if (parentOldId && parentId === undefined) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `Не найдена родительская запись для «${name}»` });
          }
          if (["region", "place"].includes(type) && parentId === undefined) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `Не указана родительская локация для «${name}»` });
          }
          const factionId = item.faction ? ids.get(item.faction) : undefined;
          if (item.faction && factionId === undefined) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `Не найдена фракция для «${name}»` });
          }
          const eventCharacterIds = type === "event" ? item.characterIds?.map((id) => ids.get(id)) : undefined;
          if (eventCharacterIds?.some((id) => id === undefined)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `Не найден участник события «${name}»` });
          }
          const imagePath = paths[type]?.[item.id];
          const itemMapPaths = mapPaths[type]?.[item.id];
          const mapKeys = (itemMapPaths ?? [])
            .map((path) => uploaded.get(path))
            .filter((key): key is string => Boolean(key))
            .slice(0, 3);

          const existing = byExternal.get(item.id) ?? byTypeName.get(`${type}${name.toLowerCase()}`);
          if (existing) {
            const updatedRow = updateWorldEntityRow(tx, existing.id, {
              parentId: parentId ?? null,
              factionId: factionId ?? null,
              name,
              summary: item.summary ?? "",
              description: item.description ?? "",
              race: item.race ?? "",
              role: item.role ?? "",
              statusText: item.status ?? "",
              day: item.day ?? "",
              month: item.month ?? "",
              year: item.year ?? "",
              era: item.era === "ДО" ? "before" : "after",
              imageKey: imagePath ? uploaded.get(imagePath) ?? existing.imageKey : existing.imageKey,
              visibility: item.masterOnly ? "master" : "all",
              // Запись, найденная по имени, получает внешний id для будущих импортов.
              externalId: existing.externalId ?? item.id,
            });
            if (!updatedRow) {
              throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `Не удалось обновить запись «${name}»` });
            }
            if (itemMapPaths) replaceMapKeys(tx, existing.id, mapKeys);
            if (eventCharacterIds) replaceEventCharacters(tx, existing.id, eventCharacterIds as number[]);
            ids.set(item.id, existing.id);
            updated[key] += 1;
            continue;
          }

          const row = insertWorldEntity(tx, {
            worldId: input.worldId,
            type,
            parentId: parentId ?? null,
            factionId: factionId ?? null,
            authorId: user.id,
            name,
            summary: item.summary ?? "",
            description: item.description ?? "",
            race: item.race ?? "",
            role: item.role ?? "",
            statusText: item.status ?? "",
            day: item.day ?? "",
            month: item.month ?? "",
            year: item.year ?? "",
            era: item.era === "ДО" ? "before" : "after",
            imageKey: imagePath ? uploaded.get(imagePath) ?? null : null,
            reviewStatus: "published",
            visibility: item.masterOnly ? "master" : "all",
            externalId: item.id,
          });
          ids.set(item.id, row.id);
          imported[key] += 1;
          if (mapKeys.length) replaceMapKeys(tx, row.id, mapKeys);
          if (eventCharacterIds?.length) {
            replaceEventCharacters(tx, row.id, eventCharacterIds as number[]);
          }
        }
      }
      // Второй проход: карточки персонажей. Все записи уже созданы или
      // сопоставлены, поэтому внешние id ссылок разрешаются в числовые.
      for (const item of data.characters) {
        const profile = item.characterProfile;
        if (!profile) continue;
        if (item.characterProfileVersion !== 1) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Неподдерживаемая версия карточки персонажа" });
        }
        const characterId = ids.get(item.id);
        if (characterId === undefined) continue;
        const name = item.name ?? item.title ?? "Без названия";
        const linkId = (externalId: string): number => {
          const resolved = ids.get(externalId);
          if (resolved === undefined) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `Не найдена цель связи карточки «${name}»` });
          }
          return resolved;
        };
        const invalidHidden = (profile.hiddenFields ?? [])
          .filter((field) => !characterHiddenFields.includes(field as CharacterHiddenField));
        if (invalidHidden.length) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Неверные скрытые поля карточки «${name}»: ${invalidHidden.join(", ")}`,
          });
        }
        saveCharacterProfile(tx, user, input.worldId, characterId, {
          aliases: profile.aliases ?? "",
          gender: profile.gender ?? "",
          age: profile.age ?? "",
          appearance: profile.appearance ?? "",
          personality: profile.personality ?? "",
          masterNotes: profile.masterNotes ?? "",
          hiddenFields: (profile.hiddenFields ?? []) as CharacterHiddenField[],
          locations: (profile.locations ?? []).map((link) => ({
            locationId: linkId(link.id), note: link.note ?? "", visibility: link.masterOnly ? "master" : "all",
          })),
          factions: (profile.factions ?? []).map((link) => ({
            factionId: linkId(link.id), role: link.role ?? "", former: link.former ?? false,
            visibility: link.masterOnly ? "master" : "all",
          })),
          events: (profile.events ?? []).map((link) => ({
            eventId: linkId(link.id), note: link.note ?? "", visibility: link.masterOnly ? "master" : "all",
          })),
          // Пары принадлежат стороне, которая их записала: отсутствие ключа
          // не трогает чужие связи, явный список заменяет свои.
          ...(profile.relationships === undefined ? {} : {
            relationships: profile.relationships.map((link) => ({
              characterId: linkId(link.id), label: link.label ?? "", reverseLabel: link.reverseLabel ?? "",
              visibility: link.masterOnly ? "master" : "all",
            })),
          }),
        });
        refreshCharacterSearchText(tx, characterId);
      }
      return {
        worldId: input.worldId,
        imported,
        updated,
        attachedImages: uploaded.size,
        skippedImages: [...referenced].filter((path) => !uploaded.has(path)),
      };
    });
  } catch (err) {
    await Promise.allSettled(
      [...new Set(uploaded.values())].map((key) => deleteAssetIfUnreferenced(db, key)),
    );
    throw err;
  }
}

/**
 * Экспорт мира в ZIP-архив формата Wiki (data.js + imagePaths.js + images/*) —
 * обратная операция к importWorldWiki: архив можно править и импортировать обратно.
 */
/**
 * Карточка персонажа для Wiki-архива (версия 1): ссылки — внешние id целей,
 * пометка видимости — masterOnly. Пара связей пишется один раз, со стороны
 * leftCharacterId. undefined — профиля нет, запись остаётся компактной.
 */
function wikiCharacterProfile(
  db: DbHandle,
  row: WorldEntityRow,
  rowById: Map<number, WorldEntityRow>,
  externalIdOf: (row: WorldEntityRow) => string,
): WikiCharacterProfile | undefined {
  const profile = getCharacterProfileRow(db, row.id);
  const hidden = listCharacterHiddenFields(db, row.id);
  const locations = listCharacterLocationRows(db, row.id);
  const factions = listCharacterFactionRows(db, row.id);
  const events = listCharacterEventRows(db, row.id);
  const relationships = listCharacterRelationshipRows(db, row.id)
    .filter((link) => link.leftCharacterId === row.id);
  const hasText = Boolean(profile && (
    profile.aliases || profile.gender || profile.age
    || profile.appearance || profile.personality || profile.masterNotes
  ));
  if (!hasText && !hidden.length && !locations.length && !factions.length && !events.length && !relationships.length) {
    return undefined;
  }
  const collect = <T>(items: Array<T | null>): T[] => items.filter((item): item is T => item !== null);
  const linkOf = (targetId: number, extra: Omit<WikiProfileLink, "id">): WikiProfileLink | null => {
    const target = rowById.get(targetId);
    return target ? { id: externalIdOf(target), ...extra } : null;
  };
  const open = (visibility: "all" | "master") => (visibility === "master" ? { masterOnly: true } : {});
  const result: WikiCharacterProfile = {};
  if (profile) {
    if (profile.aliases) result.aliases = profile.aliases;
    if (profile.gender) result.gender = profile.gender;
    if (profile.age) result.age = profile.age;
    if (profile.appearance) result.appearance = profile.appearance;
    if (profile.personality) result.personality = profile.personality;
    if (profile.masterNotes) result.masterNotes = profile.masterNotes;
  }
  if (hidden.length) result.hiddenFields = hidden;
  const locationLinks = collect(locations.map((link) => linkOf(link.locationId, {
    ...(link.note ? { note: link.note } : {}), ...open(link.visibility),
  })));
  if (locationLinks.length) result.locations = locationLinks;
  const factionLinks = collect(factions.map((link) => linkOf(link.factionId, {
    ...(link.role ? { role: link.role } : {}),
    ...(link.former ? { former: true } : {}),
    ...open(link.visibility),
  })));
  if (factionLinks.length) result.factions = factionLinks;
  const eventLinks = collect(events.map((link) => linkOf(link.eventId, {
    ...(link.note ? { note: link.note } : {}), ...open(link.visibility),
  })));
  if (eventLinks.length) result.events = eventLinks;
  const relationshipLinks = collect(relationships.map((link) => linkOf(link.rightCharacterId, {
    ...(link.leftLabel ? { label: link.leftLabel } : {}),
    ...(link.rightLabel ? { reverseLabel: link.rightLabel } : {}),
    ...open(link.visibility),
  })));
  if (relationshipLinks.length) result.relationships = relationshipLinks;
  return result;
}

export async function exportWorldWiki(
  db: AppDatabase,
  user: UserRow,
  input: WorldWikiExportInput,
): Promise<WorldWikiExportResultDto> {
  requireMaster(user);
  const world = requireWorld(db, input.worldId);
  // Записям без внешнего id выдаём стабильный, чтобы реимпорт архива после
  // переименований сопоставлялся по id, а не плодил дубликаты.
  db.transaction((tx) => {
    const missing = tx.select().from(worldEntitiesTable)
      .where(eq(worldEntitiesTable.worldId, input.worldId)).all()
      .filter((row) => row.draftOfId === null && !row.externalId);
    for (const row of missing) {
      updateWorldEntityRow(tx, row.id, { externalId: `w${input.worldId}-e${row.id}` });
    }
  });
  const rows = db.select().from(worldEntitiesTable)
    .where(eq(worldEntitiesTable.worldId, input.worldId)).all()
    .filter((row) => row.draftOfId === null);
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const externalIdOf = (row: WorldEntityRow): string => row.externalId ?? `w${input.worldId}-e${row.id}`;

  const groupKey: Record<WorldEntityRow["type"], keyof WikiData> = {
    territory: "territories", region: "regions", city: "cities", place: "places",
    faction: "factions", character: "characters", event: "events",
  };
  const data: WikiData = {
    territories: [], regions: [], cities: [], places: [], factions: [], characters: [], events: [],
  };
  const imagePaths: Record<string, Record<string, string>> = {};
  const imageMapPaths: Record<string, Record<string, string[]>> = {};
  const eventCharacterIds = listEventCharacterIdsFor(
    db, rows.filter((row) => row.type === "event").map((row) => row.id),
  );
  const mapKeysByEntity = listMapKeysFor(db, rows.map((row) => row.id));
  const imageKeys = new Set<string>();

  for (const row of rows) {
    const externalId = externalIdOf(row);
    const record: WikiRecord = {
      id: externalId,
      name: row.name,
      summary: row.summary || undefined,
      description: row.description || undefined,
      masterOnly: row.visibility === "master" || undefined,
    };
    const parent = row.parentId === null ? undefined : rowById.get(row.parentId);
    if (row.type === "region") record.territoryId = parent ? externalIdOf(parent) : undefined;
    if (row.type === "city") record.regionId = parent ? externalIdOf(parent) : undefined;
    if (row.type === "place" || row.type === "character" || row.type === "event") {
      if (parent?.type === "place") record.placeId = externalIdOf(parent);
      else if (parent?.type === "region") record.regionId = externalIdOf(parent);
      else if (parent) record.cityId = externalIdOf(parent);
      else record.placeId = null;
    }
    if (row.type === "character") {
      const faction = row.factionId === null ? undefined : rowById.get(row.factionId);
      record.faction = faction ? externalIdOf(faction) : null;
      record.race = row.race || undefined;
      record.role = row.role || undefined;
      record.status = row.statusText || undefined;
      const characterProfile = wikiCharacterProfile(db, row, rowById, externalIdOf);
      if (characterProfile) {
        record.characterProfileVersion = 1;
        record.characterProfile = characterProfile;
      }
    }
    if (row.type === "event") {
      record.day = row.day || undefined;
      record.month = row.month || undefined;
      record.year = row.year || undefined;
      record.era = row.era === "before" ? "ДО" : "ПО";
      const characterIds = (eventCharacterIds.get(row.id) ?? [])
        .map((id) => rowById.get(id))
        .filter((character): character is WorldEntityRow => Boolean(character))
        .map(externalIdOf);
      if (characterIds.length) record.characterIds = characterIds;
    }
    data[groupKey[row.type]].push(record);

    // Ключи хранилища уже имеют вид images/<uuid>.<ext> — используем как путь.
    if (row.imageKey) {
      imageKeys.add(row.imageKey);
      (imagePaths[row.type] ??= {})[externalId] = row.imageKey;
    }
    const mapKeys = mapKeysByEntity.get(row.id) ?? [];
    if (mapKeys.length) {
      for (const key of mapKeys) imageKeys.add(key);
      (imageMapPaths[row.type] ??= {})[externalId] = mapKeys;
    }
  }

  const images: Array<{ name: string; data: Buffer }> = [];
  let skippedImages = 0;
  for (const key of imageKeys) {
    const asset = findMediaAsset(db, key);
    if (!asset) {
      skippedImages += 1;
      continue;
    }
    try {
      const stored = await getStorageForBackend(asset.backend).get(key);
      images.push({ name: key, data: Buffer.from(stored.bytes) });
    } catch {
      skippedImages += 1;
    }
  }

  const archive = zip([
    { name: "data.js", data: Buffer.from(`window.WIKI_DATA = ${JSON.stringify(data)};`, "utf8") },
    {
      name: "imagePaths.js",
      data: Buffer.from(
        `window.IMAGE_PATHS = ${JSON.stringify(imagePaths)};\nwindow.IMAGE_MAP_PATHS = ${JSON.stringify(imageMapPaths)};`,
        "utf8",
      ),
    },
    ...images,
  ]);
  return {
    worldId: input.worldId,
    fileName: `wiki-${world.name}.zip`,
    archiveBase64: archive.toString("base64"),
    entities: rows.length,
    images: images.length,
    skippedImages,
  };
}

export function listLinkedCharacters(db: DbHandle, user: UserRow, input: WorldLinkedCharactersInput) {
  const target = requireVisibleEntity(db, input.id, user);
  const faction = target.type === "faction";
  if (!faction && !locationTypes.has(target.type)) notFound();
  const isMaster = user.gameRole === "master";
  const { rows, total } = linkedCharacterPage(
    db, target, visibilityCondition(user), isMaster, input.page, input.limit,
  );
  const items = rows.map((row): WorldLinkedCharacterDto => {
    const links: WorldLinkedCharacterDto["links"] = [];
    if (faction) {
      const role = row.role?.trim();
      links.push({
        label: row.former ? (role ? `Ранее — ${role}` : "Бывший участник") : role || "Участник",
        privateLink: row.membershipVisibility === "master",
      });
    } else {
      if (row.parentId === target.id && (isMaster || row.hiddenParent === null)) {
        links.push({ label: "Основная локация", privateLink: row.hiddenParent !== null });
      }
      if (row.locationVisibility) {
        const note = row.note?.trim();
        links.push({
          label: !note || note === "Дополнительная" ? "Дополнительная локация" : note,
          privateLink: row.locationVisibility === "master",
        });
      }
    }
    return { id: row.id, name: row.name, characterPrivate: row.visibility === "master", links };
  });
  return { items, total };
}
