import { describe, expect, it } from "vitest";
import { characterCardData } from "../../src/components/worlds/characterCardData";
import { worldCharacterProfileFieldsSchema, worldCharacterProfileUpdateSchema } from "../../contracts/worldCharacterProfiles";
import type { WorldEntityDetailsDto, WorldEntityDto } from "../../contracts/worlds";
import type { WorldCharacterCardDto } from "../../contracts/worldCharacterProfiles";

function fixture(): WorldEntityDetailsDto {
  const entity: WorldEntityDto = {
    id: 1, worldId: 1, type: "character", parentId: 2, factionId: 3,
    authorId: 1, authorName: "Мастер", name: "Тестовый персонаж",
    summary: "Краткое описание", description: "Биография", race: "Человек",
    role: "Кузнец", statusText: "Жив", day: "", month: "", year: "", era: "after",
    imageKey: null, mapKeys: [], characterIds: [], reviewStatus: "published",
    visibility: "all", reviewComment: "", draftOfId: null, externalId: null,
    version: 1, isMine: false, canEdit: false, canDelete: false, createdAt: "", updatedAt: "",
  };
  return {
    entity,
    parent: { id: 2, name: "Место", type: "place", parentId: null },
    faction: { id: 3, name: "Гильдия", type: "faction", parentId: null },
    ancestors: [],
    related: [{ ...entity, id: 4, name: "Событие", type: "event", year: "123" }],
  };
}

describe("Карточка персонажа мира", () => {
  it("открывает старую запись без вымышленных полей", () => {
    const profile = characterCardData(fixture());
    expect(profile.race).toBe("Человек");
    expect(profile.biography).toBe("Биография");
    expect(profile.primaryLocation?.id).toBe(2);
    expect(profile.factions).toHaveLength(1);
    expect(profile.events[0]?.id).toBe(4);
    expect(profile.age).toBe("");
    expect(profile.masterNotes).toBeNull();
    expect(profile.relationships).toEqual([]);
  });

  it("не восстанавливает скрытые поля из старых колонок, если новый DTO присутствует", () => {
    const details = fixture();
    const filtered: WorldCharacterCardDto = {
      ...characterCardData(details), race: "", biography: "", primaryLocation: null,
      factions: [], events: [], imageKey: null,
    };
    details.characterProfile = filtered;
    expect(characterCardData(details)).toBe(filtered);
    expect(characterCardData(details).race).toBe("");
    expect(characterCardData(details).primaryLocation).toBeNull();
  });

  it("принимает текстовый возраст и необязательные поля", () => {
    const input = worldCharacterProfileFieldsSchema.parse({ age: "Около 45 лет" });
    expect(input.age).toBe("Около 45 лет");
    expect(input.factions).toEqual([]);
    expect(input.masterNotes).toBe("");
  });

  it("не подменяет отсутствующие поля в частичном обновлении", () => {
    const update = worldCharacterProfileUpdateSchema.parse({ age: "Неизвестен" });
    expect(update).toEqual({ age: "Неизвестен" });
    expect(worldCharacterProfileUpdateSchema.parse({ factions: [] })).toEqual({ factions: [] });
  });
});
