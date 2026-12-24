import { randomInt } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import type { DbHandle } from "../../db/connection";
import { invites, users, type InviteRow } from "../../db/schema";
import type { InviteDto } from "../../contracts/invites";

type Db = DbHandle;

// Unambiguous alphabet: no 0/O, 1/I/L.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Generates a human-dictable code like "K7F2-Q9MX". */
export function generateInviteCode(): string {
  const part = () =>
    Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
  return `${part()}-${part()}`;
}

export function toInviteDto(row: InviteRow, createdByName: string): InviteDto {
  return {
    id: row.id,
    code: row.code,
    createdBy: row.createdBy,
    createdByName,
    maxUses: row.maxUses,
    uses: row.uses,
    revoked: row.revoked,
    expiresAt: row.expiresAt == null ? null : new Date(row.expiresAt).toISOString(),
    createdAt: new Date(row.createdAt).toISOString(),
    lastUsedAt: row.lastUsedAt == null ? null : new Date(row.lastUsedAt).toISOString(),
  };
}

export function insertInvite(
  db: Db,
  values: { code: string; createdBy: number; maxUses: number; expiresAt: number | null },
): InviteRow {
  return db
    .insert(invites)
    .values({ ...values, createdAt: Date.now() })
    .returning()
    .get();
}

export function findInviteByCode(db: Db, code: string): InviteRow | undefined {
  return db.select().from(invites).where(eq(invites.code, code)).get();
}

export function findInviteById(db: Db, id: number): InviteRow | undefined {
  return db.select().from(invites).where(eq(invites.id, id)).get();
}

export function deleteInvite(db: Db, id: number): InviteRow | undefined {
  return db.delete(invites).where(eq(invites.id, id)).returning().get();
}

/** Newest first; createdByName resolved via join. */
export function listInvites(db: Db): InviteDto[] {
  const rows = db
    .select({ invite: invites, createdByName: users.displayName })
    .from(invites)
    .innerJoin(users, eq(invites.createdBy, users.id))
    .orderBy(desc(invites.id))
    .all();
  return rows.map((r) => toInviteDto(r.invite, r.createdByName));
}

export function revokeInvite(db: Db, id: number): InviteRow | undefined {
  return db
    .update(invites)
    .set({ revoked: true })
    .where(eq(invites.id, id))
    .returning()
    .get();
}

/**
 * Atomically consumes one use of a valid code: the conditional UPDATE acts as
 * the check-and-increment in a single statement, so concurrent registrations
 * cannot overrun maxUses. Returns the consumed invite, or undefined when the
 * code is unknown, revoked, expired or exhausted.
 */
export function consumeInvite(db: Db, code: string): InviteRow | undefined {
  const now = Date.now();
  return db
    .update(invites)
    .set({
      uses: sql`${invites.uses} + 1`,
      lastUsedAt: now,
      // Исчерпанный код отзывается автоматически тем же атомарным UPDATE.
      revoked: sql`CASE WHEN ${invites.uses} + 1 >= ${invites.maxUses} THEN 1 ELSE ${invites.revoked} END`,
    })
    .where(
      and(
        eq(invites.code, code),
        eq(invites.revoked, false),
        sql`${invites.uses} < ${invites.maxUses}`,
        sql`(${invites.expiresAt} IS NULL OR ${invites.expiresAt} > ${now})`,
      ),
    )
    .returning()
    .get();
}
