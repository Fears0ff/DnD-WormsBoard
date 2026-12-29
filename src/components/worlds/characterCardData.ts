import type { WorldCharacterCardDto } from "@contracts/worldCharacterProfiles";
import type { WorldEntityDetailsDto } from "@contracts/worlds";

/** Старые записи имеют только общие поля. При наличии нового DTO он единственный источник. */
export function characterCardData(details: WorldEntityDetailsDto): WorldCharacterCardDto {
  if (details.characterProfile) return details.characterProfile;
  const { entity, parent, faction, related } = details;
  return {
    aliases: "",
    race: entity.race,
    gender: "",
    age: "",
    statusText: entity.statusText,
    role: entity.role,
    summary: entity.summary,
    imageKey: entity.imageKey,
    primaryLocation: parent ? { id: parent.id, name: parent.name, visibility: "all" } : null,
    locations: [],
    factions: faction ? [{ id: faction.id, name: faction.name, visibility: "all", role: "", former: false }] : [],
    appearance: "",
    personality: "",
    biography: entity.description,
    masterNotes: null,
    events: related.filter((item) => item.type === "event").map((event) => ({
      id: event.id,
      name: event.name,
      visibility: event.visibility,
      note: "",
      dateLabel: [event.day, event.month, event.year, event.year ? (event.era === "before" ? "ДО" : "ПО") : ""].filter(Boolean).join(" "),
    })),
    relationships: [],
    hiddenFields: [],
  };
}
