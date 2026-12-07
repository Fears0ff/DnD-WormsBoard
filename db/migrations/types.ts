import type BetterSqlite3 from "better-sqlite3";

/**
 * One versioned, transactionally-applied migration. SQL is embedded in the
 * bundle on purpose: the production server is a single esbuild output file,
 * so reading *.sql from disk at runtime would break once bundled.
 */
export interface Migration {
  /** Zero-padded monotonically increasing version, unique across migrations. */
  version: string;
  name: string;
  sql: string;
  /**
   * Optional JS backfill, executed by the runner inside the SAME transaction
   * right after `sql`. Needed when data must be normalized with JS semantics
   * (e.g. Unicode case folding that SQLite lower() cannot do without ICU).
   */
  seed?: (db: BetterSqlite3.Database) => void;
}
