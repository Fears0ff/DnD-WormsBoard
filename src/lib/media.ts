import { trpc } from "@/providers/trpc";
import { IMAGE_MAX_BYTES } from "@contracts/media";

export const mediaApi = trpc.media;
export const boardBackgroundApi = trpc.boards;

/**
 * URL раздачи по ключу. Ключи неизменяемы (immutable-кэш на сервере), поэтому
 * URL стабилен и безопасен для кэширования в <img>/canvas.
 */
export function boardImageUrl(key: string): string {
  return `/api/board-image?key=${encodeURIComponent(key)}`;
}

const ACCEPTED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

/** Клиентская предварительная проверка; реальная валидация — на сервере. */
export function validatePickedImage(file: File): string | null {
  if (!ACCEPTED_TYPES.has(file.type)) {
    return "Поддерживаются только PNG, JPEG и WebP";
  }
  if (file.size > IMAGE_MAX_BYTES) {
    return "Файл больше 15 МиБ";
  }
  return null;
}

export const IMAGE_ACCEPT_ATTR = "image/png,image/jpeg,image/webp";

/** File → base64 без data:-префикса (контракт media.uploadImage). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}
