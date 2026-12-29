import { z } from "zod";

/** Дополнительные поля карточки мира; общие поля остаются в worldEntityFieldsSchema. */
export const characterHiddenFields = [
  "aliases", "race", "gender", "age", "statusText", "role", "summary",
  "imageKey", "parentId", "appearance", "personality", "description",
] as const;
export type CharacterHiddenField = (typeof characterHiddenFields)[number];

const profileText = z.string().trim().max(500);
const longText = z.string().max(300_000);
const referenceId = z.number().int().positive();
const entryVisibility = z.enum(["all", "master"]).default("all");
const locationLinkSchema = z.object({
  locationId: referenceId,
  note: profileText.default(""),
  visibility: entryVisibility,
});
const factionLinkSchema = z.object({
  factionId: referenceId,
  role: profileText.default(""),
  former: z.boolean().default(false),
  visibility: entryVisibility,
});
const eventLinkSchema = z.object({
  eventId: referenceId,
  note: profileText.default(""),
  visibility: entryVisibility,
});
const characterLinkSchema = z.object({
  characterId: referenceId,
  label: profileText.default(""),
  reverseLabel: profileText.default(""),
  visibility: entryVisibility,
});

/** При обновлении отсутствие свойства означает «оставить как есть», [] — очистить список. */
export const worldCharacterProfileFieldsSchema = z.object({
  aliases: profileText.default(""),
  gender: profileText.default(""),
  age: profileText.default(""),
  appearance: longText.default(""),
  personality: longText.default(""),
  masterNotes: longText.default(""),
  hiddenFields: z.array(z.enum(characterHiddenFields)).max(characterHiddenFields.length).default([]),
  locations: z.array(locationLinkSchema).max(500).default([]),
  factions: z.array(factionLinkSchema).max(500).default([]),
  events: z.array(eventLinkSchema).max(500).default([]),
  relationships: z.array(characterLinkSchema).max(500).default([]),
});

export const worldCharacterProfileUpdateSchema = z.object({
  aliases: profileText.optional(),
  gender: profileText.optional(),
  age: profileText.optional(),
  appearance: longText.optional(),
  personality: longText.optional(),
  masterNotes: longText.optional(),
  hiddenFields: z.array(z.enum(characterHiddenFields)).max(characterHiddenFields.length).optional(),
  locations: z.array(locationLinkSchema).max(500).optional(),
  factions: z.array(factionLinkSchema).max(500).optional(),
  events: z.array(eventLinkSchema).max(500).optional(),
  relationships: z.array(characterLinkSchema).max(500).optional(),
});
export type WorldCharacterProfileFields = z.infer<typeof worldCharacterProfileFieldsSchema>;
export type WorldCharacterProfileUpdate = z.infer<typeof worldCharacterProfileUpdateSchema>;

/** Только разрешённые сервером ссылки. Невидимый объект не возвращается вообще. */
export interface CharacterCardReference {
  id: number;
  name: string;
  visibility: "all" | "master";
}

export interface CharacterCardLocation extends CharacterCardReference {
  note: string;
}

export interface CharacterCardFaction extends CharacterCardReference {
  role: string;
  former: boolean;
}

export interface CharacterCardEvent extends CharacterCardReference {
  note: string;
  dateLabel: string;
}

export interface CharacterCardRelationship extends CharacterCardReference {
  label: string;
  /** Подпись с обратной стороны пары; нужна редактору для кругового сохранения. */
  reverseLabel: string;
  imageKey: string | null;
}

/**
 * DTO просмотра, уже отфильтрованный по правам; это не схема хранения.
 * У игрока закрытые строки пусты, ссылки отсутствуют, hiddenFields пуст,
 * masterNotes равен null. Никаких скрытых значений или идентификаторов.
 */
export interface WorldCharacterCardDto {
  aliases: string;
  race: string;
  gender: string;
  age: string;
  statusText: string;
  role: string;
  summary: string;
  imageKey: string | null;
  primaryLocation: CharacterCardReference | null;
  locations: CharacterCardLocation[];
  factions: CharacterCardFaction[];
  appearance: string;
  personality: string;
  biography: string;
  masterNotes: string | null;
  events: CharacterCardEvent[];
  relationships: CharacterCardRelationship[];
  hiddenFields: CharacterHiddenField[];
}
