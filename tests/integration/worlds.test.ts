import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { appRouter } from "../../api/router";
import { unzip } from "../../api/services/zipReader";
import {
  expectTrpcError,
  newContext,
  registerUser,
  teardownTempDb,
  useTempDb,
  type TestDb,
} from "./helpers";

let testDb: TestDb;

beforeEach(() => {
  testDb = useTempDb();
});

afterEach(() => {
  teardownTempDb(testDb);
});

type Caller = ReturnType<(typeof appRouter)["createCaller"]>;

async function masterCaller(login = "master"): Promise<{ caller: Caller; id: number }> {
  const master = await registerUser(login);
  return { caller: (await newContext(master.cookie)).caller, id: master.id };
}

/** Регистрация игрока по инвайту мастера. */
async function playerCaller(master: Caller, login: string): Promise<{ caller: Caller; id: number }> {
  const invite = await master.invites.create({});
  const player = await registerUser(login, "password-123", undefined, invite.code);
  return { caller: (await newContext(player.cookie)).caller, id: player.id };
}

async function createWorld(caller: Caller, name = "Тестовый мир") {
  return caller.worlds.create({
    name,
    comment: "",
    chronologyName: "Хроника",
    zeroYearName: "Нулевой год",
  });
}

async function listAll(caller: Caller, worldId: number) {
  const items = [];
  let page = 1;
  for (;;) {
    const result = await caller.worlds.listEntities({ worldId, page, limit: 200 });
    items.push(...result.items);
    if (page * result.limit >= result.total) return { items, total: result.total };
    page += 1;
  }
}

