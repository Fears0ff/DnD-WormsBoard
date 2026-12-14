import { TRPCError } from "@trpc/server";
import type { AppDatabase } from "../../db/connection";
import type { UserRow } from "../../db/schema";
import type { GameRole } from "../../contracts/constants";
import {
  countUsers,
  findUserByLogin,
  insertUser,
} from "../repositories/users";
import { consumeInvite } from "../repositories/invites";
import { hashPassword, verifyPassword } from "./passwords";

/**
 * Registration and credential checks. Routers stay thin: anything that must
 * be atomic (first-user-becomes-master, login uniqueness, invite consumption)
 * lives here inside a transaction.
 */

export function registerUser(
  db: AppDatabase,
  input: { login: string; password: string; displayName?: string; inviteCode?: string },
): UserRow {
  // better-sqlite3 executes on a single connection, so this transaction is
  // fully serialized against any concurrent registration: exactly one first
  // user can ever observe countUsers() === 0 and become the master.
  return db.transaction((tx) => {
    if (findUserByLogin(tx, input.login)) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "Login is already taken",
      });
    }
    const isFirstUser = countUsers(tx) === 0;
    if (!isFirstUser) {
      // Registration is invite-only past the first (master) account. The
      // conditional UPDATE in consumeInvite is the atomic check-and-spend.
      if (!input.inviteCode) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Invite code required",
        });
      }
      if (!consumeInvite(tx, input.inviteCode)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Invalid or expired invite code",
        });
      }
    }
    const gameRole: GameRole = isFirstUser ? "master" : "player";
    return insertUser(tx, {
      login: input.login,
      displayName: input.displayName?.trim() || input.login.trim(),
      passwordHash: hashPassword(input.password),
      gameRole,
    });
  });
}

export function authenticateUser(
  db: AppDatabase,
  input: { login: string; password: string },
): UserRow | null {
  const user = findUserByLogin(db, input.login);
  if (!user) return null;
  if (!verifyPassword(input.password, user.passwordHash)) return null;
  return user;
}
