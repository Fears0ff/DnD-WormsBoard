import { TRPCError } from "@trpc/server";
import { eq, sql } from "drizzle-orm";
import type { AppDatabase, DbHandle } from "../../db/connection";
import { compendiumItems, mediaAssets, type MediaAssetRow, type UserRow } from "../../db/schema";
import type { MediaAssetDto, UploadImageInput } from "../../contracts/media";
import type { MediaBackend } from "../../contracts/constants";
import { log } from "../lib/logger";
import {
  getImageStorage,
  getMediaBackend,
  getStorageForBackend,
} from "../storage";
import { StorageObjectNotFoundError, type ImageStorage } from "../storage/types";
import { hitRateLimit } from "./rateLimit";
import {
  MediaValidationError,
  generateImageKey,
  validateImageBytes,
} from "../storage/validate";
import { mediaKeySchema } from "../../contracts/game";
import {
  deleteMediaAssetRowIfUnreferenced,
  findMediaAsset,
  insertMediaAsset,
  isMediaVisible,
  listUnreferencedAssetsOlderThan,
  restoreMediaAssetRow,
  toMediaAssetDto,
} from "../repositories/media";

/**
 * Media upload / serve / lifecycle (plan §5.2 media, §8).
 *
 * Transaction semantics: the storage object is written first, then the
 * media_assets row is inserted in a transaction; if the insert fails the
 * object is deleted best-effort (compensation is logged, never silent).
 * Deletion is best-effort per plan §8.3: the unreferenced row is removed
 * first so foreign keys block new attachments, then the object is deleted.
 * If storage deletion fails, the row is restored and cleanup retries later.
 */

/** Orphaned uploads are collected after 24h (plan §8.3.4). */
export const ORPHAN_CLEANUP_AGE_MS = 24 * 60 * 60 * 1000;
const USER_MEDIA_LIMIT_BYTES = 250 * 1024 * 1024;
const MAX_ACTIVE_UPLOADS = 8;
let activeUploads = 0;

function toUploadError(err: MediaValidationError): TRPCError {
  return new TRPCError({
    code: err.reason === "too_large" ? "PAYLOAD_TOO_LARGE" : "UNPROCESSABLE_CONTENT",
    message: err.message,
  });
}

/**
 * Upload rights (plan §4.3): the master may upload for any purpose; a player
 * only for their own `item`/`character` compendium cards. The same check is
 * re-applied at the integration points that attach the key to an entity.
 */
function assertUploadRights(db: DbHandle, user: UserRow, input: UploadImageInput): void {
  if (user.gameRole === "master") {
    if (input.compendiumId !== undefined) {
      const item = db
        .select({ id: compendiumItems.id })
        .from(compendiumItems)
        .where(eq(compendiumItems.id, input.compendiumId))
        .get();
      if (!item) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Compendium item not found" });
      }
    }
    return;
  }
  if (input.purpose === "world" || input.purpose === "characterSheet") return;
  if (input.purpose !== "compendium" || input.compendiumId === undefined) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Players may upload images only for their own item/character cards",
    });
  }
  const item = db
    .select()
    .from(compendiumItems)
    .where(eq(compendiumItems.id, input.compendiumId))
    .get();
  if (!item) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Compendium item not found" });
  }
  const playerTypes = new Set(["item", "character"]);
  if (item.createdBy !== user.id || !playerTypes.has(item.type)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Players may upload images only for their own item/character cards",
    });
  }
}

export async function uploadImage(
  db: AppDatabase,
  user: UserRow,
  input: UploadImageInput,
): Promise<MediaAssetDto> {
  assertUploadRights(db, user, input);
  hitRateLimit(`media:upload:${user.id}`, 30, 60_000);
  if (activeUploads >= MAX_ACTIVE_UPLOADS) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many active uploads" });
  }
  activeUploads += 1;
  try {
    let bytes: Uint8Array;
    try {
      bytes = Buffer.from(input.dataBase64, "base64");
    } catch {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid base64 payload" });
    }
    const used = db.select({
      value: sql<number>`coalesce(sum(${mediaAssets.size}), 0)`,
    }).from(mediaAssets).where(eq(mediaAssets.uploadedBy, user.id)).get()?.value ?? 0;
    if (Number(used) + bytes.length > USER_MEDIA_LIMIT_BYTES) {
      throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "User media quota exceeded" });
    }
    let info;
    try {
      info = validateImageBytes(bytes);
    } catch (err) {
      if (err instanceof MediaValidationError) throw toUploadError(err);
      throw err;
    }

    const backend: MediaBackend = getMediaBackend();
    const storage: ImageStorage = getImageStorage();
    const requestedKey = generateImageKey(info.mime);

    // Storage first, DB row second; on DB failure the object is compensated.
    const stored = await storage.put({
      key: requestedKey,
      bytes,
      mime: info.mime,
      width: info.width,
      height: info.height,
    });
    try {
      const row = db.transaction((tx) =>
        insertMediaAsset(tx, {
          key: stored.key,
          backend,
          uploadedBy: user.id,
          mime: info.mime,
          size: bytes.length,
        }),
      );
      return toMediaAssetDto(row, info.width, info.height);
    } catch (err) {
      try {
        await storage.delete(stored.key);
      } catch (cleanupErr) {
        log.error("media upload compensation failed", {
          key: stored.key,
          backend,
          error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
        });
      }
      throw err;
    }
  } finally {
    activeUploads -= 1;
  }
}

