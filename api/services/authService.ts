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

export async function registerUser(
  db: AppDatabase,
  input: { login: string; password: string; displayName?: string; inviteCode?: string },
): Promise<UserRow> {
  // Expensive password work stays outside the synchronous SQLite transaction
  // and does not block the Node.js event loop.
  const passwordHash = await hashPassword(input.password);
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
    const host = process.env.HOST ?? "0.0.0.0";
    const isLoopback = host === "127.0.0.1" || host === "::1" || host === "localhost";
    if (isFirstUser && process.env.NODE_ENV === "production" && !isLoopback) {
      const bootstrapCode = process.env.BOOTSTRAP_CODE ?? "";
      if (bootstrapCode.length < 16 || input.inviteCode !== bootstrapCode) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Для первой регистрации задайте BOOTSTRAP_CODE на сервере и введите его в поле кода",
        });
      }
    }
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
      passwordHash,
      gameRole,
    });
  });
}

export async function authenticateUser(
  db: AppDatabase,
  input: { login: string; password: string },
): Promise<UserRow | null> {
  const user = findUserByLogin(db, input.login);
  const valid = await verifyPassword(input.password, user?.passwordHash);
  return user && valid ? user : null;
}
