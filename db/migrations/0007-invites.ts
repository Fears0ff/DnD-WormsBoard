import type { Migration } from "./types";

/** Invite codes for gated registration. */
const migration: Migration = {
  version: "0007",
  name: "invites",
  sql: `
CREATE TABLE invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  created_by INTEGER NOT NULL REFERENCES users(id),
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  CONSTRAINT invites_uses_bounds CHECK (max_uses >= 1 AND uses >= 0 AND uses <= max_uses)
);
CREATE INDEX invites_created_by_idx ON invites (created_by);
`,
};

export default migration;
