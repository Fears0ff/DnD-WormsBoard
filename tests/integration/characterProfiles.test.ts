import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { worldEntities } from "../../db/schema";
import { migrations } from "../../db/migrations";
import {
  deleteRelationshipRow,
  getCharacterProfileRow,
  listCharacterEventRows,
  listCharacterFactionRows,
  listCharacterHiddenFields,
  listCharacterLocationRows,
  listCharacterRelationshipRows,
  replaceCharacterEventRows,
  replaceCharacterFactionRows,
  replaceCharacterHiddenFields,
  replaceCharacterLocationRows,
  upsertCharacterProfileRow,
  upsertRelationshipRow,
} from "../../api/repositories/worldCharacters";
import { newContext, registerUser, teardownTempDb, useTempDb } from "./helpers";

describe("character profiles", () => {
  it("миграция переносит старую faction_id в членство и добавляет колонки участия", () => {
    const sqlite = new Database(":memory:");
    try {
      sqlite.pragma("foreign_keys = ON");
      for (const migration of migrations.filter((item) => item.version <= "0012")) sqlite.exec(migration.sql);
      sqlite.prepare("INSERT INTO users (union_id, login_normalized, display_name, password_hash, game_role, created_at, updated_at) VALUES ('u1', 'master', 'Мастер', 'x', 'master', 0, 0)").run();
      sqlite.prepare("INSERT INTO worlds (name, comment, chronology_name, zero_year_name, is_primary, created_by, created_at, updated_at) VALUES ('Мир', '', 'Хроника', 'Начало', 1, 1, 0, 0)").run();
      sqlite.prepare("INSERT INTO world_entities (world_id, type, author_id, name, created_at, updated_at) VALUES (1, 'faction', 1, 'Гильдия', 0, 0)").run();
      sqlite.prepare("INSERT INTO world_entities (world_id, type, faction_id, author_id, name, created_at, updated_at) VALUES (1, 'character', 1, 1, 'Кузнец', 0, 0)").run();

      sqlite.exec(migrations.find((item) => item.version === "0013")!.sql);

      expect(sqlite.prepare("SELECT character_id, faction_id, role, former, visibility FROM world_character_factions").all())
        .toEqual([{ character_id: 2, faction_id: 1, role: "", former: 0, visibility: "all" }]);
      const eventColumns = sqlite.prepare("PRAGMA table_info(world_event_characters)").all() as { name: string }[];
      expect(eventColumns.map((column) => column.name)).toEqual(expect.arrayContaining(["note", "visibility"]));
    } finally {
      sqlite.close();
    }
  });

  it("профиль: отсутствие строки — пустая старая запись, upsert идемпотентен", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const character = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Монах" });

      expect(getCharacterProfileRow(db.db, character.id)).toBeUndefined();
      upsertCharacterProfileRow(db.db, character.id, { age: "Около 40 лет" });
      upsertCharacterProfileRow(db.db, character.id, { gender: "Мужской" });
      const profile = getCharacterProfileRow(db.db, character.id);
      expect(profile?.age).toBe("Около 40 лет");
      expect(profile?.gender).toBe("Мужской");
    } finally {
      teardownTempDb(db);
    }
  });

  it("списки связей заменяются целиком и чистятся каскадом при удалении записи", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const region = await caller.worlds.createEntity({ worldId: world.id, type: "region", name: "Холмы", parentId: (await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Край" })).id });
      const faction = await caller.worlds.createEntity({ worldId: world.id, type: "faction", name: "Орден" });
      const event = await caller.worlds.createEntity({ worldId: world.id, type: "event", name: "Битва" });
      const character = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Монах" });

      replaceCharacterHiddenFields(db.db, character.id, ["age", "race"]);
      replaceCharacterLocationRows(db.db, character.id, [{ locationId: region.id, note: "Бывает", visibility: "all" }]);
      replaceCharacterFactionRows(db.db, character.id, [{ factionId: faction.id, role: "Адепт", former: true, visibility: "master" }]);
      replaceCharacterEventRows(db.db, character.id, [{ eventId: event.id, note: "Участвовал", visibility: "all" }]);

      expect(listCharacterHiddenFields(db.db, character.id)).toEqual(["age", "race"]);
      expect(listCharacterLocationRows(db.db, character.id)).toHaveLength(1);
      expect(listCharacterFactionRows(db.db, character.id)[0]).toMatchObject({ factionId: faction.id, former: true, visibility: "master" });
      expect(listCharacterEventRows(db.db, character.id)).toHaveLength(1);

      // Удаление записи чистит все связи каскадом FK.
      db.db.delete(worldEntities).where(eq(worldEntities.id, character.id)).run();
      expect(listCharacterHiddenFields(db.db, character.id)).toEqual([]);
      expect(listCharacterLocationRows(db.db, character.id)).toEqual([]);
      expect(listCharacterFactionRows(db.db, character.id)).toEqual([]);
      expect(listCharacterEventRows(db.db, character.id)).toEqual([]);
      expect(getCharacterProfileRow(db.db, character.id)).toBeUndefined();
    } finally {
      teardownTempDb(db);
    }
  });

  it("связь нормализует пару: редактирование с другой стороны обновляет ту же строку", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const first = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Первый" });
      const second = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Второй" });

      upsertRelationshipRow(db.db, { characterId: first.id, otherId: second.id, label: "Друг", reverseLabel: "Партнёр", visibility: "all" });
      // С другой стороны — та же пара, подписи переставляются, дубль не создаётся.
      upsertRelationshipRow(db.db, { characterId: second.id, otherId: first.id, label: "Наставник", reverseLabel: "Ученик", visibility: "master" });

      const rows = listCharacterRelationshipRows(db.db, first.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ leftLabel: "Ученик", rightLabel: "Наставник", visibility: "master" });
      expect(listCharacterRelationshipRows(db.db, second.id)).toHaveLength(1);

      // Самоссылка запрещена CHECK (left < right).
      expect(() => upsertRelationshipRow(db.db, { characterId: first.id, otherId: first.id, label: "", reverseLabel: "", visibility: "all" })).toThrow();

      deleteRelationshipRow(db.db, second.id, first.id);
      expect(listCharacterRelationshipRows(db.db, first.id)).toEqual([]);
    } finally {
      teardownTempDb(db);
    }
  });
});
