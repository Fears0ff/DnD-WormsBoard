import type { Migration } from "./types";

/**
 * Board grid appearance: line color and thickness, master-tunable per board.
 * Defaults match the previously hardcoded canvas values (light line 1.25px).
 */
const migration: Migration = {
  version: "0009",
  name: "board-grid-style",
  sql: `
ALTER TABLE boards ADD COLUMN grid_color TEXT NOT NULL DEFAULT '#EBF5E4';
ALTER TABLE boards ADD COLUMN grid_line_width REAL NOT NULL DEFAULT 1.25;
`,
};

export default migration;
