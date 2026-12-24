import type { Migration } from "./types";

/**
 * Drawn AoE zones on boards (square/circle/line/cone/wall). Coordinates are
 * in grid cells and fractional: free placement is stored as-is, snapping to
 * grid intersections is a client-side aid.
 */
const migration: Migration = {
  version: "0011",
  name: "board-zones",
  sql: `
CREATE TABLE board_zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  shape TEXT NOT NULL CHECK (shape IN ('square','circle','line','cone','wall')),
  x REAL NOT NULL,
  y REAL NOT NULL,
  angle REAL NOT NULL DEFAULT 0,
  size REAL NOT NULL DEFAULT 1,
  length REAL NOT NULL DEFAULT 1,
  width REAL NOT NULL DEFAULT 0.5,
  color TEXT NOT NULL DEFAULT '#EB5A3C',
  opacity REAL NOT NULL DEFAULT 0.35,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (opacity >= 0 AND opacity <= 1),
  CHECK (size > 0 AND length > 0 AND width > 0)
);
CREATE INDEX board_zones_board_idx ON board_zones(board_id);
`,
};

export default migration;
