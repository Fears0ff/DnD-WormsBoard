import type { Migration } from "./types";
import m0001 from "./0001-core";
import m0002 from "./0002-game";
import m0003 from "./0003-sharing-and-visibility";
import m0004 from "./0004-campaigns";
import m0005 from "./0005-character-portraits";
import m0006 from "./0006-worlds";
import m0007 from "./0007-invites";
import m0008 from "./0008-search-and-indexes";
import m0009 from "./0009-board-grid-style";
import m0010 from "./0010-world-external-ids";
import m0011 from "./0011-board-zones";
import m0012 from "./0012-world-entity-summary";
import m0013 from "./0013-character-profiles";
import m0014 from "./0014-character-open-search";

/**
 * All migrations in apply order. Versions must be unique and monotonically
 * increasing; db/migrate.ts applies exactly the ones missing from
 * schema_migrations, each in its own transaction.
 */
export const migrations: Migration[] = [m0001, m0002, m0003, m0004, m0005, m0006, m0007, m0008, m0009, m0010, m0011, m0012, m0013, m0014];

for (let i = 1; i < migrations.length; i++) {
  if (migrations[i - 1].version >= migrations[i].version) {
    throw new Error(
      `Migrations are not strictly ordered: ${migrations[i - 1].version} !< ${migrations[i].version}`,
    );
  }
}
