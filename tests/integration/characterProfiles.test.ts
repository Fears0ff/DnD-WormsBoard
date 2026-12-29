import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mediaAssets, worldEntities } from "../../db/schema";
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
import { expectTrpcError, newContext, registerUser, teardownTempDb, useTempDb } from "./helpers";
import { isMediaVisible } from "../../api/repositories/media";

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

  it("getEntity собирает карточку: мастер видит всё, игрок — проекцию без скрытого", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const territory = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Край" });
      const region = await caller.worlds.createEntity({ worldId: world.id, type: "region", name: "Холмы", parentId: territory.id });
      const city = await caller.worlds.createEntity({ worldId: world.id, type: "city", name: "Город", parentId: region.id });
      const hiddenCity = await caller.worlds.createEntity({ worldId: world.id, type: "city", name: "Тайный город", parentId: region.id, visibility: "master" });
      const faction = await caller.worlds.createEntity({ worldId: world.id, type: "faction", name: "Орден" });
      const event = await caller.worlds.createEntity({ worldId: world.id, type: "event", name: "Битва", day: "1", month: "2", year: "100", era: "before" });
      const ally = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Союзник" });
      const character = await caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Монах", race: "Эльф", parentId: city.id,
      });
      // Портреты проставляются напрямую, минуя проверку медиа при создании.
      for (const key of ["media/ally.png", "media/monk.png"]) {
        db.db.insert(mediaAssets).values({ key, backend: "local", uploadedBy: master.id, mime: "image/png", size: 1, createdAt: Date.now() }).run();
      }
      db.db.update(worldEntities).set({ imageKey: "media/ally.png" }).where(eq(worldEntities.id, ally.id)).run();
      db.db.update(worldEntities).set({ imageKey: "media/monk.png" }).where(eq(worldEntities.id, character.id)).run();

      upsertCharacterProfileRow(db.db, character.id, { aliases: "Отшельник", masterNotes: "Тайна" });
      replaceCharacterHiddenFields(db.db, character.id, ["race", "imageKey"]);
      replaceCharacterHiddenFields(db.db, ally.id, ["imageKey"]);
      replaceCharacterLocationRows(db.db, character.id, [
        { locationId: city.id, note: "Живёт", visibility: "all" },
        { locationId: hiddenCity.id, note: "Прячется", visibility: "all" },
      ]);
      replaceCharacterFactionRows(db.db, character.id, [{ factionId: faction.id, role: "Адепт", former: false, visibility: "master" }]);
      replaceCharacterEventRows(db.db, character.id, [{ eventId: event.id, note: "Участвовал", visibility: "all" }]);
      upsertRelationshipRow(db.db, { characterId: character.id, otherId: ally.id, label: "Друг", reverseLabel: "Подруга", visibility: "all" });

      const invite = await caller.invites.create({});
      const player = await registerUser("player", "password-123", undefined, invite.code);
      const { caller: playerCaller } = await newContext(player.cookie);

      const masterCard = (await caller.worlds.getEntity({ id: character.id })).characterProfile!;
      expect(masterCard.aliases).toBe("Отшельник");
      expect(masterCard.race).toBe("Эльф");
      expect(masterCard.imageKey).toBe("media/monk.png");
      expect(masterCard.masterNotes).toBe("Тайна");
      expect(masterCard.hiddenFields).toEqual(expect.arrayContaining(["race", "imageKey"]));
      expect(masterCard.primaryLocation?.name).toBe("Город");
      expect(masterCard.locations.map((item) => item.name)).toEqual(["Город", "Тайный город"]);
      expect(masterCard.factions).toHaveLength(1);
      expect(masterCard.events[0]).toMatchObject({ name: "Битва", dateLabel: "1 2 100 ДО" });
      expect(masterCard.relationships[0]).toMatchObject({ name: "Союзник", label: "Друг", imageKey: "media/ally.png" });

      const playerCard = (await playerCaller.worlds.getEntity({ id: character.id })).characterProfile!;
      expect(playerCard.aliases).toBe("Отшельник");
      expect(playerCard.race).toBe("");
      expect(playerCard.imageKey).toBeNull();
      expect(playerCard.masterNotes).toBeNull();
      expect(playerCard.hiddenFields).toEqual([]);
      // Невидимая цель не протекает даже в открытой связи; мастерская связь скрыта.
      expect(playerCard.locations.map((item) => item.name)).toEqual(["Город"]);
      expect(playerCard.factions).toEqual([]);
      expect(playerCard.events).toHaveLength(1);
      // Портрет цели связи скрыт её собственными правилами.
      expect(playerCard.relationships[0]).toMatchObject({ name: "Союзник", label: "Друг", imageKey: null });
    } finally {
      teardownTempDb(db);
    }
  });

  it("старая запись без профиля получает карточку из общих полей, у прочих типов карточки нет", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const territory = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Край" });
      const region = await caller.worlds.createEntity({ worldId: world.id, type: "region", name: "Холмы", parentId: territory.id });
      const city = await caller.worlds.createEntity({ worldId: world.id, type: "city", name: "Город", parentId: region.id });
      const character = await caller.worlds.createEntity({
        worldId: world.id,
        type: "character",
        name: "Монах",
        race: "Человек",
        role: "Отшельник",
        summary: "Кратко",
        description: "Биография",
        parentId: city.id,
      });

      const details = await caller.worlds.getEntity({ id: character.id });
      const card = details.characterProfile!;
      expect(card.race).toBe("Человек");
      expect(card.role).toBe("Отшельник");
      expect(card.summary).toBe("Кратко");
      expect(card.biography).toBe("Биография");
      expect(card.primaryLocation?.name).toBe("Город");
      expect(card.locations).toEqual([]);
      expect(card.relationships).toEqual([]);
      expect(card.masterNotes).toBe("");

      const cityDetails = await caller.worlds.getEntity({ id: city.id });
      expect(cityDetails.characterProfile).toBeUndefined();
    } finally {
      teardownTempDb(db);
    }
  });

  it("create/update сохраняют профиль: связи синхронизируются, цели валидируются", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const otherWorld = await caller.worlds.create({ name: "Чужой", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const territory = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Край" });
      const foreignCity = await caller.worlds.createEntity({ worldId: otherWorld.id, type: "territory", name: "Чужой край" });
      const faction = await caller.worlds.createEntity({ worldId: world.id, type: "faction", name: "Орден" });
      const event = await caller.worlds.createEntity({ worldId: world.id, type: "event", name: "Битва" });
      const ally = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Союзник" });

      const character = await caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Монах",
        characterProfile: {
          aliases: "Отшельник", gender: "Мужской", age: "Около 40 лет",
          appearance: "Сутулся", personality: "Молчалив", masterNotes: "Тайна",
          hiddenFields: ["age"],
          locations: [{ locationId: territory.id, note: "Бывает", visibility: "all" }],
          factions: [{ factionId: faction.id, role: "Адепт", former: true, visibility: "master" }],
          events: [{ eventId: event.id, note: "Участвовал", visibility: "all" }],
          relationships: [{ characterId: ally.id, label: "Друг", reverseLabel: "Подруга", visibility: "all" }],
        },
      });

      const card = (await caller.worlds.getEntity({ id: character.id })).characterProfile!;
      expect(card.aliases).toBe("Отшельник");
      expect(card.age).toBe("Около 40 лет");
      expect(card.masterNotes).toBe("Тайна");
      expect(card.hiddenFields).toEqual(["age"]);
      expect(card.locations[0]).toMatchObject({ id: territory.id, note: "Бывает" });
      expect(card.factions[0]).toMatchObject({ id: faction.id, role: "Адепт", former: true });
      expect(card.events[0]).toMatchObject({ id: event.id, note: "Участвовал" });
      expect(card.relationships[0]).toMatchObject({ id: ally.id, label: "Друг", reverseLabel: "Подруга" });
      // Обратная сторона пары видит свою подпись.
      const allyCard = (await caller.worlds.getEntity({ id: ally.id })).characterProfile!;
      expect(allyCard.relationships[0]).toMatchObject({ id: character.id, label: "Подруга", reverseLabel: "Друг" });

      // Частичное обновление: только aliases, списки не тронуты.
      await caller.worlds.updateEntity({ id: character.id, expectedVersion: 1, characterProfile: { aliases: "Пустынник" } });
      const renamed = (await caller.worlds.getEntity({ id: character.id })).characterProfile!;
      expect(renamed.aliases).toBe("Пустынник");
      expect(renamed.age).toBe("Около 40 лет");
      expect(renamed.locations).toHaveLength(1);
      expect(renamed.relationships).toHaveLength(1);

      // Явная очистка списка связей удаляет пару с обеих сторон.
      await caller.worlds.updateEntity({ id: character.id, expectedVersion: 2, characterProfile: { relationships: [] } });
      expect((await caller.worlds.getEntity({ id: character.id })).characterProfile!.relationships).toEqual([]);
      expect((await caller.worlds.getEntity({ id: ally.id })).characterProfile!.relationships).toEqual([]);

      // Цели валидируются: чужой мир, неверный тип, самоссылка.
      await expectTrpcError(caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Плохой",
        characterProfile: { locations: [{ locationId: foreignCity.id, note: "", visibility: "all" }] },
      }), "BAD_REQUEST");
      await expectTrpcError(caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Плохой",
        characterProfile: { factions: [{ factionId: territory.id, role: "", former: false, visibility: "all" }] },
      }), "BAD_REQUEST");
    } finally {
      teardownTempDb(db);
    }
  });

  it("немастеру закрыты поля мастера, пометки связей принудительно открыты", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const invite = await caller.invites.create({});
      const player = await registerUser("player", "password-123", undefined, invite.code);
      const { caller: playerCaller } = await newContext(player.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const faction = await caller.worlds.createEntity({ worldId: world.id, type: "faction", name: "Орден" });

      await expectTrpcError(playerCaller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Герой",
        characterProfile: { masterNotes: "Сам себе мастер" },
      }), "FORBIDDEN");
      await expectTrpcError(playerCaller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Герой",
        characterProfile: { hiddenFields: ["race"] },
      }), "FORBIDDEN");

      // Игрок заполняет открытые поля черновика; «Только мастеру» принудительно снимается.
      const draft = await playerCaller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Герой",
        characterProfile: {
          aliases: "Смельчак",
          factions: [{ factionId: faction.id, role: "Новобранец", former: false, visibility: "master" }],
        },
      });
      expect(draft.reviewStatus).toBe("draft");
      const masterCard = (await caller.worlds.getEntity({ id: draft.id })).characterProfile!;
      expect(masterCard.aliases).toBe("Смельчак");
      expect(masterCard.factions[0]).toMatchObject({ role: "Новобранец", visibility: "all" });
    } finally {
      teardownTempDb(db);
    }
  });

  it("утверждение правки переносит профиль черновика на опубликованную запись", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const invite = await caller.invites.create({});
      const player = await registerUser("player", "password-123", undefined, invite.code);
      const { caller: playerCaller } = await newContext(player.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const character = await caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Монах",
        characterProfile: { aliases: "Отшельник" },
      });
      // Игроку выдаётся право правки опубликованной записи.
      await caller.worlds.setPermission({ worldId: world.id, entityId: character.id, userId: player.id, canAdd: false, canEdit: true });

      // Правка опубликованной записи уходит в черновик игрока вместе с профилем.
      const draft = await playerCaller.worlds.updateEntity({
        id: character.id, expectedVersion: 1,
        characterProfile: { aliases: "Пустынник", appearance: "Сутулся" },
      });
      expect(draft.reviewStatus).toBe("draft");
      expect(draft.id).not.toBe(character.id);
      await playerCaller.worlds.submitReview({ id: draft.id });
      await caller.worlds.approve({ id: draft.id, visibility: "all" });

      const card = (await caller.worlds.getEntity({ id: character.id })).characterProfile!;
      expect(card.aliases).toBe("Пустынник");
      expect(card.appearance).toBe("Сутулся");
    } finally {
      teardownTempDb(db);
    }
  });

  it("скрытые поля маскируются в общем DTO: списки, детали, селекторы", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const territory = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Край" });
      const region = await caller.worlds.createEntity({ worldId: world.id, type: "region", name: "Холмы", parentId: territory.id });
      const city = await caller.worlds.createEntity({ worldId: world.id, type: "city", name: "Город", parentId: region.id });
      const character = await caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Монах", race: "Эльф",
        summary: "Кратко", description: "Биография", statusText: "Жив", parentId: city.id,
      });
      replaceCharacterHiddenFields(db.db, character.id, ["race", "summary", "description", "statusText", "imageKey", "parentId"]);

      const invite = await caller.invites.create({});
      const player = await registerUser("player", "password-123", undefined, invite.code);
      const { caller: playerCaller } = await newContext(player.cookie);

      const masterList = await caller.worlds.listEntities({ worldId: world.id, types: ["character"], page: 1, limit: 50 });
      expect(masterList.items[0]).toMatchObject({ race: "Эльф", summary: "Кратко", parentId: city.id });

      const playerList = await playerCaller.worlds.listEntities({ worldId: world.id, types: ["character"], page: 1, limit: 50 });
      expect(playerList.items[0]).toMatchObject({
        race: "", summary: "", description: "", statusText: "", imageKey: null, parentId: null,
      });

      const playerDetails = await playerCaller.worlds.getEntity({ id: character.id });
      expect(playerDetails.parent).toBeNull();
      expect(playerDetails.ancestors).toEqual([]);

      const playerOptions = await playerCaller.worlds.listOptions({ worldId: world.id, types: ["character"] });
      expect(playerOptions[0]).toMatchObject({ id: character.id, parentId: null });

      // Мастеру детали приходят без маскирования.
      const masterDetails = await caller.worlds.getEntity({ id: character.id });
      expect(masterDetails.parent?.id).toBe(city.id);
      expect(masterDetails.ancestors.map((item) => item.id)).toEqual([territory.id, region.id, city.id]);
    } finally {
      teardownTempDb(db);
    }
  });

  it("поиск игрока не находит скрытые поля и псевдонимы, мастер — находит", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      await caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Монах", race: "Эльф", description: "Биография",
        characterProfile: { aliases: "Отшельник", hiddenFields: ["race", "description"] },
      });
      await caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Страж",
        characterProfile: { aliases: "Скрытое имя", hiddenFields: ["aliases"] },
      });

      const invite = await caller.invites.create({});
      const player = await registerUser("player", "password-123", undefined, invite.code);
      const { caller: playerCaller } = await newContext(player.cookie);
      const search = (who: typeof caller, text: string) =>
        who.worlds.listEntities({ worldId: world.id, types: ["character"], search: text, page: 1, limit: 50 });

      // Скрытые раса и описание: игрок не находит, мастер находит.
      expect((await search(playerCaller, "эльф")).total).toBe(0);
      expect((await search(caller, "эльф")).total).toBe(1);
      expect((await search(playerCaller, "биография")).total).toBe(0);
      expect((await search(caller, "биография")).total).toBe(1);
      // Открытый псевдоним ищется у обоих.
      expect((await search(playerCaller, "отшельник")).total).toBe(1);
      expect((await search(caller, "отшельник")).total).toBe(1);
      // Скрытый псевдоним — только у мастера.
      expect((await search(playerCaller, "скрытое")).total).toBe(0);
      expect((await search(caller, "скрытое")).total).toBe(1);
      // Имя ищется всегда.
      expect((await search(playerCaller, "монах")).total).toBe(1);
    } finally {
      teardownTempDb(db);
    }
  });

  it("байты скрытого портрета недоступны игроку; совместное использование их открывает", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const character = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Монах" });
      db.db.insert(mediaAssets).values({
        key: "media/hidden.png", backend: "local", uploadedBy: master.id, mime: "image/png", size: 1, createdAt: Date.now(),
      }).run();
      db.db.update(worldEntities).set({ imageKey: "media/hidden.png" }).where(eq(worldEntities.id, character.id)).run();
      replaceCharacterHiddenFields(db.db, character.id, ["imageKey"]);

      const invite = await caller.invites.create({});
      const player = await registerUser("player", "password-123", undefined, invite.code);

      // Запись видна, но поле скрыто: байты для игрока закрыты, для мастера открыты.
      expect(isMediaVisible(db.db, "media/hidden.png", player.id, false)).toBe(false);
      expect(isMediaVisible(db.db, "media/hidden.png", master.id, true)).toBe(true);
      // Поле снова открыто — байты доступны по обычным правилам записи.
      replaceCharacterHiddenFields(db.db, character.id, []);
      expect(isMediaVisible(db.db, "media/hidden.png", player.id, false)).toBe(true);
      // Совместное использование: открытая локация с тем же изображением открывает байты.
      replaceCharacterHiddenFields(db.db, character.id, ["imageKey"]);
      await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Край", imageKey: "media/hidden.png" });
      expect(isMediaVisible(db.db, "media/hidden.png", player.id, false)).toBe(true);
    } finally {
      teardownTempDb(db);
    }
  });

  it("каталог: фильтры локаций и фракций учитывают дополнительные связи и права", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({ name: "Мир", comment: "", chronologyName: "Хроника", zeroYearName: "Начало" });
      const territory = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Край" });
      const region = await caller.worlds.createEntity({ worldId: world.id, type: "region", name: "Холмы", parentId: territory.id });
      const city = await caller.worlds.createEntity({ worldId: world.id, type: "city", name: "Город", parentId: region.id });
      const otherCity = await caller.worlds.createEntity({ worldId: world.id, type: "city", name: "Посад", parentId: region.id });
      const factionA = await caller.worlds.createEntity({ worldId: world.id, type: "faction", name: "Орден" });
      const factionB = await caller.worlds.createEntity({ worldId: world.id, type: "faction", name: "Тень" });

      const first = await caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Первый", parentId: city.id,
        characterProfile: {
          locations: [{ locationId: otherCity.id, note: "", visibility: "all" }],
          factions: [{ factionId: factionA.id, role: "", former: false, visibility: "all" }],
        },
      });
      const second = await caller.worlds.createEntity({
        worldId: world.id, type: "character", name: "Второй", parentId: otherCity.id,
        characterProfile: { factions: [{ factionId: factionB.id, role: "", former: true, visibility: "master" }] },
      });
      const third = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Третий" });
      const legacy = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Ветеран", factionId: factionA.id });

      const invite = await caller.invites.create({});
      const player = await registerUser("player", "password-123", undefined, invite.code);
      const { caller: playerCaller } = await newContext(player.cookie);
      const names = (result: { items: { name: string }[] }) => result.items.map((item) => item.name).sort();
      const list = (who: typeof caller, filter: Record<string, unknown>) =>
        who.worlds.listEntities({ worldId: world.id, types: ["character"], page: 1, limit: 50, ...filter });

      // Локация: точная, по предкам и по дополнительной связи.
      expect(names(await list(caller, { characterLocationId: city.id }))).toEqual(["Первый"]);
      expect(names(await list(caller, { characterLocationId: region.id }))).toEqual(["Второй", "Первый"]);
      expect(names(await list(caller, { characterLocationId: otherCity.id }))).toEqual(["Второй", "Первый"]);
      expect(names(await list(caller, { characterLocationId: null }))).toEqual(["Ветеран", "Третий"]);

      // Фракция: бывшие и старое одиночное поле учитываются.
      expect(names(await list(caller, { characterFactionId: factionA.id }))).toEqual(["Ветеран", "Первый"]);
      expect(names(await list(caller, { characterFactionId: factionB.id }))).toEqual(["Второй"]);
      expect(names(await list(caller, { characterFactionId: null }))).toEqual(["Третий"]);
      // Игроку мастерское членство недоступно: «Второй» для него без фракции.
      expect(names(await list(playerCaller, { characterFactionId: factionB.id }))).toEqual([]);
      expect(names(await list(playerCaller, { characterFactionId: null }))).toEqual(["Второй", "Третий"]);

      // Группы: счётчики совпадают со страницами групп.
      const locationGroups = await caller.worlds.characterGroups({ worldId: world.id, groupBy: "location" });
      expect(locationGroups).toEqual([
        { id: 0, name: "Без локации", count: 2, kind: "none" },
        { id: city.id, name: "Город", count: 1, kind: "location" },
        { id: otherCity.id, name: "Посад", count: 1, kind: "location" },
      ]);
      const factionGroups = await caller.worlds.characterGroups({ worldId: world.id, groupBy: "faction" });
      expect(factionGroups).toEqual([
        { id: 0, name: "Без фракции", count: 1, kind: "none" },
        { id: factionA.id, name: "Орден", count: 2, kind: "faction" },
        { id: factionB.id, name: "Тень", count: 1, kind: "faction" },
      ]);
      const playerFactionGroups = await playerCaller.worlds.characterGroups({ worldId: world.id, groupBy: "faction" });
      expect(playerFactionGroups).toEqual([
        { id: 0, name: "Без фракции", count: 2, kind: "none" },
        { id: factionA.id, name: "Орден", count: 2, kind: "faction" },
      ]);

      // Точная выборка по id (закреплённые).
      expect(names(await list(caller, { ids: [first.id, third.id] }))).toEqual(["Первый", "Третий"]);
      expect(names(await list(caller, { ids: [second.id, legacy.id] }))).toEqual(["Ветеран", "Второй"]);
    } finally {
      teardownTempDb(db);
    }
  });
});
