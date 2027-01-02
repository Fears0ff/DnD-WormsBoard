import { z } from "zod";
import { mediaKeySchema } from "./game";
import {
  worldCharacterProfileFieldsSchema,
  worldCharacterProfileUpdateSchema,
  type WorldCharacterCardDto,
} from "./worldCharacterProfiles";

export const worldEntityTypes = ["territory", "region", "city", "place", "character", "faction", "event"] as const;
export type WorldEntityType = (typeof worldEntityTypes)[number];
export type WorldReviewStatus = "draft" | "review" | "rejected" | "published";
export type WorldVisibility = "all" | "master";

const idSchema = z.number().int().positive();
const shortText = z.string().trim().max(500);
const nameSchema = z.string().trim().min(1).max(160);
const descriptionSchema = z.string().max(300_000);

export const worldCreateInputSchema = z.object({
  name: nameSchema,
  comment: shortText.default(""),
  chronologyName: nameSchema,
  zeroYearName: nameSchema,
  isPrimary: z.boolean().optional(),
});
export type WorldCreateInput = z.infer<typeof worldCreateInputSchema>;

export const worldUpdateInputSchema = z.object({
  id: idSchema,
  name: nameSchema.optional(),
  comment: shortText.optional(),
  chronologyName: nameSchema.optional(),
  zeroYearName: nameSchema.optional(),
});

export const worldIdInputSchema = z.object({ id: idSchema });

/** Серверный максимум страницы списка записей мира. */
export const WORLD_ENTITY_PAGE_MAX_LIMIT = 200;

export const worldEntityListInputSchema = z.object({
  worldId: idSchema,
  /** Один тип или несколько (вкладка «Локации» запрашивает четыре). */
  type: z.enum(worldEntityTypes).optional(),
  types: z.array(z.enum(worldEntityTypes)).min(1).max(worldEntityTypes.length).optional(),
  /** Регистронезависимая подстрока по названию, описанию, расе и роли. */
  search: z.string().trim().max(200).optional(),
  /** number — записи этого родителя; null — только без родителя. */
  parentId: idSchema.nullable().optional(),
  /** number — записи этой фракции; null — только без фракции. */
  factionId: idSchema.nullable().optional(),
  /** Записи, в чьей цепочке родителей встречается эта локация. */
  locationId: idSchema.optional(),
  /**
   * Каталог персонажей: локация среди основной и дополнительных открытых
   * связей (с учётом предков); null — без видимых локационных связей.
   */
  characterLocationId: idSchema.nullable().optional(),
  /**
   * Каталог персонажей: членство во фракции (включая бывшие, старое
   * одиночное поле тоже учитывается); null — без видимых членств.
   */
  characterFactionId: idSchema.nullable().optional(),
  /** Точная выборка по id (закреплённые карточки сессии). */
  ids: z.array(idSchema).max(500).optional(),
  reviewStatus: z.enum(["draft", "review", "rejected", "published"]).optional(),
  /** name — по имени; date — хронология событий (эра, год). */
  sort: z.enum(["name", "date"]).default("name"),
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(WORLD_ENTITY_PAGE_MAX_LIMIT).default(50),
});
export type WorldEntityListInput = z.infer<typeof worldEntityListInputSchema>;

export const worldCharacterGroupsInputSchema = z.object({
  worldId: idSchema,
  groupBy: z.enum(["location", "faction"]),
  /** Тот же поиск, что в listEntities: группы и счётчики учитывают его. */
  search: z.string().trim().max(200).optional(),
});
export type WorldCharacterGroupsInput = z.infer<typeof worldCharacterGroupsInputSchema>;

/** Группа каталога персонажей; id 0 — «без локации/фракции». */
export interface WorldCharacterGroupDto {
  id: number;
  name: string;
  count: number;
  kind: "location" | "faction" | "none";
}

export const worldEntityIdInputSchema = z.object({ id: idSchema });

/** Минимальные сущности для селекторов (родители, фракции, участники, права). */
export const worldOptionsInputSchema = z.object({
  worldId: idSchema,
  types: z.array(z.enum(worldEntityTypes)).min(1).max(worldEntityTypes.length),
  publishedOnly: z.boolean().default(false),
});
export type WorldOptionsInput = z.infer<typeof worldOptionsInputSchema>;

export const worldEntityFieldsSchema = z.object({
  parentId: idSchema.nullable().default(null),
  factionId: idSchema.nullable().default(null),
  name: nameSchema,
  /** Короткое описание для превью-карточек. */
  summary: z.string().trim().max(500).default(""),
  description: descriptionSchema.default(""),
  race: shortText.default(""),
  role: shortText.default(""),
  statusText: shortText.default(""),
  day: z.string().trim().max(20).default(""),
  month: z.string().trim().max(40).default(""),
  year: z.string().trim().max(40).default(""),
  era: z.enum(["before", "after"]).default("after"),
  imageKey: mediaKeySchema.nullable().default(null),
  mapKeys: z.array(mediaKeySchema).max(3).default([]),
  characterIds: z.array(idSchema).max(500).default([]),
  visibility: z.enum(["all", "master"]).default("all"),
});

export const worldEntityCreateInputSchema = worldEntityFieldsSchema.extend({
  worldId: idSchema,
  type: z.enum(worldEntityTypes),
  /** Профиль карточки персонажа; учитывается только для type === "character". */
  characterProfile: worldCharacterProfileFieldsSchema.optional(),
});
export type WorldEntityCreateInput = z.infer<typeof worldEntityCreateInputSchema>;

