import type { Migration } from "./types";

/**
 * Постоянные внешние идентификаторы записей мира: импорт Wiki обновляет
 * существующие записи вместо дублирования. NULL у записей, созданных
 * вручную; SQLite допускает множественные NULL в уникальном индексе.
 */
const migration: Migration = {
  version: "0010",
  name: "world-external-ids",
  sql: `
ALTER TABLE world_entities ADD COLUMN external_id TEXT;
CREATE UNIQUE INDEX world_entities_external_idx ON world_entities(world_id, external_id);
`,
};

export default migration;
