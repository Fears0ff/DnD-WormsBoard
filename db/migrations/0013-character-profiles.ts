import type { Migration } from "./types";

/**
 * Полная карточка персонажа энциклопедии: профиль, скрытые поля, дополнительные
 * локации и фракции, двусторонние связи, пояснение и видимость участия в событии.
 * Старая одиночная faction_id переносится в новую таблицу членства один раз;
 * колонка сохраняется как совместимая проекция текущей фракции.
 */
const migration: Migration = {
  version: "0013",
  name: "character-profiles",
  sql: `
CREATE TABLE world_character_profiles (
  entity_id INTEGER PRIMARY KEY REFERENCES world_entities(id) ON DELETE CASCADE,
  aliases TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  age TEXT NOT NULL DEFAULT '',
  appearance TEXT NOT NULL DEFAULT '',
  personality TEXT NOT NULL DEFAULT '',
  master_notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE world_character_hidden_fields (
  character_id INTEGER NOT NULL REFERENCES world_entities(id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  PRIMARY KEY (character_id, field)
);

CREATE TABLE world_character_locations (
  character_id INTEGER NOT NULL REFERENCES world_entities(id) ON DELETE CASCADE,
  location_id INTEGER NOT NULL REFERENCES world_entities(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'all',
  PRIMARY KEY (character_id, location_id)
);
CREATE INDEX world_character_locations_location_idx ON world_character_locations (location_id);

CREATE TABLE world_character_factions (
  character_id INTEGER NOT NULL REFERENCES world_entities(id) ON DELETE CASCADE,
  faction_id INTEGER NOT NULL REFERENCES world_entities(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT '',
  former INTEGER NOT NULL DEFAULT 0,
  visibility TEXT NOT NULL DEFAULT 'all',
  PRIMARY KEY (character_id, faction_id)
);
CREATE INDEX world_character_factions_faction_idx ON world_character_factions (faction_id);

ALTER TABLE world_event_characters ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE world_event_characters ADD COLUMN visibility TEXT NOT NULL DEFAULT 'all';

CREATE TABLE world_character_relationships (
  left_character_id INTEGER NOT NULL REFERENCES world_entities(id) ON DELETE CASCADE,
  right_character_id INTEGER NOT NULL REFERENCES world_entities(id) ON DELETE CASCADE,
  left_label TEXT NOT NULL DEFAULT '',
  right_label TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'all',
  PRIMARY KEY (left_character_id, right_character_id),
  CHECK (left_character_id < right_character_id)
);
CREATE INDEX world_character_relationships_right_idx ON world_character_relationships (right_character_id);

INSERT INTO world_character_factions (character_id, faction_id, role, former, visibility)
SELECT id, faction_id, '', 0, 'all' FROM world_entities
WHERE type = 'character' AND faction_id IS NOT NULL;
`,
};

export default migration;