describe("bundled world wiki", () => {
  it("creates and fills the primary world automatically", async () => {
    const { caller } = await masterCaller("auto-master");

    const world = await caller.worlds.initialize();
    const firstPage = await caller.worlds.listEntities({ worldId: world.id, limit: 200 });

    expect(world.name).toBe("Прайм");
    expect(world.isPrimary).toBe(true);
    expect(firstPage.total).toBe(492);
    expect(firstPage.items).toHaveLength(200);
    expect((await caller.worlds.initialize()).id).toBe(world.id);
    expect((await caller.worlds.listEntities({ worldId: world.id, limit: 1 })).total).toBe(492);
  }, 30_000);

  it("imports every supplied record and image into an empty world", async () => {
    const { caller } = await masterCaller();
    const world = await createWorld(caller, "Прайм");
    const wikiRoot = path.resolve("public/wiki");
    const manifest = JSON.parse(fs.readFileSync(path.join(wikiRoot, "manifest.json"), "utf8")) as { images: string[] };
    const input = {
      worldId: world.id,
      dataJs: fs.readFileSync(path.join(wikiRoot, "data.js"), "utf8"),
      imagePathsJs: fs.readFileSync(path.join(wikiRoot, "imagePaths.js"), "utf8"),
      images: manifest.images.map((name) => ({
        path: `images/${name}`,
        dataBase64: fs.readFileSync(path.join(wikiRoot, name)).toString("base64"),
      })),
    };

    const result = await caller.worlds.importWiki(input);
    const importedCount = Object.values(result.imported).reduce((sum, count) => sum + count, 0);
    expect(importedCount).toBe(492);
    expect(Object.values(result.updated).reduce((sum, count) => sum + count, 0)).toBe(0);
    expect(result.attachedImages).toBe(3);
    expect(result.skippedImages).toEqual([]);

    const { items, total } = await listAll(caller, world.id);
    expect(total).toBe(importedCount);
    expect(items.filter((entity) => entity.mapKeys.length > 0)).toHaveLength(2);

    // Повторный импорт обновляет записи по внешним id, не дублируя их.
    const again = await caller.worlds.importWiki(input);
    expect(Object.values(again.updated).reduce((sum, count) => sum + count, 0)).toBe(492);
    expect(Object.values(again.imported).reduce((sum, count) => sum + count, 0)).toBe(0);
    expect((await listAll(caller, world.id)).total).toBe(492);
  }, 30_000);

  it("updates same-named records instead of duplicating them", async () => {
    const { caller } = await masterCaller();
    const world = await createWorld(caller, "Прайм");
    await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Азель" });

    const dataJs = `window.WIKI_DATA = ${JSON.stringify({
      territories: [{ id: "t1", name: "Азель", description: "Обновлённое описание" }],
      regions: [], cities: [], places: [], characters: [], factions: [], events: [],
    })};`;
    const imagePathsJs = "window.IMAGE_PATHS = {};";

    const result = await caller.worlds.importWiki({ worldId: world.id, dataJs, imagePathsJs, images: [] });
    expect(result.imported.territories).toBe(0);
    expect(result.updated.territories).toBe(1);

    const { items, total } = await listAll(caller, world.id);
    expect(total).toBe(1);
    // Запись обновлена по имени и получила внешний id для будущих импортов.
    expect(items[0].description).toBe("Обновлённое описание");
    expect(items[0].externalId).toBe("t1");
  });

  it("imports data and images from a ZIP archive", async () => {
    const { caller } = await masterCaller();
    const world = await createWorld(caller, "Прайм");
    // Валидный 1×1 PNG: validateImageBytes проверяет содержимое.
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const dataJs = `window.WIKI_DATA = ${JSON.stringify({
      territories: [{ id: "t1", name: "Азель" }],
      regions: [], cities: [], places: [], characters: [], factions: [], events: [],
    })};`;
    const imagePathsJs = `window.IMAGE_PATHS = { "territory": { "t1": "images/pic.png" } };`;

    const archive = buildStoreZip({
      "data.js": Buffer.from(dataJs, "utf8"),
      "imagePaths.js": Buffer.from(imagePathsJs, "utf8"),
      "images/pic.png": Buffer.from(pngBase64, "base64"),
    });
    const result = await caller.worlds.importWiki({
      worldId: world.id, images: [], archiveBase64: archive.toString("base64"),
    });

    expect(result.imported.territories).toBe(1);
    expect(result.attachedImages).toBe(1);
    const { items } = await listAll(caller, world.id);
    expect(items[0].imageKey).not.toBeNull();
  });

  it("exports the world as a re-importable ZIP archive", async () => {
    const { caller } = await masterCaller();
    const world = await createWorld(caller, "Прайм");
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const dataJs = `window.WIKI_DATA = ${JSON.stringify({
      territories: [{ id: "t1", name: "Азель" }],
      regions: [{ id: "r1", name: "Долина", territoryId: "t1" }],
      cities: [], places: [], characters: [], factions: [], events: [],
    })};`;
    const imagePathsJs = `window.IMAGE_PATHS = { "territory": { "t1": "images/pic.png" } };`;
    const sourceArchive = buildStoreZip({
      "data.js": Buffer.from(dataJs, "utf8"),
      "imagePaths.js": Buffer.from(imagePathsJs, "utf8"),
      "images/pic.png": Buffer.from(pngBase64, "base64"),
    });
    await caller.worlds.importWiki({
      worldId: world.id, images: [], archiveBase64: sourceArchive.toString("base64"),
    });
    // Ручная запись без внешнего id — при экспорте получит сгенерированный.
    await caller.worlds.createEntity({ worldId: world.id, type: "faction", name: "Клан" });

    const result = await caller.worlds.exportWiki({ worldId: world.id });
    expect(result.entities).toBe(3);
    expect(result.images).toBe(1);
    expect(result.skippedImages).toBe(0);
    expect(result.fileName).toBe("wiki-Прайм.zip");

    const entries = unzip(Buffer.from(result.archiveBase64, "base64"));
    const names = entries.map((entry) => entry.name);
    expect(names).toContain("data.js");
    expect(names).toContain("imagePaths.js");
    expect(names.some((name) => name.startsWith("images/") && name.endsWith(".png"))).toBe(true);
    const exportedData = entries.find((entry) => entry.name === "data.js")?.data.toString("utf8") ?? "";
    expect(exportedData).toContain("Клан");

    // Внешний id дозаполнен ручной записи.
    const { items } = await listAll(caller, world.id);
    expect(items.find((entity) => entity.name === "Клан")?.externalId).toMatch(/^w\d+-e\d+$/);

    // Круговой импорт архива в новый мир: всё импортируется заново.
    const copy = await createWorld(caller, "Копия");
    const roundTrip = await caller.worlds.importWiki({
      worldId: copy.id, images: [], archiveBase64: result.archiveBase64,
    });
    expect(Object.values(roundTrip.imported).reduce((sum, count) => sum + count, 0)).toBe(3);
    expect(roundTrip.attachedImages).toBe(1);

    // Реимпорт в исходный мир: записи обновляются по внешним id, дубликатов нет.
    const again = await caller.worlds.importWiki({
      worldId: world.id, images: [], archiveBase64: result.archiveBase64,
    });
    expect(Object.values(again.updated).reduce((sum, count) => sum + count, 0)).toBe(3);
    expect(Object.values(again.imported).reduce((sum, count) => sum + count, 0)).toBe(0);
    expect((await listAll(caller, world.id)).total).toBe(3);
  });

  it("round-trips character profiles through the wiki archive", async () => {
    const { caller } = await masterCaller();
    const world = await createWorld(caller, "Прайм");
    const territory = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Край" });
    const region = await caller.worlds.createEntity({ worldId: world.id, type: "region", name: "Холмы", parentId: territory.id });
    const city = await caller.worlds.createEntity({ worldId: world.id, type: "city", name: "Город", parentId: region.id });
    const faction = await caller.worlds.createEntity({ worldId: world.id, type: "faction", name: "Орден" });
    const event = await caller.worlds.createEntity({ worldId: world.id, type: "event", name: "Битва" });
    await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Союзник" });
    const character = await caller.worlds.createEntity({
      worldId: world.id, type: "character", name: "Монах", parentId: city.id,
    });
    const allyList = await caller.worlds.listEntities({ worldId: world.id, types: ["character"], search: "Союзник", page: 1, limit: 10 });
    await caller.worlds.updateEntity({
      id: character.id, expectedVersion: 1,
      characterProfile: {
        aliases: "Отшельник", gender: "Мужской", age: "Около 40 лет",
        appearance: "Сутулся", personality: "Молчалив", masterNotes: "Тайна",
        hiddenFields: ["age"],
        locations: [{ locationId: region.id, note: "Бывает", visibility: "master" }],
        factions: [{ factionId: faction.id, role: "Адепт", former: true, visibility: "all" }],
        events: [{ eventId: event.id, note: "Участвовал", visibility: "all" }],
        relationships: [{ characterId: allyList.items[0].id, label: "Друг", reverseLabel: "Подруга", visibility: "all" }],
      },
    });

    const exported = await caller.worlds.exportWiki({ worldId: world.id });
    const copy = await createWorld(caller, "Копия");
    const imported = await caller.worlds.importWiki({
      worldId: copy.id, images: [], archiveBase64: exported.archiveBase64,
    });
    expect(imported.imported.characters).toBe(2);

    // Карточка в копии мира собралась из внешних id ссылок.
    const copyList = await caller.worlds.listEntities({ worldId: copy.id, types: ["character"], search: "Монах", page: 1, limit: 10 });
    const card = (await caller.worlds.getEntity({ id: copyList.items[0].id })).characterProfile!;
    expect(card.aliases).toBe("Отшельник");
    expect(card.masterNotes).toBe("Тайна");
    expect(card.hiddenFields).toEqual(["age"]);
    expect(card.locations[0]).toMatchObject({ name: "Холмы", note: "Бывает", visibility: "master" });
    expect(card.factions[0]).toMatchObject({ name: "Орден", role: "Адепт", former: true });
    expect(card.events[0]).toMatchObject({ name: "Битва", note: "Участвовал" });
    expect(card.relationships[0]).toMatchObject({ name: "Союзник", label: "Друг", reverseLabel: "Подруга" });
    // Пара видна с обеих сторон.
    const allyCopyList = await caller.worlds.listEntities({ worldId: copy.id, types: ["character"], search: "Союзник", page: 1, limit: 10 });
    const allyCard = (await caller.worlds.getEntity({ id: allyCopyList.items[0].id })).characterProfile!;
    expect(allyCard.relationships[0]).toMatchObject({ name: "Монах", label: "Подруга", reverseLabel: "Друг" });

    // Реимпорт в исходный мир: обновление без дубликатов и дублей связей.
    const again = await caller.worlds.importWiki({
      worldId: world.id, images: [], archiveBase64: exported.archiveBase64,
    });
    expect(again.updated.characters).toBe(2);
    expect(again.imported.characters).toBe(0);
    const originCard = (await caller.worlds.getEntity({ id: character.id })).characterProfile!;
    expect(originCard.aliases).toBe("Отшельник");
    expect(originCard.relationships).toHaveLength(1);

    // Чужая версия карточки отклоняется.
    const dataJs = `window.WIKI_DATA = ${JSON.stringify({
      territories: [], regions: [], cities: [], places: [], factions: [], events: [],
      characters: [{ id: "c1", name: "Новый", characterProfileVersion: 2, characterProfile: { aliases: "X" } }],
    })};`;
    await expectTrpcError(caller.worlds.importWiki({
      worldId: copy.id, dataJs, imagePathsJs: "window.IMAGE_PATHS = {};", images: [],
    }), "BAD_REQUEST");
  });
});

