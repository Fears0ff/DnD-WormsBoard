import type { Migration } from "./types";
import { compendiumNameLower, worldEntitySearchLower } from "../searchText";

/**
 * Server-side search and pagination support:
 *   - lower-cased search columns (JS Unicode case folding; SQLite lower()
 *     without ICU does not fold Cyrillic), backfilled in JS below;
 *   - indexes matching the new paged list queries and their ORDER BY.
 */
const migration: Migration = {
  version: "0008",
  name: "search-and-indexes",
  sql: `
ALTER TABLE compendium_items ADD COLUMN name_lower TEXT NOT NULL DEFAULT '';
ALTER TABLE world_entities ADD COLUMN search_lower TEXT NOT NULL DEFAULT '';

CREATE INDEX compendium_list_idx ON compendium_items (type, visibility, created_by);
CREATE INDEX world_entities_list_idx ON world_entities (world_id, type, name, id);
CREATE INDEX world_entities_world_parent_idx ON world_entities (world_id, parent_id);
CREATE INDEX world_entities_world_review_idx ON world_entities (world_id, review_status);
`,
  seed(db) {
    const compendiumRows = db
      .prepare("SELECT id, name FROM compendium_items")
      .all() as Array<{ id: number; name: string }>;
    const updateCompendium = db.prepare(
      "UPDATE compendium_items SET name_lower = ? WHERE id = ?",
    );
    for (const row of compendiumRows) {
      updateCompendium.run(compendiumNameLower(row.name), row.id);
    }

    const entityRows = db
      .prepare("SELECT id, name, description, race, role FROM world_entities")
      .all() as Array<{
      id: number;
      name: string;
      description: string;
      race: string;
      role: string;
    }>;
    const updateEntity = db.prepare(
      "UPDATE world_entities SET search_lower = ? WHERE id = ?",
    );
    for (const row of entityRows) {
      updateEntity.run(
        worldEntitySearchLower({
          name: row.name,
          description: row.description,
          race: row.race,
          role: row.role,
        }),
        row.id,
      );
    }
  },
};

export default migration;