export const worldEntityUpdateInputSchema = z.object({
  id: idSchema,
  expectedVersion: z.number().int().min(1),
  parentId: idSchema.nullable().optional(),
  factionId: idSchema.nullable().optional(),
  name: nameSchema.optional(),
  summary: z.string().trim().max(500).optional(),
  description: descriptionSchema.optional(),
  race: shortText.optional(),
  role: shortText.optional(),
  statusText: shortText.optional(),
  day: z.string().trim().max(20).optional(),
  month: z.string().trim().max(40).optional(),
  year: z.string().trim().max(40).optional(),
  era: z.enum(["before", "after"]).optional(),
  imageKey: mediaKeySchema.nullable().optional(),
  mapKeys: z.array(mediaKeySchema).max(3).optional(),
  characterIds: z.array(idSchema).max(500).optional(),
  visibility: z.enum(["all", "master"]).optional(),
  /** Отсутствие — профиль не меняется; частичные поля обновляют указанное. */
  characterProfile: worldCharacterProfileUpdateSchema.optional(),
});
export type WorldEntityUpdateInput = z.infer<typeof worldEntityUpdateInputSchema>;

export const worldReviewInputSchema = z.object({ id: idSchema });
export const worldRejectInputSchema = z.object({
  id: idSchema,
  comment: z.string().trim().min(1).max(5000),
});
export const worldApproveInputSchema = z.object({
  id: idSchema,
  visibility: z.enum(["all", "master"]),
});

export const worldPermissionInputSchema = z.object({
  worldId: idSchema,
  entityId: idSchema.nullable(),
  userId: idSchema,
  canAdd: z.boolean(),
  canEdit: z.boolean(),
});

const wikiImageSchema = z.object({
  path: z.string().trim().min(1).max(500),
  dataBase64: z.string().min(8).max(21_000_000),
});
export const worldWikiImportInputSchema = z.object({
  worldId: idSchema,
  /** data.js и imagePaths.js — вручную; не нужны, если передан архив. */
  dataJs: z.string().min(2).max(5_000_000).optional(),
  imagePathsJs: z.string().min(2).max(1_000_000).optional(),
  images: z.array(wikiImageSchema).max(30).default([]),
  /** ZIP-архив по формату Wiki: data.js + imagePaths.js + папка images/. */
  archiveBase64: z.string().min(100).max(90_000_000).optional(),
});
export type WorldWikiImportInput = z.infer<typeof worldWikiImportInputSchema>;

export const worldWikiExportInputSchema = z.object({ worldId: idSchema });
export type WorldWikiExportInput = z.infer<typeof worldWikiExportInputSchema>;

export interface WorldWikiExportResultDto {
  worldId: number;
  /** Предложенное имя файла для скачивания. */
  fileName: string;
  archiveBase64: string;
  entities: number;
  images: number;
  /** Ассеты, чьи байты не удалось прочитать из хранилища. */
  skippedImages: number;
}

export interface WorldDto {
  id: number;
  name: string;
  comment: string;
  chronologyName: string;
  zeroYearName: string;
  isPrimary: boolean;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
  reviewCount: number;
}

export interface WorldEntityDto {
  id: number;
  worldId: number;
  type: WorldEntityType;
  parentId: number | null;
  factionId: number | null;
  authorId: number;
  authorName: string;
  name: string;
  /** Короткое описание для превью; полный текст — в description. */
  summary: string;
  description: string;
  race: string;
  role: string;
  statusText: string;
  day: string;
  month: string;
  year: string;
  era: "before" | "after";
  imageKey: string | null;
  mapKeys: string[];
  characterIds: number[];
  reviewStatus: WorldReviewStatus;
  visibility: WorldVisibility;
  reviewComment: string;
  draftOfId: number | null;
  /** Постоянный внешний идентификатор (из импорта Wiki); NULL у ручных записей. */
  externalId: string | null;
  version: number;
  isMine: boolean;
  canEdit: boolean;
  canDelete: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorldPermissionDto {
  id: number;
  worldId: number;
  entityId: number | null;
  userId: number;
  canAdd: boolean;
  canEdit: boolean;
}

export interface WorldEntityListResultDto {
  items: WorldEntityDto[];
  total: number;
  page: number;
  limit: number;
}

export interface WorldEntityReferenceDto {
  id: number;
  name: string;
  type: WorldEntityType;
  /** Родитель записи; нужен селекторам для человекочитаемых путей. */
  parentId: number | null;
}

/** Подробности одной записи: сама запись, видимые родитель/фракция и связи. */
export interface WorldEntityDetailsDto {
  entity: WorldEntityDto;
  /** Заполняется только после серверной фильтрации полей карточки персонажа. */
  characterProfile?: WorldCharacterCardDto;
  parent: WorldEntityReferenceDto | null;
  faction: WorldEntityReferenceDto | null;
  /** Цепочка видимых предков от корня до ближайшего родителя (хлебные крошки). */
  ancestors: WorldEntityReferenceDto[];
  related: WorldEntityDto[];
}

export interface WorldMetaDto {
  world: WorldDto;
  permissions: WorldPermissionDto[];
}

export interface WorldWikiImportResultDto {
  worldId: number;
  /** Новые записи по типам. */
  imported: Record<string, number>;
  /** Обновлённые существующие записи (совпадение по внешнему id или имени). */
  updated: Record<string, number>;
  attachedImages: number;
  skippedImages: string[];
}

export const worldLinkedCharactersInputSchema = z.object({
  id: idSchema,
  page: z.number().int().min(1).max(1_000_000).default(1),
  limit: z.number().int().min(1).max(50).default(12),
});

export type WorldLinkedCharactersInput = z.infer<typeof worldLinkedCharactersInputSchema>;

export interface WorldLinkedCharacterDto {
  id: number;
  name: string;
  characterPrivate: boolean;
  links: { label: string; privateLink: boolean }[];
}
