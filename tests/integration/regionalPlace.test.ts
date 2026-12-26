import { describe, expect, it } from "vitest";
import { newContext, registerUser, teardownTempDb, useTempDb } from "./helpers";

describe("regional place", () => {
  it("создаёт место в регионе без города и находит его персонажа по локации региона", async () => {
    const db = useTempDb();
    try {
      const master = await registerUser("master");
      const { caller } = await newContext(master.cookie);
      const world = await caller.worlds.create({
        name: "Мир",
        comment: "",
        chronologyName: "Хроника",
        zeroYearName: "Начало",
      });
      const territory = await caller.worlds.createEntity({ worldId: world.id, type: "territory", name: "Край" });
      const region = await caller.worlds.createEntity({ worldId: world.id, type: "region", name: "Холмы", parentId: territory.id });
      const place = await caller.worlds.createEntity({ worldId: world.id, type: "place", name: "Монастырь", parentId: region.id });
      const character = await caller.worlds.createEntity({ worldId: world.id, type: "character", name: "Монах", parentId: place.id });

      const result = await caller.worlds.listEntities({ worldId: world.id, type: "character", locationId: region.id, page: 1, limit: 10 });
      expect(result.items.map((entity) => entity.id)).toEqual([character.id]);
    } finally {
      teardownTempDb(db);
    }
  });
});
