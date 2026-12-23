import { JoxClient, ResourceCache, asJojoCatalog, type JojoCatalog } from "@jojo/content";
import { mobileContentCache } from "./contentCache";

const CONTENT_CDN = process.env.EXPO_PUBLIC_CONTENT_CDN_BASE?.trim()
  || "https://blacknews.jojokanbao.cn/";

export const contentStore = mobileContentCache();
export const contentClient = new JoxClient(
  CONTENT_CDN,
  (input, init) => fetch(input, init),
  new ResourceCache(contentStore, undefined, { staleWhileRevalidate: true }),
);
export const coverCache = new ResourceCache(contentStore, undefined, { staleWhileRevalidate: true });
export const coverPromises = new Map<string, Promise<string | undefined>>();
export const loadedCoverUris = new Map<string, string>();

let rawCatalogPromise: Promise<JojoCatalog> | undefined;

export function loadRawMobileCatalog(): Promise<JojoCatalog> {
  rawCatalogPromise ??= contentClient.fetchJson<unknown>("catalog.jox")
    .then(asJojoCatalog)
    .catch((error: unknown) => {
      rawCatalogPromise = undefined;
      throw error;
    });
  return rawCatalogPromise;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    output += alphabet[first >> 2];
    output += alphabet[((first & 3) << 4) | ((second ?? 0) >> 4)];
    output += second === undefined ? "=" : alphabet[((second & 15) << 2) | ((third ?? 0) >> 6)];
    output += third === undefined ? "=" : alphabet[third & 63];
  }
  return output;
}

function guessImageMediaType(objectKey: string): string {
  const clean = objectKey.toLowerCase().replace(/\.jox$/, "");
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

export async function invalidateMobileDatasetCover(coverObject: string): Promise<void> {
  if (!coverObject) return;
  const cacheKey = `dataset-cover:${coverObject}`;
  const publicCacheKey = `jojo:dataset-cover:public:${coverObject}`;
  coverPromises.delete(cacheKey);
  loadedCoverUris.delete(cacheKey);
  await coverCache.delete(publicCacheKey).catch(() => undefined);
}

export async function loadMobileDatasetCover(coverObject: string, coverSha256?: string): Promise<string | undefined> {
  if (!coverObject) return undefined;
  const cacheKey = `dataset-cover:${coverObject}`;
  const publicCacheKey = `jojo:dataset-cover:public:${coverObject}`;
  let promise = coverPromises.get(cacheKey);
  if (!promise) {
    promise = coverCache.get(publicCacheKey, 7 * 86400_000, async () => {
      const bytes = await contentClient.fetchDecodedBytes(coverObject, undefined, coverSha256);
      const mediaType = guessImageMediaType(coverObject);
      return new TextEncoder().encode(`data:${mediaType};base64,${bytesToBase64(bytes)}`);
    }).then((bytes) => {
      const uri = new TextDecoder().decode(bytes) || undefined;
      if (uri) loadedCoverUris.set(cacheKey, uri);
      return uri;
    }).catch((error: unknown) => {
      coverPromises.delete(cacheKey);
      throw error;
    });
    coverPromises.set(cacheKey, promise);
  }
  return promise;
}
