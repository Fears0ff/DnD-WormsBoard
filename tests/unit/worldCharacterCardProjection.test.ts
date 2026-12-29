import { describe, expect, it } from "vitest";
import { projectWorldCharacterCard } from "../../api/services/worldCharacterCardProjection";
import type { WorldCharacterCardDto } from "../../contracts/worldCharacterProfiles";

const profile: WorldCharacterCardDto = {
  aliases: "Тайный псевдоним",
  race: "Человек",
  gender: "",
  age: "Около 45 лет",
  role: "",
  statusText: "Жив",
  summary: "",
  imageKey: "private-image",
  primaryLocation: { id: 2, name: "Закрытое место", visibility: "all" },
  locations: [{ id: 3, name: "Тайный лагерь", note: "Секрет", visibility: "master" }],
  factions: [
    { id: 4, name: "Гильдия", role: "Мастер", former: true, visibility: "all" },
    { id: 5, name: "Тайный орден", role: "", former: false, visibility: "master" },
  ],
  appearance: "Седой",
  personality: "",
  biography: "Секретная биография",
  masterNotes: "Секрет мастера",
  events: [{ id: 6, name: "Тайное событие", dateLabel: "", note: "", visibility: "master" }],
  relationships: [{ id: 7, name: "Тайный друг", label: "Друг", imageKey: null, visibility: "master" }],
  hiddenFields: ["aliases", "imageKey", "parentId", "description"],
};

describe("Серверная проекция карточки", () => {
  it("отдаёт игроку только открытые значения и не раскрывает список закрытых полей", () => {
    const result = projectWorldCharacterCard(profile, false);
    expect(result.aliases).toBe("");
    expect(result.imageKey).toBeNull();
    expect(result.primaryLocation).toBeNull();
    expect(result.biography).toBe("");
    expect(result.masterNotes).toBeNull();
    expect(result.hiddenFields).toEqual([]);
    expect(result.locations).toEqual([]);
    expect(result.events).toEqual([]);
    expect(result.relationships).toEqual([]);
    expect(result.factions.map((item) => item.id)).toEqual([4]);
    expect(result.factions[0]?.former).toBe(true);
    expect(JSON.stringify(result)).not.toContain("Тайный");
  });

  it("не удаляет сведения из мастерского DTO и не изменяет исходные данные", () => {
    expect(projectWorldCharacterCard(profile, true)).toEqual(profile);
    projectWorldCharacterCard(profile, false);
    expect(profile.masterNotes).toBe("Секрет мастера");
    expect(profile.factions).toHaveLength(2);
  });
});