export interface BoardImageBytes {
  bytes: Uint8Array;
  mime: string;
  size: number;
}

/**
 * Byte delivery for GET /api/board-image. The row's RECORDED backend is used
 * for the read, so old assets keep working after the write backend changes.
 */
export async function readBoardImage(
  db: DbHandle,
  key: string,
  user: UserRow,
): Promise<BoardImageBytes> {
  const parsed = mediaKeySchema.safeParse(key);
  if (!parsed.success) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid image key" });
  }
  if (!isMediaVisible(db, key, user.id, user.gameRole === "master")) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Image not found" });
  }
  const row = findMediaAsset(db, key);
  if (!row) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Image not found" });
  }
  try {
    const { bytes } = await getStorageForBackend(row.backend).get(key);
    return { bytes, mime: row.mime, size: row.size };
  } catch (err) {
    if (err instanceof StorageObjectNotFoundError) {
      log.warn("media asset row exists but object is missing", {
        key,
        backend: row.backend,
      });
      throw new TRPCError({ code: "NOT_FOUND", message: "Image not found" });
    }
    throw err;
  }
}

/**
 * Best-effort deletion after a reference was replaced/removed (plan §8.3.3,
 * §8.3.5). Never throws: storage failures are logged and the row is restored
 * so orphan cleanup retries the delete. Returns true when the asset is fully
 * gone (row + object).
 */
function restoreAfterDeleteFailure(db: AppDatabase, row: MediaAssetRow, err: unknown): void {
  try {
    db.transaction((tx) => restoreMediaAssetRow(tx, row));
  } catch (restoreErr) {
    log.error("media row restoration failed", {
      key: row.key,
      error: restoreErr instanceof Error ? restoreErr.message : String(restoreErr),
    });
  }
  log.error("media file deletion failed; row restored for cleanup retry", {
    key: row.key,
    backend: row.backend,
    error: err instanceof Error ? err.message : String(err),
  });
}

export async function deleteAssetIfUnreferenced(
  db: AppDatabase,
  key: string,
): Promise<boolean> {
  const row = findMediaAsset(db, key);
  if (!row) return true;
  // Remove the FK target first. Until the file is deleted, new references
  // cannot be created; on storage failure the original row is restored.
  const claimed = db.transaction((tx) => deleteMediaAssetRowIfUnreferenced(tx, key));
  if (!claimed) return false;
  try {
    await getStorageForBackend(row.backend).delete(key);
    return true;
  } catch (err) {
    restoreAfterDeleteFailure(db, row, err);
    return false;
  }
}

export interface OrphanCleanupResult {
  scanned: number;
  removed: number;
  failed: number;
}

/**
 * Background orphan cleanup (plan §8.3.4/5): unreferenced assets older than
 * 24h are claimed by deleting their rows, then removed from storage. Failed
 * storage deletions restore the row for the next run. Never throws.
 */
export async function cleanupOrphanedAssets(
  db: AppDatabase,
  opts: { olderThanMs?: number; now?: number } = {},
): Promise<OrphanCleanupResult> {
  const now = opts.now ?? Date.now();
  const cutoff = now - (opts.olderThanMs ?? ORPHAN_CLEANUP_AGE_MS);
  const orphans = db.transaction((tx) => listUnreferencedAssetsOlderThan(tx, cutoff));
  const result: OrphanCleanupResult = {
    scanned: orphans.length,
    removed: 0,
    failed: 0,
  };
  for (const orphan of orphans) {
    const claimed = db.transaction((tx) =>
      deleteMediaAssetRowIfUnreferenced(tx, orphan.key),
    );
    if (!claimed) continue;
    try {
      await getStorageForBackend(orphan.backend).delete(orphan.key);
      result.removed += 1;
    } catch (err) {
      result.failed += 1;
      restoreAfterDeleteFailure(db, orphan, err);
    }
  }
  if (result.removed > 0 || result.failed > 0) {
    log.info("orphan media cleanup finished", { ...result, cutoff });
  }
  return result;
}
