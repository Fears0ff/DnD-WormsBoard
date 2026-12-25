import type { Migration } from "./types";

/**
 * Short preview text on world entities: summary goes on cards, the full
 * description stays inside the entity page.
 */
const migration: Migration = {
  version: "0012",
  name: "world-entity-summary",
  sql: `
ALTER TABLE world_entities ADD COLUMN summary TEXT NOT NULL DEFAULT '';
`,
};

export default migration;
