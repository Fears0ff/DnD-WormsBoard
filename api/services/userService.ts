import { TRPCError } from "@trpc/server";
import { eq, sql } from "drizzle-orm";
import type { AppDatabase, DbHandle } from "../../db/connection";
import {
  mediaAssets,
  users,
  worldEntities,
  worlds,
  type UserRow,
} from "../../db/schema";
import type { GameRole } from "../../contracts/constants";
import {
  countMasters,
  findUserById,
  updateUserRole,
} from "../repositories/users";

/**
 * Role changes. The last-master invariant is checked inside the same
 * transaction as the update; concurrent demotions serialize on the single
 * better-sqlite3 connection, so one of them always loses.
 */
export function setGameRole(
  db: AppDatabase,
  targetUserId: number,
  gameRole: GameRole,
): UserRow {
  return db.transaction((tx) => {
    const target = findUserById(tx, targetUserId);
    if (!target) {
      throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
    }
    if (target.gameRole === gameRole) return target;
    if (
      target.gameRole === "master" &&
      gameRole === "player" &&
      countMasters(tx) <= 1
    ) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "Cannot demote the last master",
      });
    }
    const updated = updateUserRole(tx, targetUserId, gameRole);
    if (!updated) {
      throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
    }
    return updated;
  });
}

function countRows(
  db: DbHandle,
  table: typeof worlds | typeof worldEntities | typeof mediaAssets,
  cond: ReturnType<typeof eq>,
): number {
  // count(*) works regardless of the table's PK shape (media_assets has no id).
  const row = db
    .select({ n: sql<number>`count(*)` })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .from(table as any)
    .where(cond)
    .get();
  return row?.n ?? 0;
}

/**
 * Account deletion. Self-deletion is rejected (a master locks themselves out
 * too easily otherwise), and the last master can never be deleted. Content
 * with a plain NOT NULL reference (created worlds, authored wiki entries,
 * uploaded media) blocks the deletion with a CONFLICT that names the blocker,
 * so the master can clean it up first instead of silently losing authorship.
 * Everything with ON DELETE CASCADE / SET NULL (characters, notes, shares,
 * world permissions, token ownership, compendium authorship) follows the FKs.
 */
export function deleteUser(
  db: AppDatabase,
  actorId: number,
  targetUserId: number,
): UserRow {
  return db.transaction((tx) => {
    const target = findUserById(tx, targetUserId);
    if (!target) {
      throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
    }
    if (target.id === actorId) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "Cannot delete your own account",
      });
    }
    if (target.gameRole === "master" && countMasters(tx) <= 1) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "Cannot delete the last master",
      });
    }

    const worldCount = countRows(tx, worlds, eq(worlds.createdBy, targetUserId));
    const entityCount = countRows(tx, worldEntities, eq(worldEntities.authorId, targetUserId));
    const mediaCount = countRows(tx, mediaAssets, eq(mediaAssets.uploadedBy, targetUserId));
    const blockers: string[] = [];
    if (worldCount > 0) blockers.push(`${worldCount} world(s)`);
    if (entityCount > 0) blockers.push(`${entityCount} world entit(y/ies)`);
    if (mediaCount > 0) blockers.push(`${mediaCount} uploaded file(s)`);
    if (blockers.length > 0) {
      throw new TRPCError({
        code: "CONFLICT",
        message: `User still owns ${blockers.join(", ")}; remove or reassign them first`,
      });
    }

    const deleted = tx
      .delete(users)
      .where(eq(users.id, targetUserId))
      .returning()
      .get();
    if (!deleted) {
      throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
    }
    return deleted;
  });
}
