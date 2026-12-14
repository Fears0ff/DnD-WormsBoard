import { SignJWT, jwtVerify } from "jose";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  SESSION_COOKIE,
  SESSION_RENEW_BELOW_SECONDS,
  SESSION_TTL_SECONDS,
} from "../../contracts/constants";

/**
 * Signed session tokens (jose / HS256). The token carries ONLY the user id
 * and its expiry — the game role is deliberately not embedded; every request
 * reloads the user and the current gameRole from the database.
 */

const PLACEHOLDER_SECRET = "replace-with-a-long-random-secret";

/**
 * Production-секрет: явный APP_SECRET из окружения в приоритете; иначе —
 * сгенерированный случайный, персистентно хранящийся рядом с базой (тот же
 * подход, что desktopSecret в desktop/main.ts). Секрет переживает
 * перезапуски, поэтому сессии не слетают, а ручная настройка не нужна.
 */
function productionSecret(): string {
  const fromEnv = process.env.APP_SECRET;
  if (fromEnv && fromEnv.length >= 32 && fromEnv !== PLACEHOLDER_SECRET) {
    return fromEnv;
  }
  const sqlitePath = process.env.SQLITE_PATH ?? "./data/app.db";
  const file = path.join(path.dirname(sqlitePath), "app-secret.txt");
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    // Первый запуск или недоступный файл — создаём ниже.
  }
  const generated = randomBytes(48).toString("hex");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${generated}\n`, { mode: 0o600 });
  console.warn(
    `[sessions] APP_SECRET не задан: сгенерирован случайный секрет и сохранён в ${file}`,
  );
  return generated;
}

function secretKey(): Uint8Array {
  if (process.env.NODE_ENV === "production") {
    return new TextEncoder().encode(productionSecret());
  }
  const secret = process.env.APP_SECRET;
  if (secret) return new TextEncoder().encode(secret);
  // Development/test fallback only; never usable in production.
  return new TextEncoder().encode("dnd-board-dev-secret");
}

export async function createSessionToken(userId: number): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(secretKey());
}

export interface SessionInfo {
  userId: number;
  /** Seconds until expiry — used for sliding renewal. */
  expiresInSeconds: number;
}

export async function verifySessionToken(
  token: string,
): Promise<SessionInfo | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey());
    const userId = Number(payload.sub);
    if (!Number.isInteger(userId) || userId <= 0) return null;
    const exp = typeof payload.exp === "number" ? payload.exp : 0;
    return {
      userId,
      expiresInSeconds: Math.max(0, Math.floor(exp - Date.now() / 1000)),
    };
  } catch {
    return null;
  }
}

export function shouldRenew(session: SessionInfo): boolean {
  return session.expiresInSeconds < SESSION_RENEW_BELOW_SECONDS;
}

/* --------------------------------- cookies --------------------------------- */

export function readCookie(
  cookieHeader: string | null | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function cookieAttributes(secure: boolean): string {
  return `HttpOnly; SameSite=Lax; Path=/${secure ? "; Secure" : ""}`;
}

export function sessionCookieHeader(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieAttributes(secure)}; Max-Age=${SESSION_TTL_SECONDS}`;
}

export function clearSessionCookieHeader(secure: boolean): string {
  return `${SESSION_COOKIE}=; ${cookieAttributes(secure)}; Max-Age=0`;
}

/** True when the current request arrived over HTTPS (direct or via proxy). */
export function isSecureRequest(req: Request): boolean {
  if (req.url.startsWith("https://")) return true;
  return process.env.TRUST_PROXY === "1" && req.headers.get("x-forwarded-proto") === "https";
}

export { SESSION_COOKIE };
