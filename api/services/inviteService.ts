import { TRPCError } from "@trpc/server";
import type { AppDatabase } from "../../db/connection";
import type { InviteRow } from "../../db/schema";
import type { InviteCreateInput, InviteDto } from "../../contracts/invites";
import { findUserById } from "../repositories/users";
import {
  deleteInvite,
  findInviteById,
  generateInviteCode,
  insertInvite,
  revokeInvite as repoRevokeInvite,
  toInviteDto,
} from "../repositories/invites";

/**
 * Invite lifecycle. Code uniqueness is enforced by the UNIQUE column; the
 * retry loop below handles the (astronomically unlikely) collision by simply
 * generating a fresh code inside the same call.
 */
export function createInvite(
  db: AppDatabase,
  createdBy: number,
  input?: InviteCreateInput,
): InviteDto {
  const maxUses = input?.maxUses ?? 1;
  const expiresAt = input?.expiresInHours
    ? Date.now() + input.expiresInHours * 3_600_000
    : null;

  const creator = findUserById(db, createdBy);
  if (!creator) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Not signed in" });
  }

  let row: InviteRow | undefined;
  for (let attempt = 0; attempt < 5 && !row; attempt++) {
    try {
      row = insertInvite(db, {
        code: generateInviteCode(),
        createdBy,
        maxUses,
        expiresAt,
      });
    } catch (error) {
      // Retry only on a code collision; anything else is a real failure.
      if (!(error instanceof Error) || !/UNIQUE/.test(error.message)) throw error;
    }
  }
  if (!row) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Could not allocate an invite code",
    });
  }
  return toInviteDto(row, creator.displayName);
}

export function revokeInviteById(db: AppDatabase, id: number): InviteRow {
  const row = repoRevokeInvite(db, id);
  if (!row) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
  }
  return row;
}

/**
 * Удаление приглашения из списка. Доступно только для неактивного кода
 * (отозван, исчерпан или истёк): активный сначала нужно отозвать.
 */
export function removeInviteById(db: AppDatabase, id: number): InviteRow {
  const row = findInviteById(db, id);
  if (!row) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
  }
  const expired = row.expiresAt !== null && row.expiresAt <= Date.now();
  if (!row.revoked && row.uses < row.maxUses && !expired) {
    throw new TRPCError({ code: "CONFLICT", message: "Active invite cannot be removed" });
  }
  const deleted = deleteInvite(db, id);
  if (!deleted) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
  }
  return deleted;
}
