import { archiveClient } from "../archive/archiveClient";

const datasetCoverPromises = new Map<string, Promise<string | undefined>>();
const loadedDatasetCoverUrls = new Map<string, string>();

function guessImageMediaType(objectKey: string): string {
  const clean = objectKey.toLowerCase().replace(/\.jox$/, "");
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

export function cachedDatasetCoverUrl(coverObject?: string): string {
  return coverObject ? loadedDatasetCoverUrls.get(coverObject) ?? "" : "";
}

export function loadDatasetCoverUrl(coverObject: string, coverSha256?: string): Promise<string | undefined> {
  if (!coverObject) return Promise.resolve(undefined);
  const existing = loadedDatasetCoverUrls.get(coverObject);
  if (existing) return Promise.resolve(existing);
  const cached = datasetCoverPromises.get(coverObject);
  if (cached) return cached;

  const promise = archiveClient.fetchDecodedBytes(coverObject, undefined, coverSha256)
    .then((bytes) => {
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: guessImageMediaType(coverObject) }));
      loadedDatasetCoverUrls.set(coverObject, url);
      return url;
    })
    .catch((error: unknown) => {
      datasetCoverPromises.delete(coverObject);
      throw error;
    });
  datasetCoverPromises.set(coverObject, promise);
  return promise;
}
