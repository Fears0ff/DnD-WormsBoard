import type { Migration } from "./types";

/**
 * Раздельный поисковый текст записей мира: search_lower остаётся мастерским
 * (все поля и псевдонимы), search_open_lower — открытым для игроков (без
 * скрытых полей карточки персонажа). До появления скрытых полей тексты
 * совпадают; персонажи с профилем пересчитываются при следующем сохранении
 * (refreshCharacterSearchText в репозитории worldCharacters).
 */
const migration: Migration = {
  version: "0014",
  name: "character-open-search",
  sql: `
ALTER TABLE world_entities ADD COLUMN search_open_lower TEXT NOT NULL DEFAULT '';

UPDATE world_entities SET search_open_lower = search_lower;
`,
};

export default migration;