/** Минимальный ZIP (метод store) для тестов распаковки архива импорта. */
function buildStoreZip(entries: Record<string, Buffer>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const count = Object.keys(entries).length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

describe("world entity paging", () => {
  it("paginates with SQL totals and a stable name+id ordering", async () => {
    const { caller } = await masterCaller();
    const world = await createWorld(caller);
    await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Ббб" });
    await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Ааа" });
    const firstTwin = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Ввв" });
    const secondTwin = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Ввв" });
    await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Ггг" });

    const page1 = await caller.worlds.listEntities({ worldId: world.id, type: "territory", page: 1, limit: 2 });
    expect(page1.total).toBe(5);
    expect(page1.page).toBe(1);
    expect(page1.items.map((entity) => entity.name)).toEqual(["Ааа", "Ббб"]);
    const page2 = await caller.worlds.listEntities({ worldId: world.id, type: "territory", page: 2, limit: 2 });
    // Одинаковые имена различает id — стабильная сортировка.
    expect(page2.items.map((entity) => entity.id)).toEqual([firstTwin.id, secondTwin.id]);
    const page3 = await caller.worlds.listEntities({ worldId: world.id, type: "territory", page: 3, limit: 2 });
    expect(page3.items.map((entity) => entity.name)).toEqual(["Ггг"]);
  });

  it("filters by parent, faction, review status and ancestor location", async () => {
    const { caller } = await masterCaller();
    const world = await createWorld(caller);
    const territory = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Территория" });
    const region = await caller.worlds.createEntity({ worldId: world.id, type: "region", name: "Регион", parentId: territory.id });
    const city = await caller.worlds.createEntity({ worldId: world.id, type: "city", name: "Город", parentId: region.id });
    const faction = await caller.worlds.createEntity({ worldId: world.id, type: "faction", name: "Фракция" });
    const inCity = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Житель", parentId: city.id, factionId: faction.id });
    await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Отшельник" });

    const children = await caller.worlds.listEntities({ worldId: world.id, parentId: city.id });
    expect(children.items.map((entity) => entity.id)).toEqual([inCity.id]);

    const noParent = await caller.worlds.listEntities({ worldId: world.id, type: "character", parentId: null });
    expect(noParent.items.map((entity) => entity.name)).toEqual(["Отшельник"]);

    const byFaction = await caller.worlds.listEntities({ worldId: world.id, factionId: faction.id });
    expect(byFaction.items.map((entity) => entity.id)).toEqual([inCity.id]);
    const noFaction = await caller.worlds.listEntities({ worldId: world.id, type: "character", factionId: null });
    expect(noFaction.items.map((entity) => entity.name)).toEqual(["Отшельник"]);

    // Фильтр по локации-предку: персонаж в городе находится и по региону, и по территории.
    for (const ancestorId of [city.id, region.id, territory.id]) {
      const inBranch = await caller.worlds.listEntities({ worldId: world.id, type: "character", locationId: ancestorId });
      expect(inBranch.items.map((entity) => entity.id)).toEqual([inCity.id]);
    }

    const player = await playerCaller(caller, "author");
    const draft = await player.caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Кандидат" });
    await player.caller.worlds.submitReview({ id: draft.id });
    const inReview = await caller.worlds.listEntities({ worldId: world.id, reviewStatus: "review" });
    expect(inReview.total).toBe(1);
    expect(inReview.items[0]?.id).toBe(draft.id);
  });

  it("sorts the timeline by era and year on the server", async () => {
    const { caller } = await masterCaller();
    const world = await createWorld(caller);
    await caller.worlds.createEntity({ worldId: world.id, type: "event", name: "Позднее", year: "100", era: "after" });
    await caller.worlds.createEntity({ worldId: world.id, type: "event", name: "Древнее", year: "300", era: "before" });
    await caller.worlds.createEntity({ worldId: world.id, type: "event", name: "Раннее", year: "5", era: "after" });
    await caller.worlds.createEntity({ worldId: world.id, type: "event", name: "Позднее древнее", year: "50", era: "before" });

    const timeline = await caller.worlds.listEntities({ worldId: world.id, type: "event", sort: "date" });
    expect(timeline.items.map((entity) => entity.name)).toEqual([
      "Древнее", "Позднее древнее", "Раннее", "Позднее",
    ]);
  });

  it("searches Cyrillic names, descriptions, races and roles case-insensitively", async () => {
    const { caller } = await masterCaller();
    const world = await createWorld(caller);
    await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Проклятый Лес", description: "Тёмная чаща" });
    await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Ёлла", race: "Лесной эльф", role: "Следопыт" });

    // Подстрока ищется по названию, описанию, расе и роли одновременно.
    const both = await caller.worlds.listEntities({ worldId: world.id, search: "лЕс" });
    expect(both.items.map((entity) => entity.name).sort()).toEqual(["Ёлла", "Проклятый Лес"]);
    for (const query of ["ПРОКЛЯТЫЙ", "тёмная", "ЧАЩА"]) {
      const found = await caller.worlds.listEntities({ worldId: world.id, search: query });
      expect(found.items.map((entity) => entity.name)).toEqual(["Проклятый Лес"]);
    }
    for (const query of ["ёлла", "ЭЛЬФ", "следопыт"]) {
      const found = await caller.worlds.listEntities({ worldId: world.id, search: query });
      expect(found.items.map((entity) => entity.name)).toEqual(["Ёлла"]);
    }
    // Поиск после переименования тоже актуален (search_lower на UPDATE).
    const territory = (await caller.worlds.listEntities({ worldId: world.id, search: "проклятый" })).items[0]!;
    await caller.worlds.updateEntity({ id: territory.id, expectedVersion: territory.version, name: "Светлая Роща" });
    expect((await caller.worlds.listEntities({ worldId: world.id, search: "РОЩА" })).items.map((entity) => entity.id))
      .toEqual([territory.id]);
    expect((await caller.worlds.listEntities({ worldId: world.id, search: "проклятый" })).items).toEqual([]);
  });
});

describe("world visibility and permissions", () => {
  it("applies player visibility: shared published plus own drafts, never master-only", async () => {
    const { caller: master } = await masterCaller();
    const world = await createWorld(master);
    await master.worlds.createEntity({ worldId: world.id, type: "territory", name: "Общая", visibility: "all" });
    const masterOnly = await master.worlds.createEntity({ worldId: world.id, type: "territory", name: "Только мастеру", visibility: "master" });

    const player = await playerCaller(master, "player");
    const ownDraft = await player.caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Мой черновик" });

    const playerList = await player.caller.worlds.listEntities({ worldId: world.id });
    expect(playerList.items.map((entity) => entity.name).sort()).toEqual(["Мой черновик", "Общая"]);
    expect(playerList.total).toBe(2);

    const masterList = await master.worlds.listEntities({ worldId: world.id });
    expect(masterList.total).toBe(3);

    // Master-only записи не отдаются игроку даже по id.
    await expectTrpcError(player.caller.worlds.getEntity({ id: masterOnly.id }), "NOT_FOUND");
    const details = await player.caller.worlds.getEntity({ id: ownDraft.id });
    expect(details.entity.id).toBe(ownDraft.id);
  });

  it("hides inaccessible parents, factions and event participants from DTOs", async () => {
    const { caller: master } = await masterCaller();
    const world = await createWorld(master);
    const secretFaction = await master.worlds.createEntity({ worldId: world.id, type: "faction", name: "Тайный орден", visibility: "master" });
    const land = await master.worlds.createEntity({ worldId: world.id, type: "territory", name: "Земля" });
    const area = await master.worlds.createEntity({ worldId: world.id, type: "region", name: "Область", parentId: land.id });
    const secretCity = await master.worlds.createEntity({ worldId: world.id, type: "city", name: "Скрытый город", parentId: area.id, visibility: "master" });
    const secretHero = await master.worlds.createEntity({ worldId: world.id, type: "character", name: "Скрытый герой", visibility: "master" });
    const publicHero = await master.worlds.createEntity({
      worldId: world.id, type: "character", name: "Агент", factionId: secretFaction.id,
    });
    const event = await master.worlds.createEntity({
      worldId: world.id, type: "event", name: "Встреча", characterIds: [publicHero.id, secretHero.id],
    });
    const childOfSecret = await master.worlds.createEntity({ worldId: world.id, type: "character", name: "Житель", parentId: secretCity.id });

    const player = await playerCaller(master, "player");
    const list = await player.caller.worlds.listEntities({ worldId: world.id });
    const dto = (id: number) => list.items.find((entity) => entity.id === id)!;
    expect(dto(publicHero.id).factionId).toBeNull();
    expect(dto(childOfSecret.id).parentId).toBeNull();
    expect(dto(event.id).characterIds).toEqual([publicHero.id]);

    // Невидимый предок обрывает цепочку хлебных крошек.
    const childDetails = await player.caller.worlds.getEntity({ id: childOfSecret.id });
    expect(childDetails.parent).toBeNull();
    expect(childDetails.ancestors).toEqual([]);

    // Мастер видит связи полностью.
    const masterList = await master.worlds.listEntities({ worldId: world.id });
    const masterDto = (id: number) => masterList.items.find((entity) => entity.id === id)!;
    expect(masterDto(publicHero.id).factionId).toBe(secretFaction.id);
    expect(masterDto(event.id).characterIds.sort()).toEqual([publicHero.id, secretHero.id].sort());
  });

  it("returns entity details with related records filtered by visibility", async () => {
    const { caller: master } = await masterCaller();
    const world = await createWorld(master);
    const territory = await master.worlds.createEntity({ worldId: world.id, type: "territory", name: "Земля" });
    const region = await master.worlds.createEntity({ worldId: world.id, type: "region", name: "Край", parentId: territory.id });
    await master.worlds.createEntity({ worldId: world.id, type: "region", name: "Тайный край", parentId: territory.id, visibility: "master" });
    const city = await master.worlds.createEntity({ worldId: world.id, type: "city", name: "Город", parentId: region.id });
    const hero = await master.worlds.createEntity({ worldId: world.id, type: "character", name: "Герой", parentId: city.id });
    const event = await master.worlds.createEntity({ worldId: world.id, type: "event", name: "Битва", parentId: city.id, characterIds: [hero.id] });

    const player = await playerCaller(master, "player");

    const territoryDetails = await player.caller.worlds.getEntity({ id: territory.id });
    // Скрытая дочерняя локация не попадает в связанные записи игрока.
    expect(territoryDetails.related.map((entity) => entity.name)).toEqual(["Край"]);

    const heroDetails = await player.caller.worlds.getEntity({ id: hero.id });
    expect(heroDetails.parent?.name).toBe("Город");
    // Хлебные крошки: цепочка предков от корня до ближайшего родителя.
    expect(heroDetails.ancestors.map((entity) => entity.name)).toEqual(["Земля", "Край", "Город"]);
    expect(heroDetails.related.map((entity) => entity.id)).toEqual([event.id]);

    const eventDetails = await player.caller.worlds.getEntity({ id: event.id });
    expect(eventDetails.entity.characterIds).toEqual([hero.id]);
    // У события нет дочерних записей: связанных сущностей нет, участники — в characterIds.
    expect(eventDetails.related).toEqual([]);

    const masterDetails = await master.worlds.getEntity({ id: territory.id });
    expect(masterDetails.related.map((entity) => entity.name).sort()).toEqual(["Край", "Тайный край"]);
  });

  it("counts review items with SQL in world meta and the world list", async () => {
    const { caller: master } = await masterCaller();
    const world = await createWorld(master);
    const player = await playerCaller(master, "player");
    const draft = await player.caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Кандидат" });

    expect((await master.worlds.getMeta({ id: world.id })).world.reviewCount).toBe(0);
    await player.caller.worlds.submitReview({ id: draft.id });

    expect((await master.worlds.getMeta({ id: world.id })).world.reviewCount).toBe(1);
    const listed = await master.worlds.list();
    expect(listed.find((item) => item.id === world.id)?.reviewCount).toBe(1);
    // Игроку счётчик ревью не раскрывается.
    expect((await player.caller.worlds.getMeta({ id: world.id })).world.reviewCount).toBe(0);
    expect((await player.caller.worlds.list()).find((item) => item.id === world.id)?.reviewCount).toBe(0);
    expect((await player.caller.worlds.getMeta({ id: world.id })).permissions).toEqual([]);
  });

  it("inherits branch permissions for edits and keeps drafts private until review", async () => {
    const { caller: master, id: masterId } = await masterCaller();
    const world = await createWorld(master);
    const territory = await master.worlds.createEntity({ worldId: world.id, type: "territory", name: "Земля" });
    const region = await master.worlds.createEntity({ worldId: world.id, type: "region", name: "Край", parentId: territory.id });
    const outsider = await playerCaller(master, "outsider");
    const editor = await playerCaller(master, "editor");

    // Без прав редактирование общей записи запрещено.
    await expectTrpcError(
      outsider.caller.worlds.updateEntity({ id: region.id, expectedVersion: region.version, name: "Переименовано" }),
      "FORBIDDEN",
    );

    // Право на территорию наследуется регионом.
    await master.worlds.setPermission({
      worldId: world.id, entityId: territory.id, userId: editor.id, canAdd: true, canEdit: true,
    });
    const updated = await editor.caller.worlds.updateEntity({ id: region.id, expectedVersion: region.version, name: "Новый край" });
    expect(updated.reviewStatus).toBe("draft");
    expect(updated.draftOfId).toBe(region.id);
    expect(updated.canEdit).toBe(true);

    // Черновик виден автору и мастеру, но не другому игроку.
    expect((await editor.caller.worlds.listEntities({ worldId: world.id, search: "Новый край" })).total).toBe(1);
    expect((await outsider.caller.worlds.listEntities({ worldId: world.id, search: "Новый край" })).total).toBe(0);
    expect((await master.worlds.listEntities({ worldId: world.id, search: "Новый край" })).total).toBe(1);

    // Ревью и публикация: после утверждения правка попадает в общую запись.
    await editor.caller.worlds.submitReview({ id: updated.id });
    await master.worlds.approve({ id: updated.id, visibility: "all" });
    const regionDetails = await outsider.caller.worlds.getEntity({ id: region.id });
    expect(regionDetails.entity.name).toBe("Новый край");
    expect(regionDetails.entity.authorId).toBe(masterId);
  });
});

describe("Обратные связи в энциклопедии", () => {
  it("учитывает бывших участников, старые записи, приватность и страницы без дублей", async () => {
    const { caller } = await masterCaller();
    const player = await playerCaller(caller, "reader");
    const { id: worldId } = await createWorld(caller);
    const faction = await caller.worlds.createEntity({ worldId, type: "faction", name: "Орден" });
    const another = await caller.worlds.createEntity({ worldId, type: "faction", name: "Гильдия" });
    const member = await caller.worlds.createEntity({
      worldId, type: "character", name: "Бард", factionId: faction.id,
    });
    await caller.worlds.updateEntity({
      id: member.id, expectedVersion: 1, characterProfile: { factions: [
        { factionId: faction.id, role: "Глашатай", former: true, visibility: "all" },
        { factionId: another.id, role: "Старшина", former: false, visibility: "all" },
      ] },
    });
    await caller.worlds.createEntity({ worldId, type: "character", name: "Воин", factionId: faction.id });
    await caller.worlds.createEntity({
      worldId, type: "character", name: "Маг", factionId: faction.id, visibility: "master",
    });
    const spy = await caller.worlds.createEntity({
      worldId, type: "character", name: "Агент", factionId: faction.id,
    });
    await caller.worlds.updateEntity({
      id: spy.id, expectedVersion: 1, characterProfile: { factions: [
        { factionId: faction.id, role: "Тайный советник", former: false, visibility: "master" },
      ] },
    });
    const full = await caller.worlds.linkedCharacters({ id: faction.id });
    expect(full.total).toBe(4);
    expect(full.items.find((item) => item.id === spy.id)?.links[0].privateLink).toBe(true);
    const first = await player.caller.worlds.linkedCharacters({ id: faction.id, limit: 1 });
    expect(first.total).toBe(2);
    expect(first.items).toMatchObject([{ name: "Бард", links: [{ label: "Ранее — Глашатай" }] }]);
    const second = await player.caller.worlds.linkedCharacters({ id: faction.id, page: 2, limit: 1 });
    expect(second.items.map((item) => item.name)).toEqual(["Воин"]);
    expect((await player.caller.worlds.linkedCharacters({ id: another.id })).items[0].links[0].label).toBe("Старшина");
    const secret = await caller.worlds.createEntity({ worldId, type: "faction", name: "Тень", visibility: "master" });
    await expectTrpcError(player.caller.worlds.linkedCharacters({ id: secret.id }), "NOT_FOUND");
    await expectTrpcError(caller.worlds.linkedCharacters({ id: spy.id }), "NOT_FOUND");
  });

  it("выводит прямые связи места и не раскрывает закрытые примечания или скрытую основную локацию", async () => {
    const { caller } = await masterCaller();
    const { caller: reader } = await playerCaller(caller, "reader");
    const { id: worldId } = await createWorld(caller);
    const land = await caller.worlds.createEntity({ worldId, type: "territory", name: "Север" });
    const region = await caller.worlds.createEntity({ worldId, type: "region", name: "Край", parentId: land.id });
    const city = await caller.worlds.createEntity({ worldId, type: "city", name: "Порт", parentId: region.id });
    const place = await caller.worlds.createEntity({ worldId, type: "place", name: "Трактир", parentId: city.id });
    const owner = await caller.worlds.createEntity({ worldId, type: "character", name: "Хозяин", parentId: place.id });
    await caller.worlds.updateEntity({
      id: owner.id, expectedVersion: 1, characterProfile: { locations: [
        { locationId: place.id, note: "Скрывает беглецов", visibility: "master" },
        { locationId: region.id, note: "Родной край", visibility: "all" },
      ] },
    });
    const visitor = await caller.worlds.createEntity({ worldId, type: "character", name: "Гость", parentId: city.id });
    await caller.worlds.updateEntity({
      id: visitor.id, expectedVersion: 1, characterProfile: { hiddenFields: ["parentId"], locations: [
        { locationId: place.id, note: "Постоялец", visibility: "all" },
        { locationId: land.id, note: "Укрытие", visibility: "master" },
      ] },
    });
    const visible = await reader.worlds.linkedCharacters({ id: place.id });
    expect(visible.total).toBe(2);
    expect(visible.items).toMatchObject([
      { name: "Гость", links: [{ label: "Постоялец" }] },
      { name: "Хозяин", links: [{ label: "Основная локация" }] },
    ]);
    const privatePage = await caller.worlds.linkedCharacters({ id: place.id });
    expect(privatePage.total).toBe(2);
    expect(privatePage.items[1].links[1]).toEqual({ label: "Скрывает беглецов", privateLink: true });
    expect((await reader.worlds.linkedCharacters({ id: city.id })).total).toBe(0);
    expect((await caller.worlds.linkedCharacters({ id: city.id })).total).toBe(1);
    expect((await reader.worlds.linkedCharacters({ id: land.id })).total).toBe(0);
    expect((await reader.worlds.linkedCharacters({ id: region.id })).total).toBe(1);
    expect((await reader.worlds.getEntity({ id: city.id })).related.map((item) => item.id)).toEqual([place.id]);
  });
});
