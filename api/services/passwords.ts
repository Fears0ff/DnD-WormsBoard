import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

// scrypt parameters (node:crypto defaults are the OWASP-recommended floor).
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;
const SALT_BYTES = 16;
const FORMAT = "scrypt";
const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

// Unknown logins perform the same work as known ones without a per-user oracle.
const DUMMY_PASSWORD_HASH = [
  FORMAT, N, R, P,
  Buffer.alloc(SALT_BYTES).toString("hex"),
  Buffer.alloc(KEYLEN).toString("hex"),
].join("$");

/** scrypt hash with an individual random salt, in a self-describing format. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await scryptAsync(password, salt, KEYLEN, { N, r: R, p: P });
  return [FORMAT, N, R, P, salt.toString("hex"), hash.toString("hex")].join("$");
}

export async function verifyPassword(password: string, stored = DUMMY_PASSWORD_HASH): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== FORMAT) return false;
  const [, nStr, rStr, pStr, saltHex, hashHex] = parts;
  const n = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);
  if (n !== N || r !== R || p !== P) return false;
  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(hashHex, "hex");
  if (salt.length !== SALT_BYTES || expected.length !== KEYLEN) return false;
  try {
    const actual = await scryptAsync(password, salt, KEYLEN, { N: n, r, p });
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
