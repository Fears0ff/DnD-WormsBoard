import type {
  CharacterCardReference,
  CharacterHiddenField,
  WorldCharacterCardDto,
} from "../../contracts/worldCharacterProfiles";

/**
 * Дополнительный барьер для DTO карточки. Вызывать на сервере после проверки
 * мира, видимости самой записи и КАЖДОЙ целевой сущности/медиа.
 * Не заменяет SQL-фильтры, авторизацию медиа и маскирование общего DTO.
 * isMaster вычисляется из авторизованного пользователя, не из клиентского ввода.
 */
export function projectWorldCharacterCard(
  profile: WorldCharacterCardDto,
  isMaster: boolean,
): WorldCharacterCardDto {
  const hidden = new Set<CharacterHiddenField>(profile.hiddenFields);
  const allow = (field: CharacterHiddenField) => isMaster || !hidden.has(field);
  const canSeeLink = (item: CharacterCardReference) => isMaster || item.visibility === "all";
  const reference = (item: CharacterCardReference): CharacterCardReference => ({
    id: item.id,
    name: item.name,
    visibility: item.visibility,
  });
  const primaryLocation = profile.primaryLocation;
  return {
    aliases: allow("aliases") ? profile.aliases : "",
    race: allow("race") ? profile.race : "",
    gender: allow("gender") ? profile.gender : "",
    age: allow("age") ? profile.age : "",
    statusText: allow("statusText") ? profile.statusText : "",
    role: allow("role") ? profile.role : "",
    summary: allow("summary") ? profile.summary : "",
    imageKey: allow("imageKey") ? profile.imageKey : null,
    primaryLocation: primaryLocation && allow("parentId") && canSeeLink(primaryLocation)
      ? reference(primaryLocation) : null,
    locations: profile.locations.filter(canSeeLink).map((item) => ({
      ...reference(item), note: item.note,
    })),
    factions: profile.factions.filter(canSeeLink).map((item) => ({
      ...reference(item), role: item.role, former: item.former,
    })),
    appearance: allow("appearance") ? profile.appearance : "",
    personality: allow("personality") ? profile.personality : "",
    biography: allow("description") ? profile.biography : "",
    masterNotes: isMaster ? profile.masterNotes : null,
    events: profile.events.filter(canSeeLink).map((item) => ({
      ...reference(item), note: item.note, dateLabel: item.dateLabel,
    })),
    relationships: profile.relationships.filter(canSeeLink).map((item) => ({
      ...reference(item), label: item.label, reverseLabel: item.reverseLabel, imageKey: item.imageKey,
    })),
    hiddenFields: isMaster ? Array.from(hidden) : [],
  };
}
